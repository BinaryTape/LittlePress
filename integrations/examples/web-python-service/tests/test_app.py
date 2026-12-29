from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
import json
from pathlib import Path
import shutil
from typing import Any, cast

from fastapi import Request
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
import httpx
import pytest

from littlepress_contracts.contracts import (
    GenerateRequest,
    GenerationError,
    GenerationErrorDetail,
    GenerationEvent,
    SurfaceArtifact,
)
from littlepress_integrations import (
    CatalogTarget,
    CloudHttpError,
    ReportGenerationEvent,
    ReportGenerationRequest,
)

from app import (
    SAMPLES_DIR,
    ExampleConfig,
    RendererDeclaration,
    _stream_response,
    create_app,
)
from store import JsonResultStore


TARGET = RendererDeclaration(
    id="https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
    version="1.0.0",
    protocol="a2ui",
    protocol_version="1.0",
)


def widget_request(request_id: str = "customer.widget.test") -> dict[str, Any]:
    return {
        "contract_version": "1.0",
        "request_id": request_id,
        "actions": {
            "allowed": [
                {
                    "name": "ticket.escalate",
                    "label": "Escalate ticket",
                    "risk": "medium",
                    "loading_behavior": "surface",
                    "invokes_model": False,
                    "payload_schema": {
                        "type": "object",
                        "required": ["ticket_id"],
                        "properties": {"ticket_id": {"type": "string"}},
                        "additionalProperties": False,
                    },
                    "payload_bindings": {"ticket_id": {"source": "data", "path": "/ticket_id"}},
                }
            ],
            "required": ["ticket.escalate"],
        },
        "render_target": {
            "protocol": TARGET.protocol,
            "protocol_version": TARGET.protocol_version,
            "catalog": {"id": TARGET.id, "version": TARGET.version},
            "capabilities": [],
        },
        "footprint": "medium",
        "locale": "en",
        "state": "success",
        "chrome": {
            "frame": "card",
            "section_dividers": "subtle",
            "item_dividers": "inset",
        },
        "question": "What is the ticket status?",
        "instructions": "Show the ticket and allow escalation.",
        "data": {"ticket_id": "T-4821", "status": "in_progress"},
    }


def artifact(
    request_id: str = "customer.widget.test", run_id: str = "run_widget_1"
) -> SurfaceArtifact:
    return SurfaceArtifact.model_validate(
        {
            "contract_version": "1.0",
            "artifact_id": "artifact_widget_1",
            "request_id": request_id,
            "run_id": run_id,
            "surface_id": "surface_widget_1",
            "revision": 0,
            "protocol": {
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            },
            "catalog": {"id": TARGET.id, "version": TARGET.version},
            "messages": [
                {
                    "version": "v1.0",
                    "createSurface": {
                        "surfaceId": "surface_widget_1",
                        "catalogId": TARGET.id,
                        "sendDataModel": True,
                        "components": [
                            {"id": "root", "component": "lp.stack", "children": ["title"]},
                            {"id": "title", "component": "lp.text", "text": "Ticket T-4821"},
                        ],
                        "dataModel": {"data": {"ticket_id": "T-4821"}},
                    },
                }
            ],
            "source": {"id": "littlepress.foundation", "version": "0.0.2"},
        }
    )


class FakeWidgets:
    def __init__(
        self,
        *,
        catalogs: tuple[CatalogTarget, ...] = (CatalogTarget.model_validate(TARGET.model_dump()),),
    ) -> None:
        self.catalogs = catalogs
        self.generated = 0
        self.updates: list[Any] = []

    async def update_data(
        self, request: GenerateRequest, run_id: str, data: Any
    ) -> SurfaceArtifact:
        self.updates.append(data)
        refreshed = artifact(request.request_id, run_id)
        refreshed.revision = len(self.updates)
        return refreshed

    async def list_catalogs(self) -> tuple[CatalogTarget, ...]:
        return self.catalogs

    def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
        self.generated += 1

        async def events() -> AsyncIterator[GenerationEvent]:
            run_id = "run_widget_1"
            yield GenerationEvent(
                contract_version="1.0",
                event="started",
                request_id=request.request_id,
                run_id=run_id,
                sequence=0,
                stage="start",
            )
            yield GenerationEvent(
                contract_version="1.0",
                event="completed",
                request_id=request.request_id,
                run_id=run_id,
                sequence=1,
                stage="complete",
                artifact=artifact(request.request_id, run_id),
            )

        return events()


