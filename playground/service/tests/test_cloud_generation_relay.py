import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Iterable, Mapping
from contextlib import asynccontextmanager, suppress
import json
import socket
import subprocess
import sys
from typing import Any, cast

from fastapi import FastAPI
import httpx
from fastapi.testclient import TestClient
import pytest
import uvicorn
from starlette.responses import StreamingResponse

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    GenerateRequest,
    GenerationEvent,
    SurfaceArtifact,
)
from littlepress_integrations import CloudGenerator, HostActionError, HttpRequest, HttpResponse

from littlepress_playground.cloud_generation import (
    MATERIAL_FALLBACK_HEADER,
    CloudRelayConfig,
    CloudRelayConfigurationError,
    WidgetActionRegistry,
    WidgetActionRequest,
    _relay_response,
    create_cloud_generation_router,
    relay_response,
)


BASE_URL = "https://cloud.example.test"
TOKEN = "playground-test-token"
WIDGET_REQUEST_ID = "req_playground_widget_001"
WIDGET_RUN_ID = "run_playground_widget_001"
REPORT_REQUEST_ID = "req_playground_report_001"
REPORT_RUN_ID = "run_playground_report_001"


class FakeResponse:
    def __init__(
        self,
        chunks: Iterable[bytes],
        *,
        status_code: int = 200,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        self._chunks = list(chunks)
        self.status_code = status_code
        self.headers: Mapping[str, str] = dict(headers or {"Content-Type": "text/event-stream"})
        self.closed = False

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        async def iterate() -> AsyncIterator[bytes]:
            for chunk in self._chunks:
                yield chunk

        return iterate()

    async def aclose(self) -> None:
        self.closed = True


class FakeTransport:
    def __init__(self, *outcomes: FakeResponse | BaseException) -> None:
        self.outcomes = list(outcomes)
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


class HeldOpenResponse(FakeResponse):
    def __init__(self) -> None:
        super().__init__([])
        self.entered = asyncio.Event()

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        async def iterate() -> AsyncIterator[bytes]:
            self.entered.set()
            await asyncio.Event().wait()
            yield b""  # pragma: no cover - keeps this an async generator

        return iterate()


class StartedThenHeldOpenResponse(FakeResponse):
    def __init__(self) -> None:
        super().__init__([])

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        async def iterate() -> AsyncIterator[bytes]:
            event = widget_event(0, "started", "accepted").model_dump(
                mode="json", exclude_none=True
            )
            yield f"data: {json.dumps(event, separators=(',', ':'))}\n\n".encode()
            await asyncio.Event().wait()
            yield b""  # pragma: no cover - keeps this an async generator

        return iterate()


@asynccontextmanager
async def running_server(app: FastAPI) -> AsyncIterator[int]:
    server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server_socket.bind(("127.0.0.1", 0))
    server_socket.listen()
    server_socket.setblocking(False)
    port = int(server_socket.getsockname()[1])
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=port,
            lifespan="off",
            access_log=False,
            log_level="error",
            timeout_graceful_shutdown=1,
        )
    )
    task = asyncio.create_task(server.serve(sockets=[server_socket]))
    try:
        deadline = asyncio.get_running_loop().time() + 3
        while not server.started:
            if task.done():
                await task
                raise AssertionError("uvicorn stopped before it became ready")
            if asyncio.get_running_loop().time() >= deadline:
                raise AssertionError("uvicorn did not become ready")
            await asyncio.sleep(0.01)
        yield port
    finally:
        server.should_exit = True
        try:
            await asyncio.wait_for(task, timeout=3)
        except TimeoutError:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        server_socket.close()


def widget_request() -> dict[str, Any]:
    return {
        "contract_version": CONTRACT_VERSION,
        "request_id": WIDGET_REQUEST_ID,
        "question": "Show today's appointments.",
        "data": {"title": "Appointments", "items": [{"time": "09:00"}]},
        "actions": {"allowed": [], "required": []},
        "locale": "en",
        "footprint": "medium",
        "state": "success",
        "chrome": {
            "frame": "card",
            "section_dividers": "subtle",
            "item_dividers": "inset",
        },
        "render_target": {
            "protocol": "a2ui",
            "protocol_version": "1.0",
            "catalog": {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"},
            "capabilities": [],
        },
    }


def widget_artifact() -> SurfaceArtifact:
    return SurfaceArtifact.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "artifact_id": "artifact_playground_widget_001",
            "request_id": WIDGET_REQUEST_ID,
            "run_id": WIDGET_RUN_ID,
            "surface_id": "surface_playground_widget_001",
            "revision": 0,
            "protocol": {
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            },
            "catalog": {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"},
            "messages": [
                {
                    "version": "v1.0",
                    "createSurface": {
                        "surfaceId": "surface_playground_widget_001",
                        "catalogId": "https://littlepress.ai/catalogs/base",
                        "sendDataModel": True,
                        "components": [
                            {"id": "root", "component": "lp.stack", "children": ["title"]},
                            {
                                "id": "title",
                                "component": "lp.text",
                                "text": {"path": "/data/title"},
                            },
                        ],
                        "dataModel": {"data": {"title": "Appointments"}},
                    },
                }
            ],
            "source": {"id": "littlepress.foundation", "version": "0.0.1"},
        }
    )


