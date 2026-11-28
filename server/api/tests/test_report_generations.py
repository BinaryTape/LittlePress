"""`/v1/report-generations`: the partner Report resource (partner API v1, section 5.5).

These run the real offline Report engine wherever they can, so a report that passes here is
one Generation Core really wrote and checked. Fake generators stand in only for what the
offline engine never does: fail validation, stay busy long enough to cancel.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from typing import Any, cast

from fastapi.testclient import TestClient
import httpx

from littlepress_generation import (
    CancellationSignal,
    ReportGenerationEvent,
    ReportGenerationRequest,
)

from littlepress_api.core.config import Settings
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_api.runs.service import MaterialSink, ReportGenerator
from littlepress_api.main import create_app
from helpers import assert_event_payloads, stored_runs


TOKEN = "test-project-token-0001"
CATALOG_ID = "https://littlepress.ai/catalogs/base"
FOUR_MIB = 4 * 1024 * 1024


def _body(request_id: str = "report.daily.1", **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "contract_version": "1.0",
        "request_id": request_id,
        "question": "How did each channel do yesterday?",
        "locale": "en",
        "data": [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": {
                    "channels": [
                        {"channel": "Search", "spend": 12000, "leads": 340},
                        {"channel": "Social", "spend": 8000, "leads": 210},
                    ]
                },
            },
            {
                "tool": "get_campaigns",
                "arguments": {"date": "2026-10-11"},
                "result": [{"id": "c-autumn", "name": "Autumn launch", "conversions": 120}],
            },
        ],
    }
    body.update(overrides)
    return body


def _settings() -> Settings:
    return Settings(
        token=TOKEN
    )


def _client(**kwargs: Any) -> TestClient:
    return TestClient(create_app(_settings(), **kwargs))


def _headers(key: str = "report-1", **extra: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key, **extra}


def _events(text: str) -> list[dict[str, Any]]:
    return [
        json.loads(line.removeprefix("data: "))
        for line in text.splitlines()
        if line.startswith("data: ")
    ]


def test_a_synchronous_call_answers_with_the_checked_report() -> None:
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers()
        )

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed"
    assert result["request_id"] == "report.daily.1"
    assert result["status_url"] == f"/v1/report-generations/{result['run_id']}"
    assert result["event_url"] == f"{result['status_url']}/events"
    assert result["error"] is None
    report = result["report"]
    assert report["question"] == "How did each channel do yesterday?"
    assert report["sections"] and report["body"]["messages"]
    assert result["answer"], "the chat answer comes with the report"
    assert "artifact" not in result, "a Report run carries report and answer, not artifact"


def test_the_same_connection_stream_sends_partials_then_the_report() -> None:
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline&partial_ui=true",
            json=_body(),
            headers=_headers(Accept="text/event-stream"),
        )

        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        events = _events(response.text)
        assert_event_payloads(client, "report", "post", events)
    names = [event["event"] for event in events]
    assert names[0] == "started" and names[-2:] == ["surface", "completed"]
    assert [event["sequence"] for event in events] == list(range(len(events)))
    partials = [event for event in events if event["stage"] == "streaming"]
    assert partials, "partial_ui=true shows sections as they are written"
    assert all(event["report"]["report_id"].startswith("report.partial.") for event in partials)
    assert all(event["sections_written"] >= 1 for event in partials)
    final = events[-1]
    assert final["report"]["report_id"] == events[-2]["report"]["report_id"]
    assert not final["report"]["report_id"].startswith("report.partial.")
    assert final["answer"]


def test_an_asynchronous_run_is_followed_on_its_event_url_and_resumes() -> None:
    with _client() as client:
        created = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(),
            headers=_headers(Prefer="respond-async"),
        )
        assert created.status_code == 202
        operation = created.json()
        assert operation["status"] in {"accepted", "running", "completed"}
        events = _events(client.get(operation["event_url"], headers=_headers()).text)
        assert_event_payloads(client, "report", "get", events)
        assert events[-1]["event"] == "completed"

        resumed = client.get(
            operation["event_url"],
            headers={**_headers(), "Last-Event-ID": str(events[-2]["sequence"])},
        )
        assert [event["event"] for event in _events(resumed.text)] == ["completed"]

        status = client.get(operation["status_url"], headers=_headers()).json()
        assert status["status"] == "completed"
        assert status["report"]["report_id"] == events[-1]["report"]["report_id"]


def test_partial_ui_without_a_stream_is_refused() -> None:
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline&partial_ui=true",
            json=_body(),
            headers=_headers(),
        )
    assert response.status_code == 400
    assert response.json()["error"]["details"][0]["code"] == "invalid_value"


def test_unsupported_contract_version_is_refused_before_any_run() -> None:
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(contract_version="9.9"),
            headers=_headers(),
        )
        runs = stored_runs(client)

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["path"] == "/contract_version"
    assert runs == 0


def test_a_request_without_material_is_refused_before_any_run() -> None:
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(data=None),
            headers=_headers(),
        )
        runs = stored_runs(client)

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "validation"
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [
        ("missing_material", "")
    ]
    assert "provide answer or data" in error["details"][0]["message"]
    assert runs == 0, "a refused request creates no run"


def test_data_nested_too_deep_is_refused_with_its_own_code() -> None:
    deep: Any = []
    for _ in range(205):
        deep = [deep]
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(data={"rows": deep}),
            headers=_headers(),
        )

    assert response.status_code == 422
    details = response.json()["error"]["details"]
    assert [(detail["code"], detail["path"]) for detail in details] == [("data_too_deep", "/data")]
    assert "200 levels" in details[0]["message"]


def test_text_that_is_not_unicode_is_refused_before_storage() -> None:
    raw = json.dumps(_body()).replace("Search", "\\ud800")
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline",
            content=raw,
            headers={**_headers(), "Content-Type": "application/json"},
        )
    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["code"] == "invalid_value"


def test_a_nul_character_is_refused_before_any_run() -> None:
    """\\u0000 is refused up front, so a request holding it never becomes a run."""
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(question="Channels\x00 yesterday?"),
            headers=_headers(),
        )
        used = stored_runs(client)
    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["code"] == "invalid_value"
    assert "NUL" in response.json()["error"]["details"][0]["message"]
    assert used == 0


def _post_streamed(
    chunks: AsyncIterator[bytes], headers: dict[str, str]
) -> tuple[httpx.Response, int]:
    """Post a body the server pulls one chunk at a time, so a chunk it should never read
    can fail the test. Returns the response and how many runs exist afterwards."""

    async def scenario() -> tuple[httpx.Response, int]:
        app = create_app(_settings())
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=cast(Any, app)), base_url="http://test"
        ) as client:
            response = await client.post(
                "/v1/report-generations?engine=offline",
                content=chunks,
                headers={**headers, "Content-Type": "application/json"},
            )
            return response, stored_runs(app)

    return asyncio.run(scenario())


def test_an_unauthenticated_body_is_refused_before_any_of_it_is_read() -> None:
    """FastAPI parses a body before dependencies run, so a credential dependency alone let
    an unauthenticated caller make the process parse a body of any size."""

    async def unread() -> AsyncIterator[bytes]:
        raise AssertionError("the server must check the credential before reading the body")
        yield b""

    for credential in ({}, {"Authorization": "Bearer unknown-token"}):
        response, used = _post_streamed(unread(), {**credential, "Idempotency-Key": "anon"})
        assert response.status_code == 401
        assert response.json()["error"]["details"][0]["code"] == "invalid_credential"
        assert used == 0


def test_a_body_over_4_mib_is_refused_as_soon_as_it_passes_the_limit() -> None:
    async def oversize() -> AsyncIterator[bytes]:
        yield b" " * FOUR_MIB
        yield b"x"
        raise AssertionError("the server must stop reading once the body passes 4 MiB")

    response, used = _post_streamed(oversize(), _headers("oversize"))
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "validation"
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [
        ("invalid_value", "")
    ]
    assert "4 MiB (4,194,304 bytes)" in error["details"][0]["message"]
    assert used == 0, "a refused request creates no run"


def test_a_body_of_exactly_4_mib_is_accepted_and_one_more_byte_is_refused() -> None:
    """Report has its own limit, four times Widget's 1 MiB; whitespace counts like any byte."""
    raw = json.dumps(_body()).encode()
    raw += b" " * (FOUR_MIB - len(raw))
    content_type = {"Content-Type": "application/json"}
    with _client() as client:
        accepted = client.post(
            "/v1/report-generations?engine=offline",
            content=raw,
            headers=_headers("exact-limit", **content_type),
        )
        refused = client.post(
            "/v1/report-generations?engine=offline",
            content=raw + b" ",
            headers=_headers("one-byte-over", **content_type),
        )
        used = stored_runs(client)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "completed"
    assert refused.status_code == 422
    assert "4 MiB" in refused.json()["error"]["details"][0]["message"]
    assert used == 1


