from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi.testclient import TestClient

from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.session import Sessions, TurnContext

SETTINGS = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")


def test_idle_sessions_are_forgotten_and_the_store_has_a_limit() -> None:
    clock = [0.0]
    store = Sessions(limit=3, idle_seconds=100, now=lambda: clock[0])
    first = store.create()
    clock[0] = 50
    second = store.create()
    clock[0] = 120
    assert store.get(first.id) is None  # idle for 120 s
    assert store.get(second.id) is second  # 70 s, and now used again
    third, fourth = store.create(), store.create()
    clock[0] = 130
    store.get(third.id)
    store.get(fourth.id)
    store.create()  # over the limit: the one idle longest (second, used at 120) goes
    assert len(store) == 3
    assert store.get(second.id) is None
    assert store.get(third.id) is third


class SlowBrain:
    def __init__(self) -> None:
        self.latest: list[str] = []

    async def turn(self, ctx: TurnContext, request: str, transcript: str = "") -> None:
        # The agent works for a while, then edits "the user's latest message" in place (it adds the
        # raw transcription). By then that must still be this turn's message.
        await asyncio.sleep(0.2)
        self.latest.append([item for item in ctx.history if item["role"] == "user"][-1]["content"])

    async def ui_event(self, ctx: TurnContext, event: dict[str, Any]) -> None:
        return None


def test_a_request_waiting_for_the_agent_does_not_reach_the_history_early() -> None:
    brain = SlowBrain()
    with TestClient(create_app(settings=SETTINGS, brain=brain)) as client:  # one event loop throughout
        session = client.post("/api/session").json()["session"]
        for text in ("first", "second"):
            assert client.post("/api/turn", json={"session": session, "request": text}).status_code == 200
        deadline = time.monotonic() + 5
        while len(brain.latest) < 2 and time.monotonic() < deadline:
            time.sleep(0.01)
    assert brain.latest == ["first", "second"]