class MismatchedWidgets(FakeWidgets):
    def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
        self.generated += 1

        async def events() -> AsyncIterator[GenerationEvent]:
            wrong = artifact(request.request_id).model_dump(mode="json")
            wrong["catalog"]["version"] = "9.9.9"
            yield GenerationEvent(
                contract_version="1.0",
                event="completed",
                request_id=request.request_id,
                run_id="run_widget_wrong",
                sequence=0,
                stage="complete",
                artifact=SurfaceArtifact.model_validate(wrong),
            )

        return events()


class FakeReports:
    def __init__(self) -> None:
        self.requests: list[object] = []

    def stream(self, request: object, *, partial_ui: bool) -> AsyncIterator[ReportGenerationEvent]:
        self.requests.append(request)

        async def events() -> AsyncIterator[ReportGenerationEvent]:
            if getattr(request, "data") is None and getattr(request, "answer") is None:
                raise CloudHttpError(
                    422,
                    "Report material is missing.",
                    error=GenerationError(
                        code="validation",
                        message="Report material is missing.",
                        retryable=False,
                        details=[
                            GenerationErrorDetail(
                                code="missing_material",
                                path="",
                                message="At least one material field is required.",
                            )
                        ],
                    ),
                )
            request_id = getattr(request, "request_id")
            yield ReportGenerationEvent(
                contract_version="1.0",
                event="completed",
                request_id=request_id,
                run_id="run_report_1",
                sequence=0,
                stage="complete",
                report={
                    "title": "Daily report",
                    "body": artifact(request_id, "run_report_1").model_dump(mode="json"),
                },
                answer="The report is ready.",
            )

        return events()


class MismatchedReports(FakeReports):
    def stream(self, request: object, *, partial_ui: bool) -> AsyncIterator[ReportGenerationEvent]:
        self.requests.append(request)

        async def events() -> AsyncIterator[ReportGenerationEvent]:
            request_id = getattr(request, "request_id")
            wrong = artifact(request_id, "run_report_wrong").model_dump(mode="json")
            wrong["protocol"]["version"] = "v9.9"
            yield ReportGenerationEvent(
                contract_version="1.0",
                event="completed",
                request_id=request_id,
                run_id="run_report_wrong",
                sequence=0,
                stage="complete",
                report={"title": "Wrong report", "body": wrong},
                answer="This result must not be saved.",
            )

        return events()


def config(tmp_path: Path) -> ExampleConfig:
    examples = tmp_path / "examples"
    examples.mkdir()
    (examples / "widget.json").write_text(json.dumps(widget_request()), encoding="utf-8")
    shutil.copy2(SAMPLES_DIR / "monitor.json", examples / "monitor.json")
    (examples / "report.json").write_text(
        json.dumps(
            {
                "contract_version": "1.0",
                "request_id": "customer.report.test",
                "question": "How did channels perform?",
                "locale": "en",
                "data": [{"tool": "metrics", "result": {"leads": 12}}],
            }
        ),
        encoding="utf-8",
    )
    return ExampleConfig(
        api_base_url="https://cloud.example.test",
        api_token="secret-token",
        examples_dir=examples,
        saved_dir=tmp_path / "saved",
    )


def test_bootstrap_and_every_generation_require_an_exact_current_catalog(tmp_path: Path) -> None:
    widgets = FakeWidgets(catalogs=())
    app = create_app(config(tmp_path), widgets=widgets, reports=FakeReports())  # type: ignore[arg-type]

    with TestClient(app) as client:
        assert client.post("/api/bootstrap", json=TARGET.model_dump()).status_code == 409
        assert client.post("/api/widget-runs", json=TARGET.model_dump()).status_code == 409
        assert (
            client.post(
                "/api/report-runs",
                json={"renderer": TARGET.model_dump(), "scenario": "success"},
            ).status_code
            == 409
        )

    assert widgets.generated == 0