def test_unknown_fields_and_a_missing_request_id_name_their_place() -> None:
    body = _body(surprise=True)
    del body["request_id"]
    with _client() as client:
        response = client.post(
            "/v1/report-generations?engine=offline", json=body, headers=_headers()
        )
    assert response.status_code == 422
    codes = {(detail["code"], detail["path"]) for detail in response.json()["error"]["details"]}
    assert ("missing_field", "/request_id") in codes
    assert ("unknown_field", "/surprise") in codes


def test_the_same_key_replays_the_same_run_and_refuses_a_different_body() -> None:
    with _client() as client:
        first = client.post("/v1/report-generations?engine=offline", json=_body(), headers=_headers())
        again = client.post("/v1/report-generations?engine=offline", json=_body(), headers=_headers())
        changed = client.post(
            "/v1/report-generations?engine=offline",
            json=_body(question="Something else?"),
            headers=_headers(),
        )
    assert first.json()["run_id"] == again.json()["run_id"]
    assert changed.status_code == 409
    assert changed.json()["error"]["details"][0]["code"] == "idempotency_conflict"


def test_widget_and_report_runs_stay_on_their_own_resource() -> None:
    from test_partner_api_doc_example import _documented_request

    widget_body = _documented_request()
    with TestClient(create_app(Settings(token=TOKEN))) as client:
        report = client.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers("shared")
        ).json()
        widget_with_same_key = client.post(
            "/v1/widget-generations?engine=offline", json=widget_body, headers=_headers("shared")
        )
        widget = client.post(
            "/v1/widget-generations?engine=offline", json=widget_body, headers=_headers("w-1")
        ).json()

        assert widget_with_same_key.status_code == 409
        assert "report generation" in widget_with_same_key.json()["error"]["message"]
        for path in (
            f"/v1/widget-generations/{report['run_id']}",
            f"/v1/widget-generations/{report['run_id']}/events",
            f"/v1/report-generations/{widget['run_id']}",
            f"/v1/report-generations/{widget['run_id']}/events",
        ):
            response = client.get(path, headers=_headers())
            assert response.status_code == 404, path
            assert response.json()["error"]["details"][0]["code"] == "run_not_found"
        refresh = client.post(
            f"/v1/widget-generations/{report['run_id']}/data-updates",
            json={"data": {}},
            headers=_headers(),
        )
        assert refresh.status_code == 404, "a report has no data refresh"
        cancel = client.post(f"/v1/report-generations/{widget['run_id']}/cancel", headers=_headers())
        assert cancel.status_code == 404