def widget_event(sequence: int, kind: str, stage: str, **payload: Any) -> GenerationEvent:
    return GenerationEvent.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "event": kind,
            "request_id": WIDGET_REQUEST_ID,
            "run_id": WIDGET_RUN_ID,
            "sequence": sequence,
            "stage": stage,
            **payload,
        }
    )


def report_request() -> dict[str, Any]:
    return {
        "contract_version": CONTRACT_VERSION,
        "request_id": REPORT_REQUEST_ID,
        "question": "How many appointments are scheduled?",
        "locale": "en",
        "data": [{"tool": "appointments", "result": {"count": 1}}],
        "sources": [{"id": "calendar", "label": "Calendar", "mock": False}],
    }


def report_event(sequence: int, kind: str, stage: str, **payload: Any) -> dict[str, Any]:
    return {
        "contract_version": CONTRACT_VERSION,
        "event": kind,
        "request_id": REPORT_REQUEST_ID,
        "run_id": REPORT_RUN_ID,
        "sequence": sequence,
        "stage": stage,
        **payload,
    }


def operation(request_id: str, run_id: str, resource: str) -> FakeResponse:
    return FakeResponse(
        [
            json.dumps(
                {
                    "run_id": run_id,
                    "request_id": request_id,
                    "status": "accepted",
                    "event_url": f"/v1/{resource}/{run_id}/events",
                    "status_url": f"/v1/{resource}/{run_id}",
                }
            ).encode()
        ],
        status_code=202,
        headers={"Content-Type": "application/json"},
    )


def sse(events: Iterable[GenerationEvent | dict[str, Any]]) -> FakeResponse:
    serialized = []
    for event in events:
        payload = (
            event.model_dump(mode="json", exclude_none=True)
            if isinstance(event, GenerationEvent)
            else event
        )
        serialized.append(
            f"id: {payload['sequence']}\nevent: {payload['event']}\n"
            f"data: {json.dumps(payload, separators=(',', ':'))}\n\n"
        )
    body = "".join(serialized).encode()
    return FakeResponse([body[:11], body[11:]])


def cancel_response() -> FakeResponse:
    return FakeResponse([b'{"status":"cancelled"}'], headers={"Content-Type": "application/json"})


def app_with(
    transport: FakeTransport,
    config: CloudRelayConfig | None = None,
    *,
    action_registry: WidgetActionRegistry | None = None,
) -> FastAPI:
    app = FastAPI()
    app.include_router(
        create_cloud_generation_router(
            config or CloudRelayConfig(BASE_URL, TOKEN, "offline"),
            transport=transport,
            action_registry=action_registry,
        )
    )
    return app


def actionable_widget_request() -> dict[str, Any]:
    return {
        **widget_request(),
        "data": {"title": "Appointments", "ticket_id": "ticket_001"},
        "actions": {
            "allowed": [
                {
                    "name": "ticket.escalate",
                    "label": "Escalate ticket",
                    "risk": "low",
                    "loading_behavior": "component",
                    "invokes_model": False,
                    "payload_schema": {
                        "type": "object",
                        "properties": {"ticket_id": {"type": "string"}},
                        "required": ["ticket_id"],
                        "additionalProperties": False,
                    },
                    "payload_bindings": {
                        "ticket_id": {"source": "data", "path": "/ticket_id"}
                    },
                }
            ],
            "required": ["ticket.escalate"],
        },
    }


def action_body(
    *, invocation_id: str = "invoke_playground_001", ticket_id: str = "ticket_001"
) -> dict[str, Any]:
    return {
        "request_id": WIDGET_REQUEST_ID,
        "artifact_id": widget_artifact().artifact_id,
        "invocation_id": invocation_id,
        "action_name": "ticket.escalate",
        "item_id": None,
        "payload": {"ticket_id": ticket_id},
    }


def alternate_completed() -> tuple[GenerateRequest, GenerationEvent]:
    request_id = "req_playground_widget_002"
    run_id = "run_playground_widget_002"
    request = GenerateRequest.model_validate(
        {**actionable_widget_request(), "request_id": request_id}
    )
    artifact_data = widget_artifact().model_dump(mode="json")
    artifact_data.update(
        {
            "artifact_id": "artifact_playground_widget_002",
            "request_id": request_id,
            "run_id": run_id,
        }
    )
    artifact = SurfaceArtifact.model_validate(artifact_data)
    event = GenerationEvent.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "event": "completed",
            "request_id": request_id,
            "run_id": run_id,
            "sequence": 0,
            "stage": "completed",
            "artifact": artifact,
        }
    )
    return request, event