@pytest.mark.parametrize(
    ("path", "body", "widgets", "reports"),
    [
        ("/api/widget-runs", TARGET.model_dump(), MismatchedWidgets(), FakeReports()),
        (
            "/api/report-runs",
            {"renderer": TARGET.model_dump(), "scenario": "success"},
            FakeWidgets(),
            MismatchedReports(),
        ),
    ],
)
def test_mismatched_completed_artifact_is_rejected_and_not_saved(
    tmp_path: Path,
    path: str,
    body: dict[str, Any],
    widgets: FakeWidgets,
    reports: FakeReports,
) -> None:
    app = create_app(config(tmp_path), widgets=widgets, reports=reports)  # type: ignore[arg-type]

    with TestClient(app) as client:
        response = client.post(path, json=body)

    assert response.status_code == 502
    assert JsonResultStore(tmp_path / "saved").list() == []


def test_widget_and_report_successes_are_saved_and_reopen_without_generation(
    tmp_path: Path,
) -> None:
    widgets = FakeWidgets()
    app = create_app(config(tmp_path), widgets=widgets, reports=FakeReports())  # type: ignore[arg-type]

    with TestClient(app) as client:
        widget = client.post("/api/widget-runs", json=TARGET.model_dump())
        report = client.post(
            "/api/report-runs", json={"renderer": TARGET.model_dump(), "scenario": "success"}
        )
        assert widget.status_code == report.status_code == 200
        assert "saved_id" in widget.text
        assert "saved_id" in report.text
        summaries = client.get("/api/saved").json()
        assert {item["kind"] for item in summaries} == {"widget", "report"}
        reopened = client.get(f"/api/saved/{summaries[0]['saved_id']}")
        assert reopened.status_code == 200

    restarted_store = JsonResultStore(tmp_path / "saved")
    assert len(restarted_store.list()) == 2
    assert widgets.generated == 1


def test_failure_demo_uses_the_report_endpoint_missing_material_contract(tmp_path: Path) -> None:
    reports = FakeReports()
    app = create_app(config(tmp_path), widgets=FakeWidgets(), reports=reports)  # type: ignore[arg-type]

    with TestClient(app) as client:
        response = client.post(
            "/api/report-runs",
            json={"renderer": TARGET.model_dump(), "scenario": "missing_material"},
        )

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["code"] == "missing_material"
    assert getattr(reports.requests[0], "data") is None
    assert JsonResultStore(tmp_path / "saved").list() == []


def test_shared_host_bridge_deduplicates_retry_and_rejects_changed_content(tmp_path: Path) -> None:
    settings = config(tmp_path)
    saved = JsonResultStore(settings.saved_dir)
    record = saved.save(
        kind="widget",
        run_id="run_widget_1",
        request=widget_request(),
        result=artifact().model_dump(mode="json"),
    )
    app = create_app(
        settings,
        widgets=FakeWidgets(),  # type: ignore[arg-type]
        reports=FakeReports(),  # type: ignore[arg-type]
        result_store=saved,
    )
    first = {
        "name": "ticket.escalate",
        "payload": {"ticket_id": "T-4821"},
        "invocationId": "invoke_retry_1",
    }

    with TestClient(app) as client:
        one = client.post(f"/api/saved/{record.saved_id}/actions", json=first)
        retry = client.post(f"/api/saved/{record.saved_id}/actions", json=first)
        conflict = client.post(
            f"/api/saved/{record.saved_id}/actions",
            json={**first, "payload": {"ticket_id": "T-9999"}},
        )
        new_click = client.post(
            f"/api/saved/{record.saved_id}/actions",
            json={**first, "invocationId": "invoke_new_click_2"},
        )

    assert one.status_code == retry.status_code == new_click.status_code == 200
    assert one.json() == retry.json()
    assert one.json() != new_click.json()
    assert conflict.status_code == 409


class BlockingStream:
    def __init__(self) -> None:
        self.closed = False
        self.cancelled = False

    def __aiter__(self) -> BlockingStream:
        return self

    async def __anext__(self) -> GenerationEvent:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        raise StopAsyncIteration

    async def aclose(self) -> None:
        self.closed = True


class FirstThenBlockingStream(BlockingStream):
    def __init__(self) -> None:
        super().__init__()
        self.first = True

    async def __anext__(self) -> GenerationEvent:
        if self.first:
            self.first = False
            return GenerationEvent(
                contract_version="1.0",
                event="started",
                request_id="customer.widget.disconnect",
                run_id="run_disconnect",
                sequence=0,
                stage="start",
            )
        return await super().__anext__()


class DisconnectRequest:
    def __init__(self, states: list[bool]) -> None:
        self.states = states
        self.calls = 0

    async def is_disconnected(self) -> bool:
        self.calls += 1
        if len(self.states) > 1:
            return self.states.pop(0)
        return self.states[0]


