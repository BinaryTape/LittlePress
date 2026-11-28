from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
import json
from pathlib import Path
import socket
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
import pytest
import uvicorn

from littlepress_integrations import CloudGenerator, CloudReportClient

from app import ExampleConfig, create_app
from store import JsonResultStore


CATALOG: dict[str, object] = {
    "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
    "version": "1.0.0",
    "protocol": "a2ui",
    "protocol_version": "1.0",
}

RunKind = Literal["widget", "report"]
DisconnectPoint = Literal["before_first_event", "after_started"]


@dataclass
class FakeRun:
    kind: RunKind
    disconnect_point: DisconnectPoint
    request_id: str
    run_id: str
    status: str = "running"
    cancel_count: int = 0
    events_opened: asyncio.Event = field(default_factory=asyncio.Event)
    first_event_sent: asyncio.Event = field(default_factory=asyncio.Event)
    cancel_received: asyncio.Event = field(default_factory=asyncio.Event)
    stream_closed: asyncio.Event = field(default_factory=asyncio.Event)


class FakeCloud:
    """One-run HTTP service that keeps its SSE response open until cancellation."""

    def __init__(self, kind: RunKind, disconnect_point: DisconnectPoint) -> None:
        self.kind = kind
        self.disconnect_point = disconnect_point
        self.created = asyncio.Event()
        self.run: FakeRun | None = None
        self.app = FastAPI()
        self._add_routes()

    def _add_routes(self) -> None:
        @self.app.get("/v1/catalogs")
        async def catalogs() -> dict[str, object]:
            return {"catalogs": [CATALOG]}

        @self.app.post("/v1/{kind}-generations")
        async def create_run(kind: str, request: Request) -> dict[str, str]:
            assert kind == self.kind
            assert self.run is None
            payload = await request.json()
            run_id = f"run_{kind}_disconnect"
            self.run = FakeRun(
                kind=self.kind,
                disconnect_point=self.disconnect_point,
                request_id=payload["request_id"],
                run_id=run_id,
            )
            self.created.set()
            prefix = f"/v1/{kind}-generations/{run_id}"
            return {
                "run_id": run_id,
                "request_id": payload["request_id"],
                "event_url": f"{prefix}/events",
                "status_url": prefix,
            }

        @self.app.get("/v1/{kind}-generations/{run_id}/events")
        async def events(kind: str, run_id: str) -> StreamingResponse:
            run = self._require_run(kind, run_id)
            run.events_opened.set()

            async def body() -> AsyncIterator[str]:
                try:
                    if run.disconnect_point == "after_started":
                        run.first_event_sent.set()
                        yield (
                            "data: "
                            + json.dumps(
                                {
                                    "contract_version": "1.0",
                                    "event": "started",
                                    "request_id": run.request_id,
                                    "run_id": run.run_id,
                                    "sequence": 0,
                                    "stage": "accepted",
                                },
                                separators=(",", ":"),
                            )
                            + "\n\n"
                        )
                    while run.status == "running":
                        await asyncio.sleep(0.01)
                finally:
                    run.stream_closed.set()

            return StreamingResponse(body(), media_type="text/event-stream")

        @self.app.post("/v1/{kind}-generations/{run_id}/cancel")
        async def cancel(kind: str, run_id: str) -> dict[str, str]:
            run = self._require_run(kind, run_id)
            run.cancel_count += 1
            run.status = "cancelled"
            run.cancel_received.set()
            return {"run_id": run_id, "status": run.status}

    def _require_run(self, kind: str, run_id: str) -> FakeRun:
        assert self.run is not None
        assert (kind, run_id) == (self.run.kind, self.run.run_id)
        return self.run

    async def wait_for_run(self) -> FakeRun:
        await asyncio.wait_for(self.created.wait(), timeout=3)
        assert self.run is not None
        return self.run


@asynccontextmanager
async def running_server(app: FastAPI) -> AsyncIterator[int]:
    server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server_socket.bind(("127.0.0.1", 0))
    server_socket.listen()
    server_socket.setblocking(False)
    port = int(server_socket.getsockname()[1])
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        lifespan="off",
        access_log=False,
        log_level="error",
        timeout_graceful_shutdown=1,
    )
    server = uvicorn.Server(config)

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