def test_model_catalog_relay_uses_sdk_and_keeps_opaque_ids_and_engine() -> None:
    payload = {
        "models": [
            {"id": "gateway/acme/model-v2", "provider": "gateway", "model": "acme/model-v2"},
            {"id": "other/model", "provider": "other", "model": "model"},
        ],
        "defaults": {"widget": "gateway/acme/model-v2", "report": None},
    }
    transport = FakeTransport(
        FakeResponse([json.dumps(payload).encode()], headers={"Content-Type": "application/json"})
    )

    response = TestClient(
        app_with(transport, CloudRelayConfig(BASE_URL, TOKEN, "live"))
    ).get("/api/service/models")

    assert response.status_code == 200
    assert response.json() == {"engine": "live", **payload}
    assert len(transport.requests) == 1
    request = transport.requests[0]
    assert request.method == "GET"
    assert request.url == f"{BASE_URL}/v1/models"
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"


def test_model_catalog_relay_keeps_empty_live_and_offline_catalogs_distinct() -> None:
    payload = {"models": [], "defaults": {"widget": None, "report": None}}
    for engine in ("live", "offline"):
        transport = FakeTransport(
            FakeResponse([json.dumps(payload).encode()], headers={"Content-Type": "application/json"})
        )
        response = TestClient(
            app_with(transport, CloudRelayConfig(BASE_URL, TOKEN, engine))
        ).get("/api/service/models")
        assert response.json() == {"engine": engine, **payload}


def test_model_catalog_relay_maps_upstream_and_protocol_errors_safely() -> None:
    upstream = FakeTransport(
        FakeResponse(
            [json.dumps({"error": {"code": "unauthorized", "message": TOKEN, "retryable": False, "details": []}}).encode()],
            status_code=401,
            headers={"Content-Type": "application/json"},
        )
    )
    response = TestClient(app_with(upstream)).get("/api/service/models")
    # The API refusing the studio token the relay sent is a configuration problem: a gateway
    # error, never the page's token prompt.
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "upstream_gateway"
    assert TOKEN not in response.text

    for body in (b"not-json", b'{"models":"wrong","defaults":{}}'):
        response = TestClient(
            app_with(FakeTransport(FakeResponse([body], headers={"Content-Type": "application/json"})))
        ).get("/api/service/models")
        assert response.status_code == 502
        assert response.json()["error"]["code"] == "upstream_gateway"

    timeout_request = httpx.Request("GET", f"{BASE_URL}/v1/models")
    timeout = httpx.ReadTimeout("catalog token must stay hidden", request=timeout_request)
    response = TestClient(app_with(FakeTransport(*([timeout] * 6)))).get(
        "/api/service/models"
    )
    assert response.status_code == 504
    assert "catalog token" not in response.text

    response = TestClient(app_with(FakeTransport(), CloudRelayConfig(None, None))).get(
        "/api/service/models"
    )
    assert response.status_code == 503


def test_usage_relay_uses_the_sdk_for_both_products() -> None:
    for product in ("widget", "report"):
        usage = {
            "model": "test-model",
            "provider": "test-provider",
            "input_tokens": 42,
            "output_tokens": 8,
            "estimated_cost_usd": 0.001,
            "model_calls": 1,
        }
        transport = FakeTransport(
            FakeResponse(
                [
                    json.dumps(
                        {"run_id": "run_usage_001", "status": "completed", "usage": usage}
                    ).encode()
                ],
                headers={"Content-Type": "application/json"},
            )
        )
        response = TestClient(app_with(transport)).get(
            f"/api/service/{product}-generations/run_usage_001/usage"
        )
        assert response.status_code == 200
        assert response.json()["input_tokens"] == 42
        assert response.json()["reasoning_tokens"] is None
        request = transport.requests[0]
        assert request.method == "GET"
        assert request.url == f"{BASE_URL}/v1/{product}-generations/run_usage_001"
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"


def test_usage_relay_keeps_not_ready_distinct_from_invalid_upstream() -> None:
    for status, expected in (("running", 409), ([], 502)):
        transport = FakeTransport(
            FakeResponse(
                [json.dumps({"run_id": "run_usage_001", "status": status, "usage": {}}).encode()],
                headers={"Content-Type": "application/json"},
            )
        )
        response = TestClient(app_with(transport)).get(
            "/api/service/widget-generations/run_usage_001/usage"
        )
        assert response.status_code == expected


def test_widget_relay_uses_real_sdk_and_forwards_formal_sse() -> None:
    events = [
        widget_event(0, "started", "accepted"),
        widget_event(1, "surface", "validated", artifact=widget_artifact()),
        widget_event(2, "completed", "completed", artifact=widget_artifact()),
    ]
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse(events)
    )

    response = TestClient(app_with(transport)).post(
        "/api/service/widget-generations/stream", json=widget_request()
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.text == "".join(
        f"id: {event.sequence}\nevent: {event.event}\n"
        f"data: {event.model_dump_json(exclude_none=True)}\n\n"
        for event in events
    )
    create = transport.requests[0]
    assert create.url == f"{BASE_URL}/v1/widget-generations?partial_ui=true&engine=offline"
    assert create.headers["Authorization"] == f"Bearer {TOKEN}"
    assert create.headers["Idempotency-Key"] == WIDGET_REQUEST_ID
    assert json.loads(create.body) == widget_request()


def test_first_completed_event_saves_one_reused_action_context_before_forwarding() -> None:
    completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
    registry = WidgetActionRegistry()
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"),
        sse([completed]),
    )

    with TestClient(app_with(transport, action_registry=registry)) as client:
        response = client.post(
            "/api/service/widget-generations/stream", json=actionable_widget_request()
        )
        assert response.status_code == 200
        first = client.post(
            f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions", json=action_body()
        )
        retry = client.post(
            f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions", json=action_body()
        )

    assert first.status_code == retry.status_code == 200
    assert first.json() == retry.json()
    assert first.json()["status"] == "simulated"
    assert registry.handler_counts["ticket.escalate"] == 1