async def stream_response(
    tmp_path: Path, stream: AsyncIterator[GenerationEvent], disconnects: list[bool]
) -> object:
    return await _stream_response(
        http_request=cast(Request, DisconnectRequest(disconnects)),
        events=stream,
        target=TARGET,
        request_body=widget_request(),
        kind="widget",
        store=JsonResultStore(tmp_path / "saved"),
        token="secret-token",
    )


@pytest.mark.asyncio
async def test_disconnect_before_first_event_cancels_awaits_and_closes_sdk_stream(
    tmp_path: Path,
) -> None:
    stream = BlockingStream()

    response = await stream_response(tmp_path, stream, [True])

    assert getattr(response, "status_code") == 499
    assert stream.cancelled
    assert stream.closed


@pytest.mark.asyncio
async def test_closing_response_after_first_event_cancels_awaits_and_closes_sdk_stream(
    tmp_path: Path,
) -> None:
    stream = FirstThenBlockingStream()

    response = await stream_response(tmp_path, stream, [False])
    assert isinstance(response, StreamingResponse)
    body = cast(AsyncGenerator[str | bytes | memoryview, None], response.body_iterator)
    first_frame = await anext(body)
    await body.aclose()

    assert isinstance(first_frame, str)
    assert '"event":"started"' in first_frame
    assert stream.closed


@pytest.mark.asyncio
async def test_streaming_body_leaves_disconnect_detection_to_streaming_response(
    tmp_path: Path,
) -> None:
    async def events() -> AsyncIterator[GenerationEvent]:
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id="customer.widget.standard-body",
            run_id="run_standard_body",
            sequence=0,
            stage="start",
        )
        yield GenerationEvent(
            contract_version="1.0",
            event="completed",
            request_id="customer.widget.standard-body",
            run_id="run_standard_body",
            sequence=1,
            stage="complete",
            artifact=artifact("customer.widget.standard-body", "run_standard_body"),
        )

    request = DisconnectRequest([False])
    response = await _stream_response(
        http_request=cast(Request, request),
        events=events(),
        target=TARGET,
        request_body=widget_request(),
        kind="widget",
        store=JsonResultStore(tmp_path / "saved"),
        token="secret-token",
    )
    assert isinstance(response, StreamingResponse)
    frames = [frame async for frame in response.body_iterator]

    assert len(frames) == 2
    assert request.calls == 1


@pytest.mark.asyncio
async def test_completed_event_wins_when_disconnect_arrives_in_the_same_turn(
    tmp_path: Path,
) -> None:
    async def completed() -> AsyncIterator[GenerationEvent]:
        yield GenerationEvent(
            contract_version="1.0",
            event="completed",
            request_id="customer.widget.complete-race",
            run_id="run_complete_race",
            sequence=0,
            stage="complete",
            artifact=artifact("customer.widget.complete-race", "run_complete_race"),
        )

    response = await stream_response(tmp_path, completed(), [True])
    assert isinstance(response, StreamingResponse)
    body = aiter(response.body_iterator)
    first_frame = await anext(body)
    with pytest.raises(StopAsyncIteration):
        await anext(body)

    assert isinstance(first_frame, str)
    assert "saved_id" in first_frame
    assert len(JsonResultStore(tmp_path / "saved").list()) == 1


@pytest.mark.asyncio
async def test_asgi_task_cancellation_awaits_and_closes_the_pending_sdk_read(
    tmp_path: Path,
) -> None:
    stream = FirstThenBlockingStream()
    response = await stream_response(tmp_path, stream, [False])
    assert isinstance(response, StreamingResponse)
    body = aiter(response.body_iterator)
    await anext(body)
    waiting: asyncio.Future[str | bytes | memoryview] = asyncio.ensure_future(anext(body))
    await asyncio.sleep(0)

    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting

    assert stream.cancelled
    assert stream.closed


