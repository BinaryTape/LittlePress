"""Shutdown has to work against a real server, not only against TestClient.

Uvicorn drains open connections before it runs the lifespan shutdown. A generation that is
still running holds its SSE stream open, and the stream will not close until the run ends,
so a service that only cancels at lifespan shutdown deadlocks against its own connection
draining. TestClient never shows this because it does not reproduce that ordering.
"""

from __future__ import annotations

import asyncio
import json
import signal
import socket
import threading
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from littlepress_foundation.contracts import GenerateRequest, GenerationEvent
from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION
from littlepress_generation import (
    CancellationSignal,
    CommercialSurfaceGenerator,
    GenerationUsage,
)
from littlepress_generation import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult

from littlepress_api.core.config import Settings
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_api.main import create_app
from littlepress_api.server import build_server


TOKEN = "shutdown-project-token-01"
CATALOG_ID = "https://littlepress.test/catalogs/base"


def _request(
    request_id: str = "request.shutdown.1",
    *,
    catalog_id: str = CATALOG_ID,
    catalog_version: str = "0.1",
) -> dict[str, object]:
    return {
        "contract_version": "1.0",
        "request_id": request_id,
        "question": "Show result",
        "data": {"title": "Ready"},
        "actions": {"allowed": [], "required": []},
        "locale": "en",
        "footprint": "medium",
        "state": "success",
        "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        "render_target": {
            "protocol": "a2ui",
            "protocol_version": "1.0",
            "catalog": {"id": catalog_id, "version": catalog_version},
            "capabilities": [],
        },
    }