def test_first_completed_event_survives_rejected_action_context(
    caplog: pytest.LogCaptureFixture,
) -> None:
    completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
    registry = WidgetActionRegistry(context_bytes_limit=1)
    upstream = sse([completed])
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), upstream
    )

    with TestClient(app_with(transport, action_registry=registry)) as client:
        response = client.post(
            "/api/service/widget-generations/stream", json=actionable_widget_request()
        )
        action = client.post(
            f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions", json=action_body()
        )

    assert response.status_code == 200
    assert "event: completed" in response.text
    assert widget_artifact().artifact_id in response.text
    assert upstream.closed is True
    assert action.status_code == 404
    assert "expired" in action.json()["detail"]
    assert caplog.messages == [
        "Widget completed, but its demo action context was rejected (HostActionError); "
        "the result remains visible and its actions are unavailable."
    ]
    assert actionable_widget_request()["question"] not in caplog.text
    assert "ticket_001" not in caplog.text


def test_later_completed_event_survives_rejected_action_context(
    caplog: pytest.LogCaptureFixture,
) -> None:
    request = actionable_widget_request()
    request["render_target"]["catalog"] = {
        "id": "https://example.test/other",
        "version": "1",
    }
    events = [
        widget_event(0, "started", "accepted"),
        widget_event(1, "completed", "completed", artifact=widget_artifact()),
    ]
    registry = WidgetActionRegistry()
    upstream = sse(events)
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), upstream
    )

    with TestClient(app_with(transport, action_registry=registry)) as client:
        response = client.post("/api/service/widget-generations/stream", json=request)
        action = client.post(
            f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions", json=action_body()
        )

    assert response.status_code == 200
    assert "event: started" in response.text
    assert "event: completed" in response.text
    assert widget_artifact().artifact_id in response.text
    assert upstream.closed is True
    assert action.status_code == 404
    assert "expired" in action.json()["detail"]
    assert caplog.messages == [
        "Widget completed, but its demo action context was rejected (HostActionError); "
        "the result remains visible and its actions are unavailable."
    ]
    assert request["question"] not in caplog.text
    assert "ticket_001" not in caplog.text


def test_action_context_rejects_wrong_locator_payload_conflict_and_unknown_handler() -> None:
    completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
    registry = WidgetActionRegistry()
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse([completed])
    )

    with TestClient(app_with(transport, action_registry=registry)) as client:
        assert client.post(
            "/api/service/widget-generations/stream", json=actionable_widget_request()
        ).status_code == 200
        path = f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions"
        assert client.post(path, json=action_body()).status_code == 200
        assert client.post(path, json=action_body(ticket_id="ticket_002")).status_code == 409
        assert client.post(path, json={**action_body(), "artifact_id": "artifact_wrong"}).status_code == 404
        assert client.post(path, json={**action_body(invocation_id="invoke_bad"), "payload": {}}).status_code == 422
        assert client.post(
            path,
            json={**action_body(invocation_id="invoke_unknown"), "action_name": "unknown.action"},
        ).status_code == 422


def test_failed_result_and_new_registry_have_no_action_context() -> None:
    failed = widget_event(
        0,
        "failed",
        "failed",
        error={
            "code": "internal",
            "message": "Failed.",
            "retryable": False,
            "details": [],
        },
    )
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse([failed])
    )
    with TestClient(app_with(transport)) as client:
        assert client.post(
            "/api/service/widget-generations/stream", json=actionable_widget_request()
        ).status_code == 200
        response = client.post(
            f"/api/service/widget-generations/{WIDGET_RUN_ID}/actions", json=action_body()
        )
    assert response.status_code == 404
    assert "expired" in response.json()["detail"]


def test_action_registry_keeps_running_handler_alive_across_waiter_cancellation() -> None:
    entered = asyncio.Event()
    release = asyncio.Event()

    async def held_handler(_event: object) -> object:
        entered.set()
        await release.wait()
        return {"accepted": True}

    async def exercise() -> None:
        registry = WidgetActionRegistry(demo_handler=held_handler)
        request = GenerateRequest.model_validate(actionable_widget_request())
        completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
        await registry.remember(request, completed)
        body = {
            **action_body(),
        }
        invocation = WidgetActionRequest.model_validate(body)
        waiter = asyncio.create_task(registry.dispatch(WIDGET_RUN_ID, invocation))
        await entered.wait()
        waiter.cancel()
        with suppress(asyncio.CancelledError):
            await waiter
        retry = asyncio.create_task(registry.dispatch(WIDGET_RUN_ID, invocation))
        await asyncio.sleep(0)
        assert registry.handler_counts["ticket.escalate"] == 1
        release.set()
        assert await retry == {"accepted": True}
        await registry.close()

    asyncio.run(exercise())