@pytest.mark.parametrize("failure", ["catalog", "transport", "http", "save", "eof"])
def test_error_after_started_is_an_explicit_failed_frame(tmp_path: Path, failure: str) -> None:
    class FailingWidgets(FakeWidgets):
        def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
            async def events() -> AsyncIterator[GenerationEvent]:
                source = super(FailingWidgets, self).generate(request)
                yield await anext(source)
                if failure == "transport":
                    raise httpx.ReadError("upstream connection closed")
                if failure == "http":
                    raise CloudHttpError(401, "secret-token rejected")
                if failure == "eof":
                    return
                terminal = await anext(source)
                if failure == "catalog":
                    assert terminal.artifact is not None
                    terminal.artifact.catalog.version = "9.9.9"
                yield terminal

            return events()

    class FailingStore(JsonResultStore):
        def save(self, **kwargs: Any) -> Any:
            if failure == "save":
                raise OSError("secret-token storage path")
            return super().save(**kwargs)

    settings = config(tmp_path)
    app = create_app(
        settings,
        widgets=FailingWidgets(),  # type: ignore[arg-type]
        reports=FakeReports(),  # type: ignore[arg-type]
        result_store=FailingStore(settings.saved_dir),
    )
    with TestClient(app) as client:
        response = client.post("/api/widget-runs", json=TARGET.model_dump())
    frames = [
        json.loads(frame.removeprefix("data: ")) for frame in response.text.strip().split("\n\n")
    ]
    assert response.status_code == 200
    assert [frame["event"] for frame in frames] == ["started", "failed"]
    assert frames[-1]["error"]["message"]
    assert "secret-token" not in response.text
    assert JsonResultStore(settings.saved_dir).list() == []


@pytest.mark.parametrize(
    ("upstream", "expected"),
    [(401, 502), (403, 502), (404, 502), (422, 422), (429, 502), (503, 503)],
)
@pytest.mark.parametrize("operation", ["catalog", "generate"])
def test_upstream_errors_keep_browser_credentials_separate(
    tmp_path: Path, upstream: int, expected: int, operation: str
) -> None:
    class UnavailableWidgets(FakeWidgets):
        async def list_catalogs(self) -> tuple[CatalogTarget, ...]:
            if operation == "catalog":
                raise CloudHttpError(upstream, "secret-token rejected")
            return await super().list_catalogs()

        def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
            async def events() -> AsyncIterator[GenerationEvent]:
                raise CloudHttpError(upstream, "secret-token rejected")
                yield  # pragma: no cover

            return events()

    app = create_app(config(tmp_path), widgets=UnavailableWidgets(), reports=FakeReports())  # type: ignore[arg-type]
    with TestClient(app) as client:
        response = client.post("/api/widget-runs", json=TARGET.model_dump())
    assert response.status_code == expected
    assert "secret-token" not in response.text


def test_lost_action_response_queries_original_receipt_without_redispatch(tmp_path: Path) -> None:
    settings = config(tmp_path)
    saved = JsonResultStore(settings.saved_dir)
    record = saved.save(
        kind="widget",
        run_id="run_widget_1",
        request=widget_request(),
        result=artifact().model_dump(mode="json"),
    )
    app = create_app(settings, widgets=FakeWidgets(), reports=FakeReports(), result_store=saved)  # type: ignore[arg-type]
    path = f"/api/saved/{record.saved_id}/actions"
    with TestClient(app) as client:
        assert client.get(path + "/invoke_lost").json()["outcome"] == {"status": "unknown"}
        lost = client.post(
            path,
            json={
                "name": "ticket.escalate",
                "payload": {"ticket_id": "T-4821"},
                "invocationId": "invoke_lost",
                "simulateResponseLoss": True,
            },
        )
        assert lost.status_code == 504
        assert lost.json()["outcome"] == {"status": "unknown"}
        queried = client.get(path + "/invoke_lost").json()
        assert queried["outcome"] == {
            "status": "succeeded",
            "message": "The demo escalation was recorded.",
        }
        assert client.get(path + "/invoke_lost").json() == queried
        assert len(list(settings.saved_dir.glob("action_*.json"))) == 1
        assert client.get(path + "/invoke_other").json()["outcome"] == {"status": "unknown"}
    restarted = create_app(settings, widgets=FakeWidgets(), reports=FakeReports())  # type: ignore[arg-type]
    with TestClient(restarted) as client:
        assert client.get(path + "/invoke_lost").json() == queried


def test_missing_selected_handler_is_refused_before_generation(tmp_path: Path) -> None:
    settings = config(tmp_path)
    path = settings.examples_dir / "widget.json"
    request = json.loads(path.read_text(encoding="utf-8"))
    request["actions"]["allowed"][0]["name"] = "ticket.unhandled"
    request["actions"]["required"] = ["ticket.unhandled"]
    path.write_text(json.dumps(request), encoding="utf-8")
    widgets = FakeWidgets()
    app = create_app(settings, widgets=widgets, reports=FakeReports())  # type: ignore[arg-type]
    with TestClient(app) as client:
        response = client.post("/api/widget-runs", json=TARGET.model_dump())
    assert response.status_code == 422
    assert response.json()["detail"] == "A selected action has no configured Host handler."
    assert widgets.generated == 0


