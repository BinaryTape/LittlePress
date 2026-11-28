"""The studio token in front of every route (studio_token.py)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
import logging
from pathlib import Path
import re
import socket
import stat

from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
import httpx
import pytest
from starlette.websockets import WebSocket, WebSocketDisconnect
import uvicorn

from littlepress_playground.cloud_generation import CloudRelayConfig
from littlepress_playground.diagnostics import InternalDiagnosticsConfig
from littlepress_playground.main import create_app
from littlepress_playground.studio_token import (
    COOKIE,
    LOCAL_ORIGIN_ENV,
    UNLOCK_PATH,
    StudioToken,
    StudioTokenError,
    is_loopback,
    token_file,
)


TOKEN = "studio-token-0001"
OPEN = {("GET", "/health"), ("POST", UNLOCK_PATH)}


@pytest.fixture(autouse=True)
def _private_studio_token(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Keep the developer's own token and its file out of these tests."""
    monkeypatch.delenv("LITTLEPRESS_TOKEN", raising=False)
    monkeypatch.delenv(LOCAL_ORIGIN_ENV, raising=False)
    monkeypatch.setenv("LITTLEPRESS_DATA_DIR", str(tmp_path / "littlepress-data"))


def studio(token: StudioToken | None = None) -> FastAPI:
    return create_app(
        cloud_relay_config=CloudRelayConfig(None, None),
        diagnostics_config=InternalDiagnosticsConfig(enabled=True, base_url="https://api.example.test"),
        studio_token=token or StudioToken(TOKEN),
    )


def every_route(app: FastAPI) -> list[tuple[str, str]]:
    """Each method and path the app serves, with path parameters filled in."""
    found = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        path = re.sub(r"\{[^}]+\}", "x", route.path)
        for method in sorted(route.methods or ()):
            found.append((method, path))
    return found


def test_every_route_but_health_and_unlock_needs_the_token() -> None:
    app = studio()
    routes = every_route(app)
    assert ("GET", "/api/aegis/live/events") in routes
    assert ("POST", "/api/service/widget-generations/stream") in routes
    assert ("GET", "/api/internal/diagnostics/runs/x") in routes
    assert OPEN <= set(routes)
    client = TestClient(app)
    for method, path in routes:
        if (method, path) in OPEN:
            continue
        for headers in ({}, {"Authorization": "Bearer wrong"}, {"Cookie": f"{COOKIE}=wrong"},
                        {"Authorization": f"Basic {TOKEN}"}, {"Authorization": f"Bearer {TOKEN}x"}):
            response = client.request(method, path, headers=headers)
            assert response.status_code == 401, (method, path, headers)
            assert response.json()["error"]["code"] == "token_required"
            assert response.headers["Cache-Control"] == "no-store"
            assert response.headers["WWW-Authenticate"] == "Bearer"
    # A path no route serves is refused the same way, so it reveals nothing either.
    assert client.get("/api/nothing-here").status_code == 401