class _NeverEndingGenerator:
    """Keeps a run alive until it is asked to stop, like a slow provider call."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        for _ in range(600):
            if cancellation is not None and cancellation.cancelled:
                yield GenerationEvent(
                    contract_version="1.0",
                    event="cancelled",
                    request_id=request.request_id,
                    run_id=run_id,
                    sequence=1,
                    stage="cancelled",
                )
                return
            await asyncio.sleep(0.05)


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = int(probe.getsockname()[1])
    return port


@pytest.fixture
def running_server() -> Iterator[tuple[str, FastAPI, Any]]:
    settings = Settings(
        token=TOKEN,
        shutdown_grace_seconds=2.0,
    )
    app = create_app(settings, generator=_NeverEndingGenerator())
    port = _free_port()
    server = build_server(app, host="127.0.0.1", port=port, log_level="warning")
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not getattr(server, "started", False):
        if time.monotonic() > deadline:
            raise AssertionError("the server did not start")
        time.sleep(0.02)
    try:
        yield f"http://127.0.0.1:{port}", app, server
    finally:
        server.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "the server thread did not exit"


def test_shutdown_completes_while_an_sse_consumer_is_still_attached(
    running_server: tuple[str, FastAPI, Any],
) -> None:
    base_url, app, server = running_server
    headers = {"Authorization": f"Bearer {TOKEN}"}

    created = httpx.post(
        f"{base_url}/v1/widget-generations",
        json=_request(),
        headers={**headers, "Idempotency-Key": "shutdown-sse", "Prefer": "respond-async"},
        timeout=10,
    )
    assert created.status_code == 202
    run_id = created.json()["run_id"]

    frames: list[str] = []
    stream_closed = threading.Event()

    def consume() -> None:
        try:
            with httpx.stream(
                "GET",
                f"{base_url}/v1/widget-generations/{run_id}/events",
                headers={**headers, "Accept": "text/event-stream"},
                timeout=30,
            ) as response:
                for line in response.iter_lines():
                    if line.startswith("event: "):
                        frames.append(line.removeprefix("event: "))
        except httpx.HTTPError:
            pass
        finally:
            stream_closed.set()

    consumer = threading.Thread(target=consume, daemon=True)
    consumer.start()

    deadline = time.monotonic() + 5
    while "started" not in frames:
        if time.monotonic() > deadline:
            raise AssertionError("the consumer never saw the run start")
        time.sleep(0.02)
    assert app.state.generations.in_flight == 1

    # Ask the process to stop exactly as a deploy would, with the stream still attached.
    server.handle_exit(signal.SIGTERM, None)

    assert stream_closed.wait(timeout=10), "the SSE stream never closed, so draining blocked"
    consumer.join(timeout=5)

    record = app.state.generations.store.find(run_id)
    assert record is not None
    assert record.status in {"cancelled", "completed", "failed"}, record.status
    assert record.events[-1].event in {"cancelled", "completed", "failed"}
    assert frames[-1] in {"cancelled", "completed", "failed"}, frames


def test_sse_keep_alive_continues_while_storage_is_slow(monkeypatch: pytest.MonkeyPatch) -> None:
    """A slow synchronous repository must not pause an already-open SSE connection."""
    import littlepress_api.runs.routes as routes

    class _SelectiveSlowRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.slow_started = threading.Event()
            self.slow_once = True

        def save_run(self, snapshot: Any) -> None:
            if snapshot.idempotency_key == "slow-storage" and self.slow_once:
                self.slow_once = False
                self.slow_started.set()
                time.sleep(0.6)
            super().save_run(snapshot)

    monkeypatch.setattr(routes, "KEEP_ALIVE_SECONDS", 0.05)
    repository = _SelectiveSlowRepository()
    settings = Settings(
        token=TOKEN,
        shutdown_grace_seconds=2.0,
    )
    app = create_app(settings, generator=_NeverEndingGenerator(), repository=repository)
    port = _free_port()
    server = build_server(app, host="127.0.0.1", port=port, log_level="warning")
    server_thread = threading.Thread(target=server.run, daemon=True)
    server_thread.start()
    deadline = time.monotonic() + 10
    while not getattr(server, "started", False):
        if time.monotonic() > deadline:
            raise AssertionError("the server did not start")
        time.sleep(0.02)

    base_url = f"http://127.0.0.1:{port}"
    auth = {"Authorization": f"Bearer {TOKEN}"}
    first = httpx.post(
        f"{base_url}/v1/widget-generations",
        json=_request("request.heartbeat"),
        headers={**auth, "Idempotency-Key": "heartbeat", "Prefer": "respond-async"},
        timeout=5,
    )
    first_run = first.json()["run_id"]
    keep_alive = threading.Event()

    def consume() -> None:
        with httpx.stream(
            "GET",
            f"{base_url}/v1/widget-generations/{first_run}/events",
            headers={**auth, "Accept": "text/event-stream"},
            timeout=10,
        ) as response:
            for line in response.iter_lines():
                if line.startswith(": keep-alive") and repository.slow_started.is_set():
                    keep_alive.set()
                if line.startswith("event: cancelled"):
                    return

    consumer = threading.Thread(target=consume, daemon=True)
    consumer.start()
    slow_result: list[httpx.Response] = []

    def create_slow() -> None:
        slow_result.append(
            httpx.post(
                f"{base_url}/v1/widget-generations",
                json=_request("request.slow-storage"),
                headers={
                    **auth,
                    "Idempotency-Key": "slow-storage",
                    "Prefer": "respond-async",
                },
                timeout=5,
            )
        )

    creator = threading.Thread(target=create_slow, daemon=True)
    creator.start()
    try:
        assert repository.slow_started.wait(timeout=2)
        assert keep_alive.wait(timeout=0.35), "slow storage paused SSE keep-alives"
        creator.join(timeout=3)
        assert slow_result and slow_result[0].status_code == 202
    finally:
        httpx.post(
            f"{base_url}/v1/widget-generations/{first_run}/cancel", headers=auth, timeout=5
        )
        if slow_result:
            httpx.post(
                f"{base_url}/v1/widget-generations/{slow_result[0].json()['run_id']}/cancel",
                headers=auth,
                timeout=5,
            )
        consumer.join(timeout=5)
        server.should_exit = True
        server_thread.join(timeout=10)
        assert not server_thread.is_alive()


def test_exit_signal_cancels_the_run_before_connections_are_drained(
    running_server: tuple[str, FastAPI, Any],
) -> None:
    """The cancellation must not wait for the stream; that ordering is the deadlock."""
    base_url, app, server = running_server
    headers = {"Authorization": f"Bearer {TOKEN}"}
    created = httpx.post(
        f"{base_url}/v1/widget-generations",
        json=_request("request.shutdown.2"),
        headers={**headers, "Idempotency-Key": "shutdown-order", "Prefer": "respond-async"},
        timeout=10,
    )
    run_id = created.json()["run_id"]
    record = app.state.generations.store.find(run_id)
    assert record is not None

    server.handle_exit(signal.SIGTERM, None)

    deadline = time.monotonic() + 3
    while not record.cancellation.cancelled:
        if time.monotonic() > deadline:
            raise AssertionError(
                "the exit signal did not reach the run; draining still waits for lifespan"
            )
        time.sleep(0.02)


class _UncooperativeGenerator:
    """Emits one event, then ignores cancellation, like a provider call stuck in a thread."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        await asyncio.sleep(60)


