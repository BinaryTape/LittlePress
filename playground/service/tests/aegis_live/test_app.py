from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.session import TurnContext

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