def test_action_registry_keeps_dedupe_on_repeated_completed_and_bounds_new_ids() -> None:
    async def exercise() -> None:
        registry = WidgetActionRegistry(invocation_limit=1)
        request = GenerateRequest.model_validate(actionable_widget_request())
        completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
        assert await registry.remember(request, completed) is True
        first = WidgetActionRequest.model_validate(action_body())
        first_result = cast(dict[str, Any], await registry.dispatch(WIDGET_RUN_ID, first))
        assert first_result["accepted"] is True
        assert await registry.remember(request, completed) is False
        retry_result = cast(dict[str, Any], await registry.dispatch(WIDGET_RUN_ID, first))
        assert retry_result["accepted"] is True
        second = WidgetActionRequest.model_validate(
            action_body(invocation_id="invoke_playground_002")
        )
        with pytest.raises(OverflowError, match="invocation limit"):
            await registry.dispatch(WIDGET_RUN_ID, second)
        assert registry.handler_counts["ticket.escalate"] == 1
        await registry.close()

    asyncio.run(exercise())


def test_action_registry_expires_idle_context_but_never_evicts_running_work() -> None:
    clock = [10.0]
    entered = asyncio.Event()
    release = asyncio.Event()

    async def held_handler(_event: object) -> object:
        entered.set()
        await release.wait()
        return {"accepted": True}

    async def exercise() -> None:
        registry = WidgetActionRegistry(
            now=lambda: clock[0], context_limit=1, ttl_seconds=5, demo_handler=held_handler
        )
        first_request = GenerateRequest.model_validate(actionable_widget_request())
        first_completed = widget_event(
            0, "completed", "completed", artifact=widget_artifact()
        )
        assert await registry.remember(first_request, first_completed) is True
        first_body = WidgetActionRequest.model_validate(action_body())
        running = asyncio.create_task(registry.dispatch(WIDGET_RUN_ID, first_body))
        await entered.wait()
        clock[0] = 20.0
        second_request, second_completed = alternate_completed()
        assert await registry.remember(second_request, second_completed) is False
        retry = asyncio.create_task(registry.dispatch(WIDGET_RUN_ID, first_body))
        await asyncio.sleep(0)
        assert registry.handler_counts["ticket.escalate"] == 1
        release.set()
        assert await running == {"accepted": True}
        assert await retry == {"accepted": True}
        assert await registry.remember(second_request, second_completed) is True
        with pytest.raises(LookupError, match="expired"):
            await registry.dispatch(WIDGET_RUN_ID, first_body)
        await registry.close()

    asyncio.run(exercise())


def test_action_registry_rejects_oversized_retained_result() -> None:
    async def exercise() -> None:
        registry = WidgetActionRegistry(context_bytes_limit=1)
        request = GenerateRequest.model_validate(actionable_widget_request())
        completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
        with pytest.raises(HostActionError, match="too large"):
            await registry.remember(request, completed)
        await registry.close()

    asyncio.run(exercise())


def test_action_registry_rejects_a_completed_artifact_from_another_catalog() -> None:
    async def exercise() -> None:
        registry = WidgetActionRegistry()
        request = GenerateRequest.model_validate(actionable_widget_request())
        artifact_data = widget_artifact().model_dump(mode="json")
        artifact_data["catalog"] = {"id": "https://example.test/other", "version": "1"}
        artifact_data["messages"][0]["createSurface"]["catalogId"] = (
            "https://example.test/other"
        )
        artifact = SurfaceArtifact.model_validate(artifact_data)
        completed = widget_event(0, "completed", "completed", artifact=artifact)
        with pytest.raises(HostActionError, match="catalog does not match"):
            await registry.remember(request, completed)
        await registry.close()

    asyncio.run(exercise())


def test_action_registry_bounds_payload_bytes_and_waits_for_owned_tasks_on_close() -> None:
    entered = asyncio.Event()
    cancelled = asyncio.Event()

    async def held_handler(_event: object) -> object:
        entered.set()
        try:
            return await asyncio.Event().wait()
        finally:
            cancelled.set()

    async def exercise() -> None:
        registry = WidgetActionRegistry(demo_handler=held_handler)
        request = GenerateRequest.model_validate(actionable_widget_request())
        completed = widget_event(0, "completed", "completed", artifact=widget_artifact())
        await registry.remember(request, completed)
        oversized = WidgetActionRequest.model_validate(
            {**action_body(), "payload": {"ticket_id": "x" * (64 * 1024)}}
        )
        with pytest.raises(HostActionError, match="64 KiB"):
            await registry.dispatch(WIDGET_RUN_ID, oversized)

        invocation = WidgetActionRequest.model_validate(action_body())
        waiter = asyncio.create_task(registry.dispatch(WIDGET_RUN_ID, invocation))
        await entered.wait()
        await registry.close()
        assert cancelled.is_set()
        with suppress(asyncio.CancelledError):
            await waiter

    asyncio.run(exercise())


