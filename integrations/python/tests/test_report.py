import asyncio
from collections.abc import AsyncIterator, Iterable
import json
from typing import Any, get_args

import pytest

from littlepress_foundation.contracts import CONTRACT_VERSION, UsageSummary
from littlepress_integrations import (
    CloudHttpError,
    CloudProtocolError,
    CloudReportClient,
    DEFAULT_REPORT_PATH,
    ModelCatalog,
    ModelDefaults,
    ReportFailed,
    ReportGenerationEvent,
    ReportGenerationRequest,
    ReportReady,
    report_outcome,
)

from _helpers import FakeResponse, FakeTransport, cancel_response, read_error

RUN = "run_report_001"
REQUEST_ID = "daily-2026-10-12"


def report_request(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "request_id": REQUEST_ID,
        "question": "How did each channel do yesterday?",
        "locale": "en",
        "data": [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": {"channels": [{"channel": "Search", "leads": 340, "note": None}]},
            }
        ],
    }
    body.update(overrides)
    return body


def document(*, issues: list[dict[str, str]] | None = None) -> dict[str, Any]:
    return {
        "format_version": "0",
        "report_id": "report.daily",
        "title": "Channels yesterday",
        "question": "How did each channel do yesterday?",
        "issues": issues or [],
        "sections": [{"id": "s1", "title": "Leads", "target": "s1"}],
        "body": {"messages": []},
    }


def event(sequence: int, kind: str, stage: str, **payload: Any) -> dict[str, Any]:
    return {
        "contract_version": "1.0",
        "event": kind,
        "request_id": REQUEST_ID,
        "run_id": RUN,
        "sequence": sequence,
        "stage": stage,
        **payload,
    }


def completed_events(**payload: Any) -> list[dict[str, Any]]:
    report = payload.pop("report", document())
    return [
        event(0, "started", "accepted"),
        event(1, "progress", "authoring"),
        event(2, "surface", "validated", report=report, answer="Search led.", sections_written=1),
        event(3, "completed", "completed", report=report, answer="Search led.", sections_written=1),
    ]


def sse_body(events: Iterable[dict[str, Any]]) -> bytes:
    return "".join(
        f"id: {item['sequence']}\nevent: {item['event']}\ndata: {json.dumps(item)}\n\n"
        for item in events
    ).encode()


def sse(events: Iterable[dict[str, Any]]) -> FakeResponse:
    body = sse_body(events)
    return FakeResponse([body[:7], body[7:]])


def operation() -> FakeResponse:
    return FakeResponse(
        [
            json.dumps(
                {
                    "run_id": RUN,
                    "request_id": REQUEST_ID,
                    "status": "accepted",
                    "event_url": f"/v1/report-generations/{RUN}/events",
                    "status_url": f"/v1/report-generations/{RUN}",
                }
            ).encode()
        ],
        status_code=202,
        headers={"Content-Type": "application/json"},
    )


def client(transport: FakeTransport, **kwargs: Any) -> CloudReportClient:
    return CloudReportClient(
        base_url="https://littlepress.internal", api_token="token", transport=transport, **kwargs
    )


async def collect(values: AsyncIterator[ReportGenerationEvent]) -> list[ReportGenerationEvent]:
    return [value async for value in values]


def test_generate_returns_the_report_and_sends_the_contract() -> None:
    issues = [{"kind": "conflict", "message": "Two totals disagree."}]
    transport = FakeTransport(operation(), sse(completed_events(report=document(issues=issues))))

    outcome = asyncio.run(client(transport).generate(report_request()))

    assert isinstance(outcome, ReportReady)
    assert (outcome.run_id, outcome.request_id, outcome.answer) == (RUN, REQUEST_ID, "Search led.")
    assert outcome.report["title"] == "Channels yesterday"
    assert outcome.issues == issues
    create, follow = transport.requests
    assert create.url == f"https://littlepress.internal{DEFAULT_REPORT_PATH}"
    assert create.headers["Idempotency-Key"] == REQUEST_ID
    assert create.headers["Prefer"] == "respond-async"
    assert create.headers["Authorization"] == "Bearer token"
    body = json.loads(create.body)
    assert body["contract_version"] == "1.0"
    assert body["data"][0]["result"]["channels"][0]["note"] is None, "nulls in data are kept"
    assert "answer" not in body and "instructions" not in body
    assert follow.url == f"https://littlepress.internal/v1/report-generations/{RUN}/events"


@pytest.mark.parametrize("model", [ReportGenerationRequest, ReportGenerationEvent])
def test_report_contract_version_literal_is_the_foundation_constant(model: Any) -> None:
    assert get_args(model.model_fields["contract_version"].annotation) == (CONTRACT_VERSION,)


