from __future__ import annotations

import asyncio
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from littlepress_playground.aegis_live import router as router_module
from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.generation import Generator
from littlepress_playground.aegis_live.program_service import ProgramError
from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.session import TurnContext
from littlepress_playground.main import create_app as create_studio
from littlepress_playground.studio_token import StudioToken

SETTINGS = Settings(
    primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v",
)


class RecordingBrain:
    def __init__(self) -> None:
        self.turns: list[str] = []
        self.events: list[dict[str, Any]] = []

    async def turn(self, ctx: TurnContext, request: str) -> None:
        self.turns.append(request)
        await ctx.say("ok")

    async def ui_event(self, ctx: TurnContext, event: dict[str, Any]) -> None:
        self.events.append(event)


def test_session_turn_and_ui_event() -> None:
    brain = RecordingBrain()
    client = TestClient(create_app(settings=SETTINGS, brain=brain))
    session = client.post("/api/session").json()["session"]
    job = client.post("/api/turn", json={"session": session, "call_id": "c1", "request": "Draw a pendulum"}).json()
    assert job["job_id"]
    assert client.post("/api/ui-event", json={"session": session, "kind": "set", "name": "angle", "data": 45}).status_code == 204
    assert client.get(f"/api/artifacts/nope?session={session}").status_code == 404
    assert client.post("/api/turn", json={"session": "missing", "request": "x"}).status_code == 404
    assert client.post("/api/voice-token", json={"session": session, "provider": "openai"}).status_code == 502


def test_detect_language() -> None:
    from littlepress_playground.aegis_live.session import detect_language

    assert detect_language("给我演示一下单摆") == "zh"
    assert detect_language("Show me a pendulum") == "en"


def test_the_app_sends_the_studio_token_to_the_configured_generation_service(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_API_BASE_URL", "http://generation.test")
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(404)

    built: list[Generator] = []
    original = router_module.Generator

    def recorded(*args: Any, **kwargs: Any) -> Generator:
        built.append(original(*args, **kwargs))
        return built[-1]

    monkeypatch.setattr(router_module, "Generator", recorded)
    create_studio(studio_token=StudioToken("t" * 32), aegis_programs_transport=httpx.MockTransport(answer))

    async def report(step: str, output_tokens: int) -> None: ...

    with pytest.raises(ProgramError, match="LITTLEPRESS_AEGIS_PROGRAMS_ENABLED"):
        asyncio.run(built[0].programs.write({"request": "x"}, report))
    assert seen[0].headers["authorization"] == f"Bearer {'t' * 32}"