def test_short_token_redaction_does_not_change_formal_widget_content() -> None:
    events = [
        widget_event(0, "started", "accepted"),
        widget_event(1, "completed", "completed", artifact=widget_artifact()),
    ]
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse(events)
    )
    config = CloudRelayConfig(BASE_URL, "1", "offline")

    response = TestClient(app_with(transport, config)).post(
        "/api/service/widget-generations/stream", json=widget_request()
    )

    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    relayed = [GenerationEvent.model_validate(payload) for payload in payloads]
    assert relayed == events
    assert relayed[-1].artifact == widget_artifact()
    assert "[REDACTED]" not in response.text
    assert transport.requests[0].headers["Authorization"] == "Bearer 1"


def test_short_token_error_redaction_keeps_formal_event_valid() -> None:
    failed = widget_event(
        0,
        "failed",
        "failed",
        detail="1" * 60,
        error={
            "code": "internal",
            "message": "1" * 60,
            "retryable": False,
            "details": [
                {
                    "code": "provider_output",
                    "path": "/message/1",
                    "message": "1" * 60,
                }
            ],
        },
    )
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse([failed])
    )

    response = TestClient(app_with(transport, CloudRelayConfig(BASE_URL, "1", "offline"))).post(
        "/api/service/widget-generations/stream", json=widget_request()
    )

    data = next(
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    )
    relayed = GenerationEvent.model_validate(data)
    assert len(relayed.detail or "") == 500
    assert relayed.error is not None and len(relayed.error.message) == 500
    assert len(relayed.error.details[0].message) == 500
    assert relayed.error.code == "internal"
    assert relayed.error.details[0].path == "/message/1"


def test_report_relay_uses_real_sdk_and_forwards_formal_sse() -> None:
    document = {
        "format_version": "0",
        "report_id": "report.appointments",
        "title": "Appointments",
        "question": "How many appointments are scheduled?",
        "issues": [],
        "sections": [],
        "body": {"messages": []},
    }
    events = [
        report_event(0, "started", "accepted"),
        report_event(1, "completed", "completed", report=document, answer="One appointment."),
    ]
    transport = FakeTransport(
        operation(REPORT_REQUEST_ID, REPORT_RUN_ID, "report-generations"), sse(events)
    )

    response = TestClient(app_with(transport)).post(
        "/api/service/report-generations/stream", json=report_request()
    )

    assert response.status_code == 200
    assert response.text == "".join(
        f"id: {event['sequence']}\nevent: {event['event']}\n"
        f"data: {json.dumps(event, separators=(',', ':'))}\n\n"
        for event in events
    )
    create = transport.requests[0]
    assert create.url == f"{BASE_URL}/v1/report-generations?partial_ui=true&engine=offline"
    assert create.headers["Authorization"] == f"Bearer {TOKEN}"
    assert create.headers["Idempotency-Key"] == REPORT_REQUEST_ID
    assert json.loads(create.body) == report_request()


def test_report_relay_passes_a_question_alone_and_asks_cloud_to_supply_its_material() -> None:
    """The Playground opts in: Cloud answers a question that came alone from the model's own
    knowledge (live engine). The relay does not refuse it itself."""
    question = {
        "contract_version": CONTRACT_VERSION,
        "request_id": REPORT_REQUEST_ID,
        "question": "Search today's US headlines and build a briefing",
        "locale": "en-US",
    }
    transport = FakeTransport(
        operation(REPORT_REQUEST_ID, REPORT_RUN_ID, "report-generations"),
        sse([report_event(0, "started", "accepted"), report_event(1, "cancelled", "cancelled")]),
    )

    response = TestClient(app_with(transport)).post("/api/service/report-generations/stream", json=question)

    assert response.status_code == 200, response.text
    create = transport.requests[0]
    assert json.loads(create.body) == {**question, "sources": []}
    assert create.headers[MATERIAL_FALLBACK_HEADER] == "model"


def test_widget_relay_passes_a_question_alone_and_asks_cloud_to_supply_its_material() -> None:
    """The same for a Widget (decided 2026-10-24): the relay does not refuse a question that
    came alone, and asks Cloud to answer it from the model's own knowledge first."""
    question = widget_request()
    question.pop("data")
    refusal = FakeResponse(
        [json.dumps({"error": {"code": "validation", "message": "x", "retryable": False, "details": []}}).encode()],
        status_code=422,
        headers={"Content-Type": "application/json"},
    )
    transport = FakeTransport(refusal)

    TestClient(app_with(transport)).post("/api/service/widget-generations/stream", json=question)

    [create] = transport.requests
    assert json.loads(create.body) == question, "sent to Cloud as it came, with no material added"
    assert create.headers[MATERIAL_FALLBACK_HEADER] == "model"