def _server_for(
    generator: Any,
    grace_seconds: float = 2.0,
    *,
    catalog_id: str = CATALOG_ID,
) -> tuple[str, FastAPI, Any, threading.Thread]:
    settings = Settings(
        token=TOKEN,
        shutdown_grace_seconds=grace_seconds,
    )
    app = create_app(settings, generator=generator)
    port = _free_port()
    server = build_server(app, host="127.0.0.1", port=port, log_level="warning")
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not getattr(server, "started", False):
        if time.monotonic() > deadline:
            raise AssertionError("the server did not start")
        time.sleep(0.02)
    return f"http://127.0.0.1:{port}", app, server, thread


def test_default_widget_cancel_stops_before_repair_and_keeps_first_call_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The default Widget path must carry an HTTP cancel into the real Core workflow."""
    from littlepress_generation.widget import generator as generator_module
    from littlepress_generation.widget import workflow

    first_call_started = threading.Event()
    release_first_call = threading.Event()

    class InvalidProvider:
        def __init__(self) -> None:
            self.calls = 0

        def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
            self.calls += 1
            if self.calls == 1:
                first_call_started.set()
                assert release_first_call.wait(5), "the test did not release the first call"
            usage = UsageRecord(
                provider="openai",
                model="gpt-6-luna",
                input_tokens=100,
                output_tokens=20,
                reasoning_tokens=10,
                estimated_cost_usd=0.01,
            )
            return ProviderTextResult(
                text="not a widget",
                run=ProviderRunResult(usage=usage, raw_text="not a widget"),
            )

    provider = InvalidProvider()
    monkeypatch.setattr(
        generator_module, "build_surface_authoring_client", lambda _settings: provider
    )
    # Before Core passes its run-scoped client through the default adapter, the workflow
    # builds the provider directly. Keeping this patch makes the regression fail locally
    # instead of accidentally reaching a paid provider on the old implementation.
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _settings: provider)
    usage: list[GenerationUsage] = []
    inference = InferenceSettings(base_url="https://example.invalid/v1", model="gpt-6-luna")
    generator = CommercialSurfaceGenerator(inference, usage_sink=usage.append)
    base_url, app, server, thread = _server_for(generator, catalog_id=LITTLEPRESS_CATALOG_ID)
    auth = {"Authorization": f"Bearer {TOKEN}"}
    try:
        created = httpx.post(
            f"{base_url}/v1/widget-generations",
            json=_request(
                "request.default-cancel",
                catalog_id=LITTLEPRESS_CATALOG_ID,
                catalog_version=LITTLEPRESS_CATALOG_VERSION,
            ),
            headers={
                **auth,
                "Idempotency-Key": "default-cancel",
                "Prefer": "respond-async",
            },
            timeout=5,
        )
        assert created.status_code == 202
        run_id = created.json()["run_id"]
        assert first_call_started.wait(3), "the default Widget never called the provider"

        cancelled = httpx.post(
            f"{base_url}/v1/widget-generations/{run_id}/cancel", headers=auth, timeout=5
        )
        assert cancelled.status_code == 200
        release_first_call.set()

        deadline = time.monotonic() + 5
        status = "running"
        while status not in {"cancelled", "completed", "failed"}:
            if time.monotonic() > deadline:
                raise AssertionError("the cancelled Widget never reached a terminal state")
            response = httpx.get(
                f"{base_url}/v1/widget-generations/{run_id}", headers=auth, timeout=5
            )
            response.raise_for_status()
            status = response.json()["status"]
            time.sleep(0.02)

        assert provider.calls == 1, "cancellation must stop the paid repair call"
        assert status == "cancelled"
        assert [(item.model_calls, item.input_tokens, item.output_tokens) for item in usage] == [
            (1, 100, 20)
        ]
        record = app.state.generations.store.find(run_id)
        assert record is not None
        assert record.events[-1].event == "cancelled"
    finally:
        release_first_call.set()
        server.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "the server thread did not exit"


def test_a_generation_arriving_after_the_exit_signal_is_refused() -> None:
    """A request whose body was still uploading can reach the route after the signal.

    Creating a run then would reserve quota and start a task that the shutdown sweep has
    already snapshotted, so nothing would ever cancel it and the service would wait on it.
    """
    base_url, app, server, thread = _server_for(_NeverEndingGenerator())
    body = json.dumps(_request("request.shutdown.late")).encode()
    head = (
        "POST /v1/widget-generations HTTP/1.1\r\n"
        f"Host: {base_url.removeprefix('http://')}\r\n"
        f"Authorization: Bearer {TOKEN}\r\n"
        "Idempotency-Key: shutdown-late\r\n"
        "Prefer: respond-async\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode()
    host, port = base_url.removeprefix("http://").split(":")
    try:
        # The upload starts before the signal. A client that only connects afterwards
        # races the listener closing and may be refused by the socket, not by the route.
        with socket.create_connection((host, int(port)), timeout=10) as upload:
            upload.sendall(head + body[: len(body) // 2])

            server.handle_exit(signal.SIGTERM, None)
            deadline = time.monotonic() + 3
            while not getattr(app.state, "draining", None) or not app.state.draining.is_set():
                if time.monotonic() > deadline:
                    raise AssertionError("draining never began")
                time.sleep(0.02)

            upload.sendall(body[len(body) // 2 :])
            received = b""
            while chunk := upload.recv(65536):
                received += chunk
        status_line, _, rest = received.partition(b"\r\n")
        header_block = rest.partition(b"\r\n\r\n")[0].decode("latin-1").lower()
        assert status_line.split()[1] == b"503", received[:400]
        assert "\nretry-after:" in f"\n{header_block}"
        assert app.state.generations.in_flight == 0
    finally:
        server.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "the server thread did not exit"


def test_draining_wakes_a_stream_that_is_already_parked() -> None:
    """A stream parked on the keep-alive timeout must notice draining, not sleep through it.

    With a provider that ignores cancellation, the run never reaches a terminal event, so
    the stream is the only thing that can let the shutdown proceed.
    """
    # The grace period is deliberately long. With a short one the hard cancel would produce
    # a terminal event that wakes the stream anyway, and the test would pass whether or not
    # the wait reacts to draining. Here nothing changes the record for eight seconds, so the
    # drain signal is the only thing that can close the stream.
    base_url, app, server, thread = _server_for(_UncooperativeGenerator(), grace_seconds=8.0)
    try:
        created = httpx.post(
            f"{base_url}/v1/widget-generations",
            json=_request("request.shutdown.parked"),
            headers={
                "Authorization": f"Bearer {TOKEN}",
                "Idempotency-Key": "shutdown-parked",
                "Prefer": "respond-async",
            },
            timeout=10,
        )
        run_id = created.json()["run_id"]

        frames: list[str] = []
        stream_closed = threading.Event()

        def consume() -> None:
            try:
                with httpx.stream(
                    "GET",
                    f"{base_url}/v1/widget-generations/{run_id}/events",
                    headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
                    timeout=60,
                ) as response:
                    for line in response.iter_lines():
                        if line.startswith("event: "):
                            frames.append(line.removeprefix("event: "))
            except httpx.HTTPError:
                pass
            finally:
                stream_closed.set()

        consumer = threading.Thread(target=consume, daemon=True)
        consumer.start()
        deadline = time.monotonic() + 5
        while "started" not in frames:
            if time.monotonic() > deadline:
                raise AssertionError("the consumer never saw the run start")
            time.sleep(0.02)
        # Let the stream settle into its long keep-alive wait before the signal arrives.
        time.sleep(0.5)

        signalled_at = time.monotonic()
        server.handle_exit(signal.SIGTERM, None)
        assert stream_closed.wait(timeout=12), "a parked stream slept through the drain signal"
        elapsed = time.monotonic() - signalled_at
        assert elapsed < 6, f"the stream waited {elapsed:.1f}s, so it slept through the signal"
    finally:
        server.should_exit = True
        thread.join(timeout=30)
        assert not thread.is_alive(), "the server thread did not exit"
