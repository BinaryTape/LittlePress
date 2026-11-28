"""Unexpected HTTP failures log types and frames, never exception messages."""

from __future__ import annotations

import asyncio
import gc
import json
import logging
import threading
import time
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from starlette.types import Message

from littlepress_foundation.contracts import GenerateRequest
from littlepress_api.api.errors import INTERNAL_ERROR_MESSAGE, UnexpectedErrorBoundary
from littlepress_api.runs import routes as runs
from littlepress_api.core.config import Settings
from littlepress_api.runs.store import GenerationStore, Principal
from littlepress_api.runs.service import GenerationService
from littlepress_api.main import create_app
from littlepress_api.server import build_server

from test_partner_api_doc_example import _documented_request
from test_report_generations import _body as _report_request

TOKEN = "lp_test_unexpected_error_logs_1"
CANARY = "ZZQX-canary-4471"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}


@dataclass(frozen=True)
class RunningApp:
    base_url: str
    app: Any


@pytest.fixture
def running_app(caplog: pytest.LogCaptureFixture) -> Iterator[RunningApp]:
    _documented_request()["render_target"]["catalog"]["id"]
    settings = Settings(
        token=TOKEN,
    )
    app = create_app(settings)
    server = build_server(app, host="127.0.0.1", port=0, log_config=None, ws="none")
    caplog.set_level(logging.DEBUG)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 10
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    port = server.servers[0].sockets[0].getsockname()[1]
    yield RunningApp(f"http://127.0.0.1:{port}", app)
    server.should_exit = True
    thread.join(timeout=10)
    assert not thread.is_alive()


def _generate(base_url: str, key: str) -> str:
    created = httpx.post(
        f"{base_url}/v1/widget-generations?engine=offline",
        json=_documented_request(),
        headers={**HEADERS, "Idempotency-Key": key},
        timeout=30,
    )
    assert created.status_code == 200, created.text
    return str(created.json()["run_id"])


def _assert_standard_500(response: httpx.Response) -> None:
    assert response.status_code == 500, response.text
    assert response.json() == {
        "error": {
            "code": "internal",
            "message": INTERNAL_ERROR_MESSAGE,
            "retryable": True,
            "retry_after_ms": 1000,
            "details": [],
        }
    }
    assert response.headers["Retry-After"] == "1"


def _settle_logs(caplog: pytest.LogCaptureFixture, expected: str = "Unhandled error") -> None:
    deadline = time.monotonic() + 5
    while expected not in caplog.text and time.monotonic() < deadline:
        time.sleep(0.01)
    assert expected in caplog.text