def test_generation_relays_forward_explicit_slash_model_without_fallback() -> None:
    model_id = "gateway/acme/model-v2"
    refusal = FakeResponse(
        [json.dumps({"error": {"code": "validation", "message": "Unknown model.", "retryable": False, "details": [{"code": "unknown_model", "path": "/model", "message": "Unknown model."}]}}).encode()],
        status_code=422,
        headers={"Content-Type": "application/json"},
    )
    for path, body in (
        ("/api/service/widget-generations/stream", {**widget_request(), "model": model_id}),
        ("/api/service/report-generations/stream", {**report_request(), "model": model_id}),
    ):
        transport = FakeTransport(refusal)
        response = TestClient(
            app_with(transport, CloudRelayConfig(BASE_URL, TOKEN, "live"))
        ).post(path, json=body)
        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["code"] == "unknown_model"
        assert len(transport.requests) == 1
        assert json.loads(transport.requests[0].body)["model"] == model_id


def test_cloud_http_refusal_is_returned_before_stream_headers() -> None:
    error = {
        "error": {
            "code": "validation",
            "message": f"The request using {TOKEN} does not match the contract.",
            "retryable": False,
            "details": [
                {
                    "code": "missing_material",
                    "path": "",
                    "message": f"Do not copy {TOKEN}; provide answer or data.",
                }
            ],
        }
    }
    transport = FakeTransport(
        FakeResponse(
            [json.dumps(error).encode()],
            status_code=422,
            headers={"Content-Type": "application/json"},
        )
    )

    response = TestClient(app_with(transport)).post(
        "/api/service/report-generations/stream", json=report_request()
    )

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "validation",
            "message": "The request using [REDACTED] does not match the contract.",
            "retryable": False,
            "details": [
                {
                    "code": "missing_material",
                    "path": "",
                    "message": "Do not copy [REDACTED]; provide answer or data.",
                }
            ],
        }
    }
    assert TOKEN not in response.text


def test_terminal_failed_event_is_forwarded_without_a_counterfeit_event() -> None:
    failed = widget_event(
        1,
        "failed",
        "failed",
        error={
            "code": "internal",
            "message": f"The engine accidentally returned {TOKEN}.",
            "retryable": False,
            "details": [
                {
                    "code": "provider_output",
                    "path": "/message",
                    "message": f"Remove {TOKEN} from the provider output.",
                }
            ],
        },
    )
    events = [widget_event(0, "started", "accepted"), failed]
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"), sse(events)
    )

    response = TestClient(app_with(transport)).post(
        "/api/service/widget-generations/stream", json=widget_request()
    )

    assert response.status_code == 200
    assert response.text.count("event: failed") == 1
    assert TOKEN not in response.text
    assert response.text.count("[REDACTED]") == 2
    assert '"code":"internal"' in response.text
    assert '"path":"/message"' in response.text
    assert not transport.requests[-1].url.endswith("/cancel")


def test_transport_failures_are_redacted_and_use_gateway_statuses() -> None:
    request = httpx.Request("POST", f"{BASE_URL}/v1/widget-generations")
    cases: list[tuple[BaseException, int]] = [
        (httpx.ConnectError("secret-token-in-error", request=request), 502),
        (httpx.ReadTimeout("secret-token-in-error", request=request), 504),
    ]
    for failure, expected_status in cases:
        # The SDK retries an unanswered create with the same idempotency key.
        response = TestClient(app_with(FakeTransport(*([failure] * 6)))).post(
            "/api/service/widget-generations/stream", json=widget_request()
        )
        assert response.status_code == expected_status
        assert "secret-token-in-error" not in response.text
        assert TOKEN not in response.text


def test_missing_config_breaks_only_the_new_generation_route() -> None:
    app = app_with(FakeTransport(), CloudRelayConfig(None, None))

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    client = TestClient(app)
    assert client.get("/health").json() == {"status": "ok"}
    response = client.post("/api/service/widget-generations/stream", json=widget_request())
    assert response.status_code == 503
    assert "LITTLEPRESS_PLAYGROUND_API_BASE_URL" in response.json()["error"]["message"]
    assert "LITTLEPRESS_TOKEN" in response.json()["error"]["message"]


def test_the_relay_sends_the_studio_token_unless_one_is_configured() -> None:
    config = CloudRelayConfig.from_environment(
        {"LITTLEPRESS_PLAYGROUND_API_BASE_URL": "http://api:8080", "LITTLEPRESS_TOKEN": " env-token-0001 "}
    )
    assert config.validated()[1] == "env-token-0001"
    assert config.with_token(lambda: "studio-token").validated()[1] == "env-token-0001"
    unset = CloudRelayConfig.from_environment({"LITTLEPRESS_PLAYGROUND_API_BASE_URL": "http://api:8080"})
    with pytest.raises(CloudRelayConfigurationError, match="LITTLEPRESS_TOKEN"):
        unset.validated()
    assert unset.with_token(lambda: "studio-token").validated()[1] == "studio-token"

    transport = FakeTransport(FakeResponse([b'{"models":[],"defaults":{}}'], headers={"Content-Type": "application/json"}))
    app = FastAPI()
    app.include_router(
        create_cloud_generation_router(
            CloudRelayConfig(BASE_URL, None, "offline"), transport=transport, token=lambda: "studio-token"
        )
    )
    TestClient(app).get("/api/service/models")
    assert transport.requests[0].headers["Authorization"] == "Bearer studio-token"