def test_validation_failure_keeps_every_error_detail() -> None:
    failed = event(
        2,
        "failed",
        "failed",
        error={
            "code": "validation",
            "message": "The generated report did not pass validation.",
            "retryable": False,
            "details": [
                {"code": "invalid_value", "path": "/body", "message": "Fix the report body."},
                {"code": "invalid_value", "path": "/title", "message": "Fix the title."},
            ],
        },
    )
    transport = FakeTransport(operation(), sse([event(0, "started", "accepted"), failed]))

    outcome = asyncio.run(client(transport).generate(report_request()))

    assert isinstance(outcome, ReportFailed)
    assert outcome.request_id == REQUEST_ID
    assert outcome.run_id == RUN
    assert outcome.error is not None
    assert [(detail.code, detail.path, detail.message) for detail in outcome.error.details] == [
        ("invalid_value", "/body", "Fix the report body."),
        ("invalid_value", "/title", "Fix the title."),
    ]
    assert not outcome.retryable


@pytest.mark.parametrize(
    ("code", "retryable", "details"),
    [
        ("provider", True, []),
        (
            "validation",
            False,
            [
                {"code": "invalid_value", "path": "/body", "message": "x"},
                {"code": "invalid_value", "path": "/title", "message": "y"},
            ],
        ),
    ],
)
def test_a_failed_run_is_a_failure_with_its_error(
    code: str, retryable: bool, details: list[dict[str, str]]
) -> None:
    failed = event(
        1,
        "failed",
        "failed",
        error={"code": code, "message": "No.", "retryable": retryable, "details": details},
    )
    outcome = report_outcome(ReportGenerationEvent.model_validate(failed))
    assert isinstance(outcome, ReportFailed)
    assert outcome.error is not None and outcome.error.code == code
    assert outcome.retryable is retryable
    assert not outcome.cancelled


def test_a_cancelled_run_is_a_failure_that_says_so() -> None:
    outcome = report_outcome(
        ReportGenerationEvent.model_validate(event(1, "cancelled", "cancelled"))
    )
    assert outcome == ReportFailed(request_id=REQUEST_ID, run_id=RUN, error=None, cancelled=True)
    assert outcome is not None and not outcome.retryable
    assert (
        report_outcome(ReportGenerationEvent.model_validate(event(0, "started", "accepted")))
        is None
    )


def test_stream_asks_for_partials_and_the_engine_in_the_query() -> None:
    partial = event(
        2,
        "progress",
        "streaming",
        report=document(),
        answer="Search led.",
        sections_written=1,
    )
    events = completed_events()
    events.insert(2, partial)
    for index, item in enumerate(events):
        item["sequence"] = index
    transport = FakeTransport(operation(), sse(events))

    received = asyncio.run(
        collect(client(transport, engine="offline").stream(report_request(), partial_ui=True))
    )

    assert transport.requests[0].url.endswith(
        "/v1/report-generations?partial_ui=true&engine=offline"
    )
    assert [item.stage for item in received] == [
        "accepted",
        "authoring",
        "streaming",
        "validated",
        "completed",
    ]
    assert received[2].sections_written == 1


def test_get_final_usage_reads_a_terminal_report_operation() -> None:
    payload = {
        "run_id": RUN,
        "request_id": REQUEST_ID,
        "status": "cancelled",
        "usage": {
            "provider": "openai",
            "model": "gpt-5-mini",
            "input_tokens": 34,
            "output_tokens": 5,
            "reasoning_tokens": None,
            "estimated_cost_usd": 0.002,
            "model_calls": None,
        },
    }
    transport = FakeTransport(
        FakeResponse(
            [json.dumps(payload).encode()],
            headers={"Content-Type": "application/json"},
        )
    )

    usage = asyncio.run(client(transport).get_final_usage(RUN))

    assert isinstance(usage, UsageSummary)
    assert usage.input_tokens == 34
    query = transport.requests[0]
    assert (query.method, query.url, query.body) == (
        "GET",
        f"https://littlepress.internal/v1/report-generations/{RUN}",
        b"",
    )
    assert query.headers["Authorization"] == "Bearer token"
    assert query.headers["X-LittlePress-Contract-Version"] == CONTRACT_VERSION


@pytest.mark.parametrize("status", [[], {}, 1])
def test_get_final_usage_rejects_a_non_string_report_status(status: object) -> None:
    transport = FakeTransport(
        FakeResponse(
            [json.dumps({"run_id": RUN, "status": status, "usage": {}}).encode()],
            headers={"Content-Type": "application/json"},
        )
    )

    with pytest.raises(CloudProtocolError, match="invalid operation status"):
        asyncio.run(client(transport).get_final_usage(RUN))