def example_config(tmp_path: Path, cloud_port: int) -> ExampleConfig:
    examples = tmp_path / "examples"
    examples.mkdir()
    (examples / "widget.json").write_text(
        json.dumps(
            {
                "contract_version": "1.0",
                "request_id": "customer.widget.http-disconnect",
                "actions": {"allowed": [], "required": []},
                "render_target": {
                    "protocol": "a2ui",
                    "protocol_version": "1.0",
                    "catalog": {"id": CATALOG["id"], "version": CATALOG["version"]},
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
                "instructions": "Show the ticket status.",
                "data": {"ticket_id": "T-4821", "status": "in_progress"},
            }
        ),
        encoding="utf-8",
    )
    (examples / "report.json").write_text(
        json.dumps(
            {
                "contract_version": "1.0",
                "request_id": "customer.report.http-disconnect",
                "question": "How did channels perform?",
                "locale": "en",
                "data": [{"tool": "metrics", "result": {"leads": 12}}],
            }
        ),
        encoding="utf-8",
    )
    return ExampleConfig(
        api_base_url=f"http://127.0.0.1:{cloud_port}",
        api_token="local-test-token",
        examples_dir=examples,
        saved_dir=tmp_path / "saved",
        engine="offline",
    )


async def start_browser_request(
    bff_port: int, kind: RunKind
) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    reader, writer = await asyncio.open_connection("127.0.0.1", bff_port)
    path = f"/api/{kind}-runs"
    payload: dict[str, object]
    if kind == "widget":
        payload = CATALOG
    else:
        payload = {"renderer": CATALOG, "scenario": "success"}
    body = json.dumps(payload, separators=(",", ":")).encode()
    request = (
        f"POST {path} HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{bff_port}\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode() + body
    writer.write(request)
    await writer.drain()
    return reader, writer


async def read_until_started(reader: asyncio.StreamReader) -> bytes:
    received = bytearray()
    while b'"event":"started"' not in received:
        chunk = await asyncio.wait_for(reader.read(4096), timeout=3)
        assert chunk, "the BFF response ended before its started event reached the client"
        received.extend(chunk)
    return bytes(received)


async def event_happened(event: asyncio.Event) -> bool:
    try:
        await asyncio.wait_for(event.wait(), timeout=2)
    except TimeoutError:
        return False
    return True


@pytest.mark.parametrize("kind", ["widget", "report"])
@pytest.mark.parametrize("disconnect_point", ["before_first_event", "after_started"])
async def test_http_disconnect_cancels_remote_run_and_saves_nothing(
    tmp_path: Path,
    kind: RunKind,
    disconnect_point: DisconnectPoint,
) -> None:
    cloud = FakeCloud(kind, disconnect_point)
    async with running_server(cloud.app) as cloud_port:
        settings = example_config(tmp_path, cloud_port)
        widgets = CloudGenerator(
            base_url=settings.api_base_url,
            api_token=settings.api_token,
            engine="offline",
            partial_ui=True,
        )
        reports = CloudReportClient(
            base_url=settings.api_base_url,
            api_token=settings.api_token,
            engine="offline",
        )
        store = JsonResultStore(settings.saved_dir)
        bff = create_app(settings, widgets=widgets, reports=reports, result_store=store)

        async with running_server(bff) as bff_port:
            reader, writer = await start_browser_request(bff_port, kind)
            try:
                run = await cloud.wait_for_run()
                await asyncio.wait_for(run.events_opened.wait(), timeout=3)
                if disconnect_point == "after_started":
                    response = await read_until_started(reader)
                    assert b"HTTP/1.1 200 OK" in response
                    assert run.first_event_sent.is_set()
            finally:
                writer.transport.abort()
                await asyncio.sleep(0)

            stream_closed, cancel_received = await asyncio.gather(
                event_happened(run.stream_closed),
                event_happened(run.cancel_received),
            )

            assert (
                run.cancel_count,
                run.status,
                stream_closed,
                cancel_received,
                store.list(),
            ) == (1, "cancelled", True, True, [])