class _InvalidReports:
    """A report that remains invalid after repair."""

    async def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        shell = {"contract_version": "1.0", "request_id": request.request_id, "run_id": run_id}
        yield ReportGenerationEvent.model_validate({**shell, "event": "started", "sequence": 0, "stage": "accepted"})
        yield ReportGenerationEvent.model_validate(
            {
                **shell,
                "event": "failed",
                "sequence": 1,
                "stage": "failed",
                "error": {
                    "code": "validation",
                    "message": "The generated report failed validation; see details.",
                    "retryable": False,
                    "details": [
                        {"code": "invalid_report", "path": "/0/result", "message": "The component references an unknown path."}
                    ],
                },
            }
        )


class _PartialThenInvalidReport:
    """Shows one partial section, then fails final validation."""

    def __init__(self, partial: dict[str, Any]) -> None:
        self.partial = partial

    async def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        shell = {"contract_version": "1.0", "request_id": request.request_id, "run_id": run_id}
        yield ReportGenerationEvent.model_validate({**shell, "event": "started", "sequence": 0, "stage": "accepted"})
        yield ReportGenerationEvent.model_validate(
            {**shell, "event": "progress", "sequence": 1, "stage": "streaming",
             "report": self.partial, "answer": "provisional", "sections_written": 1}
        )
        yield ReportGenerationEvent.model_validate(
            {**shell, "event": "failed", "sequence": 2, "stage": "failed",
             "error": {"code": "validation", "message": "The generated report failed validation.", "retryable": False,
                       "details": [{"code": "invalid_report", "path": "", "message": "The section is invalid."}]}}
        )


def test_a_run_that_ends_without_a_report_keeps_none_of_its_partials() -> None:
    """A partial was never checked: GET must not hand it over as if it were the result."""
    with _client() as client:
        report = client.post("/v1/report-generations?engine=offline", json=_body(), headers=_headers("r")).json()["report"]
    repository = InMemoryGenerationRepository()
    generator = _PartialThenInvalidReport(report)
    with TestClient(create_app(_settings(), repository=repository, report_generator=generator)) as client:
        operation = client.post(
            "/v1/report-generations?partial_ui=true", json=_body(),
            headers=_headers("p", Prefer="respond-async"),
        ).json()
        events = _events(client.get(operation["event_url"], headers=_headers()).text)
        assert_event_payloads(client, "report", "get", events)
        status = client.get(operation["status_url"], headers=_headers()).json()
    with TestClient(create_app(_settings(), repository=repository)) as restarted:
        after_restart = restarted.get(operation["status_url"], headers=_headers()).json()

    assert [event["stage"] for event in events] == ["accepted", "streaming", "failed"]
    assert events[1]["report"] is not None, "the partial still reaches the event stream"
    for answer in (status, after_restart):
        assert answer["status"] == "failed"
        assert answer["report"] is None and answer["answer"] is None