def test_samples_are_the_default_templates_and_match_the_installed_contracts() -> None:
    settings = ExampleConfig.from_environment(
        {"LITTLEPRESS_API_BASE_URL": "http://127.0.0.1:8080", "LITTLEPRESS_API_TOKEN": "t"}
    )
    assert settings.examples_dir == SAMPLES_DIR
    widget = GenerateRequest.model_validate_json((SAMPLES_DIR / "widget.json").read_text())
    assert [action.name for action in widget.actions.allowed] == ["ticket.escalate"]
    monitor = GenerateRequest.model_validate_json((SAMPLES_DIR / "monitor.json").read_text())
    assert monitor.actions.allowed == []
    assert settings.live_interval_seconds == 2.0
    ReportGenerationRequest.model_validate_json((SAMPLES_DIR / "report.json").read_text())

    custom = ExampleConfig.from_environment(
        {
            "LITTLEPRESS_API_BASE_URL": "http://127.0.0.1:8080",
            "LITTLEPRESS_API_TOKEN": "t",
            "LITTLEPRESS_EXAMPLES_DIR": "/srv/templates",
        }
    )
    assert custom.examples_dir == Path("/srv/templates")


def frames(text: str) -> list[dict[str, Any]]:
    return [json.loads(frame.removeprefix("data: ")) for frame in text.strip().split("\n\n")]


def live_config(tmp_path: Path, updates: int = 3) -> ExampleConfig:
    settings = config(tmp_path)
    return ExampleConfig(
        api_base_url=settings.api_base_url,
        api_token=settings.api_token,
        examples_dir=settings.examples_dir,
        saved_dir=settings.saved_dir,
        live_interval_seconds=0,
        live_max_updates=updates,
    )


def saved_id_of(response: httpx.Response) -> str:
    return str(next(frame["saved_id"] for frame in frames(response.text) if "saved_id" in frame))


def test_live_updates_refresh_the_monitor_in_revision_order_without_generating(
    tmp_path: Path,
) -> None:
    widgets = FakeWidgets()
    settings = live_config(tmp_path)
    app = create_app(settings, widgets=widgets, reports=FakeReports())  # type: ignore[arg-type]

    with TestClient(app) as client:
        saved_id = saved_id_of(client.post("/api/monitor-runs", json=TARGET.model_dump()))
        response = client.get(f"/api/saved/{saved_id}/live")

    assert response.status_code == 200
    received = frames(response.text)
    assert [frame["event"] for frame in received] == ["live", "data", "data", "data", "ended"]
    assert [frame["revision"] for frame in received if frame["event"] == "data"] == [1, 2, 3]
    assert widgets.generated == 1
    sample = json.loads((SAMPLES_DIR / "monitor.json").read_text(encoding="utf-8"))["data"]
    for data in widgets.updates:
        # The Host keeps the generated shape: same keys and the same metric rows.
        assert data.keys() == sample.keys()
        assert data["device_id"] == "line-2"
        assert [row["label"] for row in data["metrics"]] == [
            row["label"] for row in sample["metrics"]
        ]
    # The saved record keeps the generated snapshot.
    assert JsonResultStore(settings.saved_dir).get(saved_id).result["revision"] == 0


def test_live_updates_need_a_saved_widget_with_a_live_source(tmp_path: Path) -> None:
    app = create_app(live_config(tmp_path), widgets=FakeWidgets(), reports=FakeReports())  # type: ignore[arg-type]

    with TestClient(app) as client:
        ticket = saved_id_of(client.post("/api/widget-runs", json=TARGET.model_dump()))
        report = saved_id_of(
            client.post(
                "/api/report-runs", json={"renderer": TARGET.model_dump(), "scenario": "success"}
            )
        )
        assert client.get(f"/api/saved/{ticket}/live").status_code == 409
        assert client.get(f"/api/saved/{report}/live").status_code == 409
        assert client.get("/api/saved/saved_missing/live").status_code == 404