def test_an_invalid_request_is_refused_before_any_http_call() -> None:
    transport = FakeTransport()
    with pytest.raises(CloudProtocolError, match="ReportGenerationRequest is invalid"):
        asyncio.run(client(transport).generate(report_request(question="", surprise=1)))
    assert transport.requests == []


def test_a_refused_request_raises_with_clouds_details() -> None:
    refusal = FakeResponse(
        [
            json.dumps(
                {
                    "error": {
                        "code": "validation",
                        "message": "The request does not match the contract; see details.",
                        "retryable": False,
                        "details": [
                            {
                                "code": "missing_material",
                                "path": "",
                                "message": "missing_material: provide answer or data.",
                            }
                        ],
                    }
                }
            ).encode()
        ],
        status_code=422,
        headers={"Content-Type": "application/json"},
    )
    with pytest.raises(CloudHttpError) as failure:
        asyncio.run(client(FakeTransport(refusal)).generate(report_request(data=None, answer=None)))
    assert failure.value.status == 422
    assert failure.value.error is not None
    assert [detail.code for detail in failure.value.error.details] == ["missing_material"]


def test_a_dropped_stream_resumes_from_the_last_event() -> None:
    events = completed_events()
    transport = FakeTransport(
        operation(),
        FakeResponse([sse_body(events[:2])], error_after_chunks=read_error()),
        sse(events[2:]),
    )

    outcome = asyncio.run(client(transport).generate(report_request()))

    assert isinstance(outcome, ReportReady)
    assert transport.requests[2].headers["Last-Event-ID"] == "1"


def test_stopping_early_asks_cloud_to_cancel_the_run() -> None:
    transport = FakeTransport(operation(), sse(completed_events()[:2]), cancel_response())

    async def first_event() -> ReportGenerationEvent:
        stream = client(transport).stream(report_request())
        first = await stream.__anext__()
        await stream.aclose()  # type: ignore[attr-defined]
        return first

    assert asyncio.run(first_event()).event == "started"
    cancel = transport.requests[-1]
    assert (cancel.method, cancel.url) == (
        "POST",
        f"https://littlepress.internal/v1/report-generations/{RUN}/cancel",
    )


def test_a_request_id_cloud_would_refuse_is_refused_before_sending() -> None:
    transport = FakeTransport()
    with pytest.raises(CloudProtocolError, match="ReportGenerationRequest is invalid"):
        asyncio.run(client(transport).generate(report_request(request_id="daily report 1")))
    assert transport.requests == []


def test_events_from_a_newer_server_still_parse() -> None:
    newer = {**event(0, "started", "accepted"), "later_field": {"x": 1}}
    assert ReportGenerationEvent.model_validate(newer).run_id == RUN
    with pytest.raises(ValueError, match="require a report"):
        ReportGenerationEvent.model_validate(event(3, "completed", "completed"))


def test_the_request_model_accepts_a_typed_request() -> None:
    typed = ReportGenerationRequest.model_validate(
        report_request(instructions="For the CMO.", model="lmstudio/team/report-v1")
    )
    transport = FakeTransport(operation(), sse(completed_events()))
    outcome = asyncio.run(client(transport).generate(typed))
    assert isinstance(outcome, ReportReady)
    sent = json.loads(transport.requests[0].body)
    assert sent["instructions"] == "For the CMO."
    assert sent["model"] == "lmstudio/team/report-v1"


def test_report_client_lists_an_empty_model_catalog() -> None:
    transport = FakeTransport(
        FakeResponse(
            [b'{"models":[],"defaults":{"widget":null,"report":null}}'],
            headers={"Content-Type": "application/json"},
        )
    )

    catalog = asyncio.run(client(transport).list_models())

    assert catalog == ModelCatalog(models=(), defaults=ModelDefaults(widget=None, report=None))
    request = transport.requests[0]
    assert request.method == "GET"
    assert request.url == "https://littlepress.internal/v1/models"
    assert request.headers["Authorization"] == "Bearer token"
    assert request.headers["X-LittlePress-Contract-Version"] == "1.0"


def test_delayed_async_report_subscription_recovers_from_completed_only() -> None:
    transport = FakeTransport(operation(), sse([completed_events()[-1]]))
    outcome = asyncio.run(client(transport).generate(report_request()))
    assert isinstance(outcome, ReportReady)
    assert outcome.report["title"] == "Channels yesterday"
    assert outcome.answer == "Search led."