def test_invalid_report_is_a_validation_failure() -> None:
    generator: ReportGenerator = _InvalidReports()
    with _client(report_generator=generator) as client:
        response = client.post("/v1/report-generations", json=_body(), headers=_headers())

    assert response.status_code == 200, "HTTP describes the request; status describes the run"
    result = response.json()
    assert result["status"] == "failed"
    assert result["report"] is None and result["answer"] is None
    assert result["error"]["details"] == [
        {"code": "invalid_report", "path": "/0/result", "message": "The component references an unknown path."}
    ]


class _SlowReports:
    """Starts, then waits until cancelled: long enough for a caller to cancel it."""

    def __init__(self) -> None:
        self.cancelled = asyncio.Event()

    async def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
        on_material: MaterialSink | None = None,
    ) -> AsyncIterator[ReportGenerationEvent]:
        shell = {"contract_version": "1.0", "request_id": request.request_id, "run_id": run_id}
        yield ReportGenerationEvent.model_validate({**shell, "event": "started", "sequence": 0, "stage": "accepted"})
        assert cancellation is not None
        while not cancellation.cancelled:
            await asyncio.sleep(0.01)
        yield ReportGenerationEvent.model_validate(
            {**shell, "event": "cancelled", "sequence": 1, "stage": "cancelled"}
        )


def test_cancel_stops_a_running_report() -> None:
    with _client(report_generator=_SlowReports()) as client:
        operation = client.post(
            "/v1/report-generations", json=_body(), headers=_headers(Prefer="respond-async")
        ).json()
        cancelled = client.post(f"{operation['status_url']}/cancel", headers=_headers())
        assert cancelled.status_code == 200
        events = _events(client.get(operation["event_url"], headers=_headers()).text)
        assert_event_payloads(client, "report", "get", events)
        assert events[-1]["event"] == "cancelled"
        assert client.get(operation["status_url"], headers=_headers()).json()["status"] == "cancelled"


def test_a_finished_report_survives_a_restart() -> None:
    repository = InMemoryGenerationRepository()
    with TestClient(create_app(_settings(), repository=repository)) as client:
        first = client.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers()
        ).json()

    with TestClient(create_app(_settings(), repository=repository)) as restarted:
        status = restarted.get(first["status_url"], headers=_headers())
        replay = restarted.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers()
        )
        events = _events(restarted.get(first["event_url"], headers=_headers()).text)

    assert status.status_code == 200
    assert status.json()["report"] == first["report"]
    assert status.json()["answer"] == first["answer"]
    assert replay.json()["run_id"] == first["run_id"], "the key still finds the same run"
    assert [event["event"] for event in events] == ["completed"]
    assert events[0]["report"] == first["report"]


def test_the_published_request_schema_is_generation_cores() -> None:
    """Cloud documents the body Generation Core validates, not a copy that can drift."""
    document = create_app(_settings()).openapi()

    def as_published(schema: Any) -> Any:
        # FastAPI moves `$defs` into `components` and leaves out a `null` default; nothing
        # else may differ.
        if isinstance(schema, dict):
            return {
                key: as_published(value)
                for key, value in schema.items()
                if not (key == "default" and value is None)
            }
        if isinstance(schema, list):
            return [as_published(value) for value in schema]
        if isinstance(schema, str):
            return schema.replace("#/$defs/", "#/components/schemas/")
        return schema

    expected = ReportGenerationRequest.model_json_schema()
    expected_defs = expected.pop("$defs", {})
    components = document["components"]["schemas"]
    assert components["ReportGenerationRequest"] == as_published(expected)
    for name, schema in expected_defs.items():
        assert components[name] == as_published(schema), name


def test_live_without_a_model_is_refused_before_a_run_and_offline_still_answers() -> None:
    """No model configured: `live` is a 501, not the offline report (live-model design 3.2).

    The refusal comes before the run exists, so the key stays free.
    """
    with _client() as client:
        refused = client.post("/v1/report-generations", json=_body(), headers=_headers("same"))
        runs = stored_runs(client)
        answered = client.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers("same")
        )

    assert refused.status_code == 501
    error = refused.json()["error"]
    assert (error["code"], error["retryable"]) == ("unsupported", False)
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [
        ("engine_not_configured", "/query/engine")
    ]
    assert runs == 0
    assert answered.json()["status"] == "completed"