@pytest.mark.parametrize("failure", ["regenerate", "transport", "catalog"])
def test_a_refused_or_unreadable_update_ends_the_stream_with_a_failed_frame(
    tmp_path: Path, failure: str
) -> None:
    class RefusingWidgets(FakeWidgets):
        async def update_data(
            self, request: GenerateRequest, run_id: str, data: Any
        ) -> SurfaceArtifact:
            refreshed = await super().update_data(request, run_id, data)
            if len(self.updates) < 2:
                return refreshed
            if failure == "regenerate":
                raise CloudHttpError(
                    422,
                    "secret-token refused",
                    error=GenerationError(
                        code="validation",
                        message="secret-token: generate a new Widget.",
                        retryable=False,
                        details=[
                            GenerationErrorDetail(
                                path="/items", code="regenerate_required", message="Regenerate."
                            )
                        ],
                    ),
                )
            if failure == "transport":
                raise httpx.ReadError("upstream connection closed")
            refreshed.catalog.version = "9.9.9"
            return refreshed

    widgets = RefusingWidgets()
    app = create_app(live_config(tmp_path), widgets=widgets, reports=FakeReports())  # type: ignore[arg-type]

    with TestClient(app) as client:
        saved_id = saved_id_of(client.post("/api/monitor-runs", json=TARGET.model_dump()))
        response = client.get(f"/api/saved/{saved_id}/live")
        # The stream released the run, so the browser can start a new one.
        assert client.get(f"/api/saved/{saved_id}/live").status_code == 200

    received = frames(response.text)
    assert [frame["event"] for frame in received] == ["live", "data", "failed"]
    assert "secret-token" not in response.text
    if failure == "regenerate":
        assert received[-1]["error"]["details"][0]["code"] == "regenerate_required"
    else:
        assert received[-1]["error"]["code"] == "upstream_gateway"


def test_an_error_from_the_live_source_ends_the_stream_without_its_text(tmp_path: Path) -> None:
    class BrokenSource:
        def next_data(self, base: dict[str, Any]) -> dict[str, Any]:
            raise OSError("historian at 10.0.0.7 refused the connection")

    app = create_app(
        live_config(tmp_path),
        widgets=FakeWidgets(),  # type: ignore[arg-type]
        reports=FakeReports(),  # type: ignore[arg-type]
        live_sources=lambda device_id: BrokenSource(),
    )
    with TestClient(app) as client:
        saved_id = saved_id_of(client.post("/api/monitor-runs", json=TARGET.model_dump()))
        response = client.get(f"/api/saved/{saved_id}/live")
        # The stream released the run.
        assert client.get(f"/api/saved/{saved_id}/live").status_code == 200

    received = frames(response.text)
    assert [frame["event"] for frame in received] == ["live", "failed"]
    assert received[-1]["error"]["code"] == "live_source"
    assert "10.0.0.7" not in response.text


def test_a_blocking_source_leaves_the_bff_free_and_a_second_stream_is_refused(
    tmp_path: Path,
) -> None:
    seen: list[int] = []

    class AskingSource:
        """Asks the BFF for a second stream while the first one waits for this reading."""

        def next_data(self, base: dict[str, Any]) -> dict[str, Any]:
            seen.append(client.get(f"/api/saved/{saved_id}/live").status_code)
            return base

    app = create_app(
        live_config(tmp_path, updates=1),
        widgets=FakeWidgets(),  # type: ignore[arg-type]
        reports=FakeReports(),  # type: ignore[arg-type]
        live_sources=lambda device_id: AskingSource(),
    )
    with TestClient(app) as client:
        saved_id = saved_id_of(client.post("/api/monitor-runs", json=TARGET.model_dump()))
        response = client.get(f"/api/saved/{saved_id}/live")

    assert seen == [409]
    assert [frame["event"] for frame in frames(response.text)] == ["live", "data", "ended"]


@pytest.mark.parametrize("value", ["0.1", "soon", "nan", "-2"])
def test_live_interval_must_be_a_sensible_number_of_seconds(value: str) -> None:
    with pytest.raises(ValueError, match="LITTLEPRESS_LIVE_INTERVAL_SECONDS"):
        ExampleConfig.from_environment(
            {
                "LITTLEPRESS_API_BASE_URL": "http://127.0.0.1:8080",
                "LITTLEPRESS_API_TOKEN": "t",
                "LITTLEPRESS_LIVE_INTERVAL_SECONDS": value,
            }
        )