def test_browser_abort_closes_real_sdk_stream_and_cancels_remote_run() -> None:
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"),
        sse([widget_event(0, "started", "accepted")]),
        cancel_response(),
    )
    generator = CloudGenerator(
        base_url=BASE_URL,
        api_token=TOKEN,
        transport=transport,
        partial_ui=True,
        engine="offline",
        max_reconnects=0,
    )

    async def start_and_abort() -> str:
        response = await relay_response(
            generator.generate(GenerateRequest.model_validate(widget_request()))
        )
        body = cast(AsyncGenerator[str, None], response.body_iterator)  # type: ignore[attr-defined]
        first = await anext(body)
        await body.aclose()
        return first

    first = asyncio.run(start_and_abort())

    assert "event: started" in first
    cancel = transport.requests[-1]
    assert cancel.method == "POST"
    assert cancel.url == f"{BASE_URL}/v1/widget-generations/{WIDGET_RUN_ID}/cancel"


def test_terminal_first_event_wins_when_disconnect_arrives_in_the_same_turn() -> None:
    async def exercise() -> tuple[int, str]:
        async def completed() -> AsyncIterator[GenerationEvent]:
            yield widget_event(0, "completed", "completed", artifact=widget_artifact())

        async def disconnected() -> bool:
            return True

        response = await _relay_response(completed(), is_disconnected=disconnected)
        if not isinstance(response, StreamingResponse):
            return response.status_code, ""
        body = cast(AsyncGenerator[str, None], response.body_iterator)
        return response.status_code, await anext(body)

    status, first = asyncio.run(exercise())

    assert status == 200
    assert "event: completed" in first


def test_real_http_disconnect_after_first_event_closes_and_cancels_sdk_stream() -> None:
    async def exercise() -> tuple[bool, list[HttpRequest]]:
        held_open = StartedThenHeldOpenResponse()
        transport = FakeTransport(
            operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"),
            held_open,
            cancel_response(),
        )
        async with running_server(app_with(transport)) as port:
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            body = json.dumps(widget_request(), separators=(",", ":")).encode()
            request = (
                "POST /api/service/widget-generations/stream HTTP/1.1\r\n"
                f"Host: 127.0.0.1:{port}\r\n"
                "Content-Type: application/json\r\n"
                f"Content-Length: {len(body)}\r\n"
                "Connection: close\r\n\r\n"
            ).encode() + body
            writer.write(request)
            await writer.drain()
            received = bytearray()
            while b'"event":"started"' not in received:
                chunk = await asyncio.wait_for(reader.read(4096), timeout=3)
                assert chunk
                received.extend(chunk)
            writer.transport.abort()
            deadline = asyncio.get_running_loop().time() + 2
            while len(transport.requests) < 3 and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.01)
            return held_open.closed, transport.requests

    closed, requests = asyncio.run(exercise())

    assert closed
    assert requests[-1].method == "POST"
    assert requests[-1].url == f"{BASE_URL}/v1/widget-generations/{WIDGET_RUN_ID}/cancel"


def test_browser_disconnect_before_first_event_cancels_remote_run() -> None:
    held_open = HeldOpenResponse()
    transport = FakeTransport(
        operation(WIDGET_REQUEST_ID, WIDGET_RUN_ID, "widget-generations"),
        held_open,
        cancel_response(),
    )
    app = app_with(transport)

    async def disconnect_during_prefetch() -> list[dict[str, Any]]:
        request_body = json.dumps(widget_request()).encode()
        incoming: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        await incoming.put({"type": "http.request", "body": request_body, "more_body": False})
        sent: list[dict[str, Any]] = []
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/service/widget-generations/stream",
            "raw_path": b"/api/service/widget-generations/stream",
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(request_body)).encode()),
            ],
            "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80),
        }

        async def receive() -> dict[str, Any]:
            return await incoming.get()

        async def send(message: dict[str, Any]) -> None:
            sent.append(message)

        app_task = asyncio.create_task(app(scope, receive, send))  # type: ignore[arg-type]
        await asyncio.wait_for(held_open.entered.wait(), timeout=1)
        await incoming.put({"type": "http.disconnect"})
        await asyncio.wait_for(app_task, timeout=1)
        return sent

    sent = asyncio.run(disconnect_during_prefetch())

    assert transport.requests[-1].method == "POST"
    assert transport.requests[-1].url == (
        f"{BASE_URL}/v1/widget-generations/{WIDGET_RUN_ID}/cancel"
    )
    assert any(message.get("status") == 499 for message in sent)


def test_cloud_generation_module_import_does_not_load_generation_core() -> None:
    program = """
import importlib.abc
import sys

class BlockCore(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'littlepress_generation' or fullname.startswith('littlepress_generation.'):
            raise RuntimeError(f'forbidden import: {fullname}')
        return None

sys.meta_path.insert(0, BlockCore())
import littlepress_playground.cloud_generation
assert not any(name == 'littlepress_generation' or name.startswith('littlepress_generation.') for name in sys.modules)
"""
    completed = subprocess.run(
        [sys.executable, "-c", program],
        check=False,
        capture_output=True,
        text=True,
    )
    assert completed.returncode == 0, completed.stderr
