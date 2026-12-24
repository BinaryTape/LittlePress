"""`POST /internal/aegis-programs`: gating, the token, the stream, and following the endpoint."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi.testclient import TestClient
import pytest

from littlepress_api.aegis import routes
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_generation import AegisProgram, AegisProgramError, AegisProgramRequest

from test_widget_generations import FakeGenerator

TOKEN = "lp_test_aegis_token_00001"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
PATH = "/internal/aegis-programs"
PROGRAM = AegisProgram(
    title="计时器", usage=[], changes=[], inputs=[], spec={"title": "计时器"}, source="s", compiled="c",
    runtime={"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "0" * 64}, scene_scripts=False, timing=[{"step": "model", "ms": 1}],
)


class Writer:
    """Tells of two steps, then ends as it was told to."""

    def __init__(self, end: AegisProgram | Exception, wait: float = 0) -> None:
        self.end, self.wait = end, wait
        self.asked: list[AegisProgramRequest] = []
        self.cancelled = False

    async def write(self, request: AegisProgramRequest, progress: Any = None) -> AegisProgram:
        self.asked.append(request)
        progress("write", 0, 0)
        try:
            await asyncio.sleep(self.wait)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        progress("check", 5, 40)
        if isinstance(self.end, Exception):
            raise self.end
        return self.end


def _client(writer: Writer | None = None, *, enabled: bool = True) -> TestClient:
    app = create_app(Settings(token=TOKEN, aegis_programs_enabled=enabled), generator=FakeGenerator())
    if writer is not None:
        app.state.aegis_programs = writer
    return TestClient(app)


def _events(text: str) -> list[tuple[str, dict[str, Any]]]:
    frames = [frame.split("\n") for frame in text.strip().split("\n\n") if not frame.startswith(":")]
    return [(name.removeprefix("event: "), json.loads(data.removeprefix("data: "))) for name, data in frames]


def test_the_route_exists_only_when_enabled_and_stays_out_of_the_contract() -> None:
    assert _client(enabled=False).post(PATH, headers=AUTH, json={"request": "x"}).status_code == 404
    client = _client(Writer(PROGRAM))
    assert client.post(PATH, json={"request": "x"}).status_code == 401
    assert PATH not in client.get("/openapi.json", headers=AUTH).text


def test_progress_then_the_program() -> None:
    writer = Writer(PROGRAM)
    body = {"request": "a timer", "language": "zh", "base": {"spec": {}, "source": "s", "scene_scripts": True}, "values": [{"name": "n", "value": 1}], "reasoning_effort": "low"}
    response = _client(writer).post(PATH, headers=AUTH, json=body)
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store"
    progress, check, (name, program) = _events(response.text)
    assert progress == ("progress", {"step": "write", "ms": 0, "output_tokens": 0})
    assert check == ("progress", {"step": "check", "ms": 5, "output_tokens": 40})
    assert (name, program["title"], program["runtime"]["version"], program["timing"]) == ("program", "计时器", "2.0.0", [{"step": "model", "ms": 1}])
    asked = writer.asked[0]
    assert (asked.base, asked.reasoning_effort, asked.scene_scripts) == ({"spec": {}, "source": "s", "scene_scripts": True}, "low", False)


def test_a_failure_is_the_last_event_and_an_unexpected_one_stays_in_the_log() -> None:
    told = _events(_client(Writer(AegisProgramError("m: the model wrote no program", [{"step": "model"}]))).post(PATH, headers=AUTH, json={"request": "x"}).text)
    assert told[-1] == ("failed", {"reason": "m: the model wrote no program", "timing": [{"step": "model"}]})
    told = _events(_client(Writer(RuntimeError("secret"))).post(PATH, headers=AUTH, json={"request": "x"}).text)
    assert told[-1] == ("failed", {"reason": "the generation service failed", "timing": []})


@pytest.mark.parametrize("body", [{}, {"request": ""}, {"request": "x", "policy": "device"}, {"request": "x", "base": {"spec": {}}}])
def test_a_request_that_does_not_fit_is_refused(body: dict[str, Any]) -> None:
    assert _client(Writer(PROGRAM)).post(PATH, headers=AUTH, json=body).status_code == 422


def test_a_quiet_model_keeps_the_connection_open(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(routes, "KEEP_ALIVE_SECONDS", 0.02)
    text = _client(Writer(PROGRAM, wait=0.1)).post(PATH, headers=AUTH, json={"request": "x"}).text
    assert ": keep-alive\n\n" in text and _events(text)[-1][0] == "program"


def test_a_caller_that_goes_away_stops_the_work() -> None:
    writer = Writer(PROGRAM, wait=30)

    async def leave() -> None:
        events = routes._events(writer, AegisProgramRequest("x"))  # type: ignore[arg-type]
        await anext(events)
        await events.aclose()  # type: ignore[attr-defined]

    asyncio.run(leave())
    assert writer.cancelled