def test_create_and_get_failures_keep_request_text_out_of_logs(
    running_app: RunningApp,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_id = _generate(running_app.base_url, "logs-base")

    async def broken_get(self: GenerationStore, *args: Any, **kwargs: Any) -> None:
        raise KeyError(f"stored value {CANARY}")

    monkeypatch.setattr(GenerationStore, "get", broken_get)
    _assert_standard_500(
        httpx.get(
            f"{running_app.base_url}/v1/widget-generations/{run_id}",
            headers=HEADERS,
        )
    )

    async def broken_create(self: GenerationStore, *args: Any, **kwargs: Any) -> None:
        raise KeyError(json.dumps(kwargs["request"].data))

    monkeypatch.setattr(GenerationStore, "create_or_get", broken_create)
    request = _documented_request()
    request["data"]["owner"] = CANARY
    _assert_standard_500(
        httpx.post(
            f"{running_app.base_url}/v1/widget-generations?engine=offline",
            json=request,
            headers={**HEADERS, "Idempotency-Key": "logs-create"},
            timeout=30,
        )
    )
    _settle_logs(caplog)
    assert CANARY not in caplog.text
    assert (
        f"Unhandled error on GET /v1/widget-generations/{{run_id}} (run_id={run_id}"
        in caplog.text
    )
    assert "Unhandled error on POST /v1/widget-generations (run_id=-" in caplog.text
    assert "builtins.KeyError" in caplog.text


def test_refresh_failure_keeps_request_text_out_of_logs(
    running_app: RunningApp,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_id = _generate(running_app.base_url, "logs-refresh")

    async def broken_commit(
        self: GenerationStore, run_id: str, *, expected: int, update: Any
    ) -> None:
        raise KeyError(f"value {update.messages[0]['updateDataModel']['value']}")

    monkeypatch.setattr(GenerationStore, "_commit_data_update", broken_commit)
    data = dict(_documented_request()["data"])
    data["title"] = CANARY
    _assert_standard_500(
        httpx.post(
            f"{running_app.base_url}/v1/widget-generations/{run_id}/data-updates",
            json={"data": data},
            headers=HEADERS,
            timeout=30,
        )
    )
    _settle_logs(caplog)
    assert CANARY not in caplog.text
    assert (
        f"Unhandled error on POST /v1/widget-generations/{{run_id}}/data-updates "
        f"(run_id={run_id}"
    ) in caplog.text


def test_sse_failure_is_an_incomplete_response_and_logs_no_message(
    running_app: RunningApp,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_id = _generate(running_app.base_url, "logs-stream")

    async def broken_stream(*args: Any, **kwargs: Any) -> AsyncIterator[str]:
        yield ": first\n\n"
        raise KeyError(f"event {CANARY}")

    monkeypatch.setattr(runs, "_event_stream", broken_stream)
    with pytest.raises(httpx.RemoteProtocolError, match="incomplete chunked read"):
        httpx.get(
            f"{running_app.base_url}/v1/widget-generations/{run_id}/events",
            headers=HEADERS,
            timeout=30,
        )
    _settle_logs(caplog)
    assert CANARY not in caplog.text
    assert (
        f"Unhandled error on GET /v1/widget-generations/{{run_id}}/events (run_id={run_id}"
        in caplog.text
    )


@pytest.mark.parametrize("operation", ["generation", "shutdown"])
def test_detached_failures_are_observed_before_default_asyncio_logging(
    operation: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken_usage(self: GenerationStore, usage: Any) -> None:
        raise KeyError(f"usage {CANARY}")

    async def broken_finalize(self: GenerationStore, *args: Any, **kwargs: Any) -> None:
        raise RuntimeError(f"jsonb {CANARY}")

    if operation == "generation":
        monkeypatch.setattr(GenerationStore, "record_usage", broken_usage)
        monkeypatch.setattr(GenerationStore, "finalize_unfinished", broken_finalize)
    app = create_app(Settings())
    run_id = "-"

    async def drive() -> None:
        nonlocal run_id
        # Leave the loop's real default exception handler in place. An unobserved task
        # logs its exception and cause when its last reference is released.
        assert asyncio.get_running_loop().get_exception_handler() is None
        async with app.router.lifespan_context(app):
            service: GenerationService = app.state.generations
            if operation == "generation":
                record, _ = await service.submit(
                    GenerateRequest.model_validate(_documented_request()),
                    Principal("tenant.logs", "project.logs", "test", frozenset()),
                    "detached-logs", engine="offline",
                )
                run_id = record.run_id
                assert await service.start(run_id)
                deadline = time.monotonic() + 5
                while service.in_flight and time.monotonic() < deadline:
                    await asyncio.sleep(0.01)
                assert service.in_flight == 0
            else:
                calls = 0

                async def broken_shutdown(*, grace_seconds: float) -> None:
                    nonlocal calls
                    calls += 1
                    if calls == 1:
                        try:
                            raise KeyError(f"drain {CANARY}")
                        except KeyError as cause:
                            raise RuntimeError(f"storage {CANARY}") from cause

                monkeypatch.setattr(service, "shutdown", broken_shutdown)
                app.state.begin_draining()
                deadline = time.monotonic() + 5
                while not calls and time.monotonic() < deadline:
                    await asyncio.sleep(0.01)
                assert calls == 1
            await asyncio.sleep(0)
            gc.collect()
            await asyncio.sleep(0)

    with caplog.at_level(logging.DEBUG):
        asyncio.run(drive())
        gc.collect()
    assert "Task exception was never retrieved" not in caplog.text
    assert CANARY not in caplog.text
    assert f"Detached task failed (operation={operation}, run_id={run_id})" in caplog.text
    assert "builtins.RuntimeError" in caplog.text
    assert "raised from builtins.KeyError" in caplog.text
    assert all(record.exc_info is None for record in caplog.records)


@pytest.mark.parametrize("cancelled", [False, True])
def test_observing_task_failure_preserves_await_and_cancellation(
    cancelled: bool, caplog: pytest.LogCaptureFixture,
) -> None:
    async def drive() -> None:
        async def fail() -> None:
            if cancelled:
                raise asyncio.CancelledError
            raise KeyError(CANARY)

        service = GenerationService(GenerationStore(), None)
        task = asyncio.create_task(fail())
        task.add_done_callback(lambda done: service._task_finished(done, operation="shutdown"))
        with pytest.raises(asyncio.CancelledError if cancelled else KeyError):
            await task
        assert task.cancelled() is cancelled

    asyncio.run(drive())
    assert CANARY not in caplog.text
    assert ("Detached task failed" in caplog.text) is not cancelled


@pytest.mark.parametrize("delivery", ["widget-events", "report-sync"])
def test_create_failures_log_the_run_id_issued_before_the_error(
    delivery: str,
    running_app: RunningApp,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    issued: list[str] = []
    if delivery == "widget-events":
        async def broken_stream(request: Any, record: Any, after: int) -> AsyncIterator[str]:
            issued.append(record.run_id)
            yield ": first\n\n"
            raise KeyError(CANARY)

        monkeypatch.setattr(runs, "_event_stream", broken_stream)
        with pytest.raises(httpx.RemoteProtocolError, match="incomplete chunked read"):
            httpx.post(
                f"{running_app.base_url}/v1/widget-generations?engine=offline",
                json=_documented_request(),
                headers={**HEADERS, "Idempotency-Key": delivery, "Accept": "text/event-stream"},
                timeout=30,
            )
    else:
        async def broken_wait(record: Any, timeout: float) -> bool:
            issued.append(record.run_id)
            raise KeyError(CANARY)

        monkeypatch.setattr(runs, "_wait_for_terminal", broken_wait)
        _assert_standard_500(httpx.post(
            f"{running_app.base_url}/v1/report-generations?engine=offline",
            json=_report_request(),
            headers={**HEADERS, "Idempotency-Key": delivery},
            timeout=30,
        ))
    _settle_logs(caplog)
    assert len(issued) == 1
    assert f"(run_id={issued[0]}," in caplog.text
    assert CANARY not in caplog.text


def test_caller_run_id_is_excluded_from_the_boundary_log(
    running_app: RunningApp,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def broken_get(self: GenerationStore, *args: Any, **kwargs: Any) -> None:
        raise KeyError(CANARY)

    monkeypatch.setattr(GenerationStore, "get", broken_get)
    _assert_standard_500(httpx.get(
        f"{running_app.base_url}/v1/widget-generations/run.{CANARY}", headers=HEADERS,
    ))
    _settle_logs(caplog)
    # Access logs and HTTP client's own request logs are outside the safe error boundary.
    boundary_logs = "\n".join(
        record.getMessage() for record in caplog.records
        if record.name == "littlepress_api.api.errors"
    )
    assert "(run_id=-," in boundary_logs
    assert CANARY not in boundary_logs


def test_cancellation_passes_through_without_an_error_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def cancelled(scope: Any, receive: Any, send: Any) -> None:
        raise asyncio.CancelledError

    boundary = UnexpectedErrorBoundary(cancelled)
    scope = {"type": "http", "method": "GET", "path_params": {}}

    async def receive() -> dict[str, Any]:
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        raise AssertionError(message)

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(boundary(scope, receive, send))
    assert "Unhandled error" not in caplog.text