def test_the_token_opens_routes_by_header_or_cookie() -> None:
    client = TestClient(studio())
    path = "/api/aegis/live/profiles"
    assert client.get(path, headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 200
    assert client.get(path, headers={"Authorization": f"bearer  {TOKEN} "}).status_code == 200
    client.cookies.set(COOKIE, TOKEN)
    assert client.get(path).status_code == 200


def test_direct_studio_requires_the_configured_host_and_browser_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    origin = "http://127.0.0.1:5175"
    monkeypatch.setenv(LOCAL_ORIGIN_ENV, origin)
    client = TestClient(studio(), base_url="http://127.0.0.1:8200")
    read = "/api/aegis/live/profiles"
    write = "/api/aegis/live/session"
    host = {"Host": "127.0.0.1:5175"}
    fetch = {"Sec-Fetch-Site": "same-origin"}

    assert client.get(read, headers=host | fetch).status_code == 200
    assert client.post(write, headers=host | {"Origin": origin}, json={}).status_code == 200
    assert client.post(write, headers=host | fetch, json={}).status_code == 403

    for headers in (
        fetch,
        host,
        host | {"Sec-Fetch-Site": "same-site"},
        host | fetch | {"Origin": "null"},
        host | fetch | {"Origin": "http://127.0.0.1:5174"},
        {"Host": "localhost:5175", "Origin": origin},
        {"Host": "example.test", "Origin": origin},
        host | {"Cookie": f"{COOKIE}={TOKEN}"},
    ):
        response = client.get(read, headers=headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "studio_origin_required"

    native = {"Host": "10.0.2.2:8200", "Authorization": f"Bearer {TOKEN}"}
    assert client.get(read, headers=native).status_code == 200

    # Setting the origin does not enable token-free access on a network-facing listener.
    external = TestClient(studio(), base_url="http://192.0.2.1:8200")
    assert external.get(read, headers=host | fetch).status_code == 401


def test_health_and_cors_preflight_stay_open() -> None:
    client = TestClient(studio())
    assert client.get("/health").json()["status"] == "ok"
    preflight = client.options(
        "/api/aegis/live/session",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"},
    )
    assert preflight.status_code == 200
    # A refusal still carries CORS headers, so the page can read it.
    refused = client.get("/api/aegis/live/profiles", headers={"Origin": "http://localhost:5173"})
    assert refused.status_code == 401
    assert refused.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_unlock_sets_an_http_only_strict_cookie() -> None:
    client = TestClient(studio())
    wrong = client.post(UNLOCK_PATH, json={"token": "nope"})
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "token_invalid"
    assert "set-cookie" not in wrong.headers
    assert client.post(UNLOCK_PATH, json={}).status_code == 422

    unlocked = client.post(UNLOCK_PATH, json={"token": f" {TOKEN} "})
    assert unlocked.status_code == 204
    cookie = unlocked.headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE}={TOKEN};")
    assert "HttpOnly" in cookie
    assert "SameSite=strict" in cookie
    assert "Path=/" in cookie
    assert "Secure" not in cookie  # plain HTTP on this machine; HTTPS gets Secure
    assert client.get("/api/aegis/live/profiles").status_code == 200
    secure = TestClient(studio(), base_url="https://studio.example").post(UNLOCK_PATH, json={"token": TOKEN})
    assert "Secure" in secure.headers["set-cookie"]


def test_two_loopback_ports_stay_unlocked_in_the_same_cookie_jar() -> None:
    async def exercise() -> None:
        first = StudioToken(TOKEN, environment={"LITTLEPRESS_STUDIO_COOKIE_SUFFIX": "wt-one"})
        second_value = "studio-token-0002"
        second = StudioToken(second_value, environment={"LITTLEPRESS_STUDIO_COOKIE_SUFFIX": "wt-two"})
        async with running_server(studio(first)) as first_port, running_server(studio(second)) as second_port:
            first_origin = f"http://127.0.0.1:{first_port}"
            second_origin = f"http://127.0.0.1:{second_port}"
            protected = "/api/aegis/live/profiles"
            async with httpx.AsyncClient() as browser:
                assert (await browser.post(first_origin + UNLOCK_PATH, json={"token": TOKEN})).status_code == 204
                assert (await browser.get(second_origin + protected)).status_code == 401
                assert (await browser.post(second_origin + UNLOCK_PATH, json={"token": second_value})).status_code == 204
                assert (await browser.get(first_origin + protected)).status_code == 200
                assert (await browser.get(second_origin + protected)).status_code == 200

    asyncio.run(exercise())


@asynccontextmanager
async def running_server(app: FastAPI) -> AsyncIterator[int]:
    server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_socket.bind(("127.0.0.1", 0))
    server_socket.listen()
    server_socket.setblocking(False)
    port = int(server_socket.getsockname()[1])
    server = uvicorn.Server(
        uvicorn.Config(app, lifespan="off", access_log=False, log_level="error", timeout_graceful_shutdown=1)
    )
    task = asyncio.create_task(server.serve(sockets=[server_socket]))
    try:
        while not server.started:
            assert not task.done(), "uvicorn stopped before it became ready"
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


def test_an_event_stream_opened_with_the_cookie_alone_works() -> None:
    """The browser's EventSource cannot send headers: after unlock, the cookie must be enough."""

    async def exercise() -> tuple[int, str, str, int]:
        async with running_server(studio()) as port:
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as client:
                unlock = await client.post(UNLOCK_PATH, json={"token": TOKEN})
                assert unlock.status_code == 204
                session = (await client.post("/api/aegis/live/session", json={})).json()["session"]
                assert client.cookies.get(COOKIE) == TOKEN
                async with client.stream(
                    "GET", "/api/aegis/live/events", params={"session": session},
                    headers={"Accept": "text/event-stream"},
                ) as stream:
                    first = await asyncio.wait_for(anext(stream.aiter_text()), timeout=3)
                    status, kind = stream.status_code, stream.headers["content-type"]
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as stranger:
                refused = await stranger.get("/api/aegis/live/events", params={"session": session})
        return status, kind, first, refused.status_code

    status, kind, first, refused = asyncio.run(exercise())
    assert status == 200
    assert kind.startswith("text/event-stream")
    assert first.startswith(": connected")
    assert refused == 401


class Lines(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(record.getMessage())


def test_without_a_set_token_one_is_generated_once_and_kept_private(tmp_path: Path) -> None:
    environment = {"LITTLEPRESS_DATA_DIR": str(tmp_path / "data")}
    token = StudioToken(environment=environment)
    assert not token.explicit
    log = logging.getLogger("uvicorn.error")
    lines = Lines()
    log.addHandler(lines)
    previous = log.level
    log.setLevel(logging.INFO)
    try:
        value = token.value()
    finally:
        log.removeHandler(lines)
        log.setLevel(previous)
    path = token_file(environment)
    assert path.read_text(encoding="utf-8").strip() == value
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert len(lines.lines) == 1 and str(path) in lines.lines[0] and value not in lines.lines[0]
    # Another process (the API, a second run) reads the same file instead of making its own.
    assert StudioToken(environment=environment).value() == value
    assert StudioToken(environment={**environment, "LITTLEPRESS_TOKEN": " set-by-the-operator "}).value() == "set-by-the-operator"


def test_a_generated_token_serves_this_machine_only(tmp_path: Path) -> None:
    token = StudioToken(environment={"LITTLEPRESS_DATA_DIR": str(tmp_path)})
    app = studio(token)
    value = token.value()
    local = TestClient(app, base_url="http://127.0.0.1:8200")
    assert local.get("/api/aegis/live/profiles", headers={"Authorization": f"Bearer {value}"}).status_code == 200
    # TestClient's default server name stands for an address on the network.
    remote = TestClient(app)
    for response in (
        remote.get("/api/aegis/live/profiles", headers={"Authorization": f"Bearer {value}"}),
        remote.post(UNLOCK_PATH, json={"token": value}),
    ):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "token_not_configured"
    assert remote.get("/health").status_code == 200
    # An explicit token may serve the network.
    explicit = TestClient(studio(StudioToken(TOKEN)))
    assert explicit.get("/api/aegis/live/profiles", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 200


def test_websocket_route_requires_studio_token() -> None:
    from starlette.websockets import WebSocketDisconnect

    client = TestClient(studio(StudioToken(TOKEN)))
    with pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect("/api/aegis/live/openai/ws?session=missing"):
            pass
    assert refused.value.code == 1008


def test_importing_the_app_never_writes_a_token(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_DATA_DIR", str(tmp_path))
    create_app(cloud_relay_config=CloudRelayConfig(None, None))
    assert not (tmp_path / "token").exists()


@pytest.mark.parametrize(
    ("host", "loopback"),
    [("127.0.0.1", True), ("127.8.0.1", True), ("::1", True), ("[::1]", True), ("localhost", True),
     (None, True), ("0.0.0.0", False), ("::", False), ("192.168.1.20", False), ("testserver", False)],
)
def test_loopback_addresses(host: str | None, loopback: bool) -> None:
    assert is_loopback(host) is loopback


def test_a_short_token_is_refused_like_the_api_refuses_it() -> None:
    # Unlocking has no attempt limit, so a three-character token opened to the LAN is no lock.
    with pytest.raises(StudioTokenError, match="at least 16"):
        StudioToken("abc")
    with pytest.raises(StudioTokenError):
        StudioToken(environment={"LITTLEPRESS_TOKEN": " fifteen-chars-x "})
    assert StudioToken("sixteen-chars-xx").explicit


def test_a_websocket_route_added_later_is_guarded_like_every_other_route() -> None:
    app = studio()

    @app.websocket("/api/socket")
    async def socket_route(websocket: WebSocket) -> None:
        await websocket.accept()
        await websocket.send_text("in")
        await websocket.close()

    client = TestClient(app, base_url="http://127.0.0.1")

    with pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect("/api/socket"):
            pass
    assert refused.value.code == 1008
    with client.websocket_connect("/api/socket", headers={"Authorization": f"Bearer {TOKEN}"}) as allowed:
        assert allowed.receive_text() == "in"
