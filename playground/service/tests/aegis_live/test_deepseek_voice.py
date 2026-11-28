from __future__ import annotations

import asyncio
from collections.abc import MutableMapping
from dataclasses import replace
import json
from typing import Any

import httpx
from fastapi.testclient import TestClient
import pytest

from littlepress_playground.aegis_live import deepseek_voice, router as router_module
from littlepress_playground.aegis_live.config import ChatModel, Settings
from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.session import Sessions
from littlepress_playground.aegis_live.voice_tokens import MAX_CALL_SECONDS

MODEL = ChatModel(base_url="https://chat.test/v1", api_key="k1", model="primary")
BACKUP = ChatModel(base_url="https://backup.test", api_key="k2", model="backup")
SETTINGS = Settings(
    primary=MODEL, fallback=None, openai_api_key=None, gemini_api_key=None,
    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v",
    deepseek_api_key="ds-test",
)


def chat_answer(content: str = "", calls: list[tuple[str, str, dict[str, Any]]] = ()) -> dict[str, Any]:  # type: ignore[assignment]
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if calls:
        message["tool_calls"] = [{"id": i, "type": "function", "function": {"name": n, "arguments": json.dumps(a)}} for i, n, a in calls]
    return {"choices": [{"message": message}]}


class ChatServer:
    """Answers chat requests in turn and keeps what was asked."""

    def __init__(self, *answers: dict[str, Any]) -> None:
        self.answers = list(answers)
        self.requests: list[dict[str, Any]] = []

    def transport(self) -> httpx.MockTransport:
        def handle(request: httpx.Request) -> httpx.Response:
            self.requests.append({"url": str(request.url), "body": json.loads(request.content)})
            return httpx.Response(200, json=self.answers.pop(0))
        return httpx.MockTransport(handle)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=self.transport())


def http(transport: httpx.AsyncBaseTransport) -> httpx.AsyncClient:
    """A client on a fake transport, as the router's shared client is on the real one."""
    return httpx.AsyncClient(transport=transport)


async def test_a_request_becomes_a_tool_call_then_a_short_line() -> None:
    server = ChatServer(chat_answer(calls=[("c1", "ask_agent", {"request": "Draw a pendulum"})]), chat_answer("Okay, one moment."))
    desk: list[dict[str, Any]] = []
    first = await deepseek_voice.reply(SETTINGS, desk, None, user="Draw a pendulum for me", client=server.client())
    assert first == {"say": "", "calls": [{"id": "c1", "name": "ask_agent", "args": {"request": "Draw a pendulum"}}]}
    second = await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": "c1", "output": {"status": "started"}}], client=server.client())
    assert second == {"say": "Okay, one moment.", "calls": []}
    assert [item["role"] for item in desk] == ["user", "assistant", "tool", "assistant"]
    asked = server.requests[0]
    assert asked["url"] == "https://chat.test/v1/chat/completions"
    assert asked["body"]["tool_choice"] == "auto"
    assert asked["body"]["messages"][0]["role"] == "system"
    assert "read aloud" in asked["body"]["messages"][0]["content"]
    assert {tool["function"]["name"] for tool in asked["body"]["tools"]} == {"ask_agent", "set_ui_value"}


async def test_a_notice_is_answered_without_tools() -> None:
    server = ChatServer(chat_answer("There is a pendulum on the right; you can drag the angle.", calls=[("c9", "ask_agent", {"request": "x"})]))
    desk: list[dict[str, Any]] = []
    answer = await deepseek_voice.reply(SETTINGS, desk, None, notice="[UI] Pendulum ready", client=server.client())
    assert answer == {"say": "There is a pendulum on the right; you can drag the angle.", "calls": []}
    assert server.requests[0]["body"]["tool_choice"] == "none"
    assert "tool_calls" not in desk[-1]


async def test_the_desk_waits_for_every_tool_answer() -> None:
    server = ChatServer(chat_answer(calls=[("a", "set_ui_value", {"name": "angle", "value": "45"}), ("b", "ask_agent", {"request": "y"})]), chat_answer("Done."))
    desk: list[dict[str, Any]] = []
    await deepseek_voice.reply(SETTINGS, desk, None, user="Set angle to 45 and explain", client=server.client())
    waiting = await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": "a", "output": {"ok": True}}], client=server.client())
    assert waiting == {"say": "", "calls": []}
    assert len(server.requests) == 1
    done = await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": "b", "output": {"status": "started"}}], client=server.client())
    assert done["say"] == "Done."


async def test_speaking_over_open_calls_closes_them() -> None:
    server = ChatServer(chat_answer(calls=[("c1", "ask_agent", {"request": "x"})]), chat_answer("Hello."))
    desk: list[dict[str, Any]] = []
    await deepseek_voice.reply(SETTINGS, desk, None, user="Build something", client=server.client())
    await deepseek_voice.reply(SETTINGS, desk, None, user="Never mind, hello", client=server.client())
    assert desk[2] == {"role": "tool", "tool_call_id": "c1", "content": json.dumps({"status": "cancelled"})}
    assert desk[3]["role"] == "user"


def test_the_kept_conversation_starts_at_a_user_message() -> None:
    desk: list[dict[str, Any]] = []
    for index in range(30):
        desk += [{"role": "user", "content": str(index)}, {"role": "assistant", "content": "", "tool_calls": []}, {"role": "tool", "tool_call_id": "x", "content": "{}"}]
    deepseek_voice._trim(desk)
    assert len(desk) <= deepseek_voice.MAX_DESK_MESSAGES
    assert desk[0]["role"] == "user"


async def test_a_failing_model_falls_back_to_the_next() -> None:
    seen: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host)
        if request.url.host == "chat.test":
            return httpx.Response(500)
        return httpx.Response(200, json=chat_answer("ok"))

    message = await deepseek_voice.chat([MODEL, BACKUP], [{"role": "user", "content": "hi"}], tools=True, client=http(httpx.MockTransport(handle)))
    assert message["content"] == "ok"
    assert seen == ["chat.test", "backup.test"]


async def test_speech_recognition_sends_the_wav_with_the_key() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.url == deepseek_voice.ASR_URL
        assert request.headers["authorization"] == "Bearer ds-test"
        assert b"RIFF" in request.content
        return httpx.Response(200, json={"request_id": "r", "text": " Hello ", "duration_ms": 900})

    assert await deepseek_voice.transcribe(SETTINGS, b"RIFF....WAVE", client=http(httpx.MockTransport(handle))) == "Hello"
    with pytest.raises(deepseek_voice.VoiceError, match="HTTP 400"):
        await deepseek_voice.transcribe(SETTINGS, b"x", client=http(httpx.MockTransport(lambda request: httpx.Response(400))))


async def test_speech_streams_pcm_and_reports_a_refusal_first() -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["format"] == "pcm" and body["voice_id"] == "stella" and body["text"] == "Hello"
        return httpx.Response(200, content=b"\x01\x00\x02\x00")

    chunks = await deepseek_voice.speak(SETTINGS, "Hello", client=http(httpx.MockTransport(handle)))
    assert b"".join([chunk async for chunk in chunks]) == b"\x01\x00\x02\x00"
    with pytest.raises(deepseek_voice.VoiceError, match="HTTP 400"):
        await deepseek_voice.speak(SETTINGS, "x", client=http(httpx.MockTransport(lambda request: httpx.Response(400))))


def test_unconfigured_deepseek_voice_is_refused() -> None:
    plain = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                     openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    client = TestClient(create_app(settings=plain))
    session = client.post("/api/session").json()["session"]
    assert client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).status_code == 502


def test_a_deepseek_key_without_a_chat_model_cannot_start_a_call() -> None:
    with TestClient(create_app(settings=replace(SETTINGS, primary=None))) as client:
        session = client.post("/api/session").json()["session"]
        refused = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})
        assert refused.status_code == 502
        assert "LITTLEPRESS_MODEL_BASE_URL" in refused.json()["detail"]
        assert "LITTLEPRESS_MODEL" in refused.json()["detail"]


def test_a_call_runs_on_its_ticket(monkeypatch: pytest.MonkeyPatch) -> None:
    async def transcribe(settings: Settings, wav: bytes, **_: Any) -> str:
        return "Draw a pendulum"

    async def reply(settings: Settings, desk: list[dict[str, Any]], profile: Any, **step: Any) -> dict[str, Any]:
        desk.append({"role": "user", "content": step.get("user")})
        return {"say": "Okay", "calls": []}

    async def speak(settings: Settings, text: str, **_: Any) -> Any:
        async def chunks() -> Any:
            yield b"\x00\x01"
        return chunks()

    monkeypatch.setattr(deepseek_voice, "transcribe", transcribe)
    monkeypatch.setattr(deepseek_voice, "reply", reply)
    monkeypatch.setattr(deepseek_voice, "speak", speak)
    client = TestClient(create_app(settings=SETTINGS))
    session = client.post("/api/session").json()["session"]
    token = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()
    assert token["provider"] == "deepseek" and token["endpoint"] == "/api/deepseek"
    auth = {"X-Aegis-Call-Ticket": token["token"]}

    assert client.post("/api/deepseek/hear", content=b"RIFF").status_code == 403
    assert client.post("/api/deepseek/hear", content=b"RIFF", headers=auth).json() == {"text": "Draw a pendulum"}
    assert client.post("/api/deepseek/hear", content=b"", headers=auth).status_code == 400
    assert client.post("/api/deepseek/reply", json={"user": "Draw a pendulum"}, headers=auth).json() == {"say": "Okay", "calls": []}
    speech = client.post("/api/deepseek/speech", json={"text": "Okay"}, headers=auth)
    assert speech.status_code == 200 and speech.content == b"\x00\x01"
    assert speech.headers["content-type"].startswith("audio/L16")

    # A new call replaces the old ticket and starts the front desk's conversation over.
    again = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()
    assert client.post("/api/deepseek/reply", json={"user": "x"}, headers=auth).status_code == 403
    assert client.post("/api/deepseek/reply", json={"user": "x"}, headers={"X-Aegis-Call-Ticket": again["token"]}).status_code == 200


def test_a_call_past_its_time_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(settings=SETTINGS))
    session = client.post("/api/session").json()["session"]
    token = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()
    monkeypatch.setattr(router_module, "MAX_CALL_SECONDS", -1)
    refused = client.post("/api/deepseek/hear", content=b"RIFF", headers={"X-Aegis-Call-Ticket": token["token"]})
    assert refused.status_code == 429
    assert refused.json()["detail"]["code"] == "call_too_long"


async def test_an_empty_step_changes_nothing() -> None:
    server = ChatServer(chat_answer(calls=[("c1", "ask_agent", {"request": "x"})]))
    desk: list[dict[str, Any]] = []
    await deepseek_voice.reply(SETTINGS, desk, None, user="Build something", client=server.client())
    kept = list(desk)
    steps: list[dict[str, Any]] = [{}, {"results": []}, {"notice": "  "}, {"user": ""}, {"results": [{"id": "nobody", "output": {}}]}]
    for step in steps:
        assert await deepseek_voice.reply(SETTINGS, desk, None, client=server.client(), **step) == {"say": "", "calls": []}
        assert desk == kept, step
    assert len(server.requests) == 1
    # The open call is still waiting for its answer.
    assert deepseek_voice._open_calls(desk) == ["c1"]


async def test_words_no_model_answers_leave_the_desk_as_it_was() -> None:
    server = ChatServer(chat_answer(calls=[("c1", "ask_agent", {"request": "x"})]))
    desk: list[dict[str, Any]] = []
    await deepseek_voice.reply(SETTINGS, desk, None, user="Build something", client=server.client())
    kept = list(desk)
    down = httpx.MockTransport(lambda request: httpx.Response(500))
    with pytest.raises(deepseek_voice.VoiceError):
        await deepseek_voice.reply(SETTINGS, desk, None, user="Never mind", client=http(down))
    assert desk == kept
    with pytest.raises(deepseek_voice.VoiceError):
        await deepseek_voice.reply(SETTINGS, desk, None, notice="[UI] ready", client=http(down))
    assert desk == kept


async def test_tool_answers_are_kept_when_no_model_answers_them() -> None:
    # The page has run the call and cleared it; it never sends this answer again.
    server = ChatServer(chat_answer(calls=[("c1", "ask_agent", {"request": "Draw a pendulum"})]))
    desk: list[dict[str, Any]] = []
    await deepseek_voice.reply(SETTINGS, desk, None, user="Draw a pendulum", client=server.client())
    down = httpx.MockTransport(lambda request: httpx.Response(500))
    with pytest.raises(deepseek_voice.VoiceError):
        await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": "c1", "output": {"status": "started", "job_id": "j1"}}], client=http(down))
    assert deepseek_voice._open_calls(desk) == []
    # The next turn sees the call as run, not cancelled, so the model does not start it again.
    later = ChatServer(chat_answer("Okay."))
    await deepseek_voice.reply(SETTINGS, desk, None, user="Is it ready?", client=later.client())
    tools = [item for item in later.requests[0]["body"]["messages"] if item["role"] == "tool"]
    assert [json.loads(item["content"]) for item in tools] == [{"status": "started", "job_id": "j1"}]


async def test_a_long_answer_is_cut_to_what_speech_reads() -> None:
    sentence = "This is a long sentence explaining why a pendulum period depends only on length. "
    long = sentence * 60
    server = ChatServer(chat_answer(long))
    desk: list[dict[str, Any]] = []
    answer = await deepseek_voice.reply(SETTINGS, desk, None, user="Explain a pendulum", client=server.client())
    assert 0 < len(answer["say"]) <= deepseek_voice.MAX_SPEECH_CHARS
    assert answer["say"].endswith(".") and long.startswith(answer["say"])
    assert desk[-1]["content"] == answer["say"]
    # /speech takes it as it is.
    assert router_module.SpeechBody(text=answer["say"]).text == answer["say"]
    # With no sentence end to cut at, the cut is at the limit.
    assert deepseek_voice.speakable("a" * 2000) == "a" * deepseek_voice.MAX_SPEECH_CHARS


async def test_a_reply_for_an_old_call_does_not_reach_the_new_one(monkeypatch: pytest.MonkeyPatch) -> None:
    release = asyncio.Event()
    entered = asyncio.Event()
    seen: list[list[dict[str, Any]]] = []

    async def reply(settings: Settings, desk: list[dict[str, Any]], profile: Any, **step: Any) -> dict[str, Any]:
        seen.append(list(desk))
        if step.get("user") == "slow":
            entered.set()
            await release.wait()
        desk.append({"role": "user", "content": step.get("user")})
        return {"say": "", "calls": []}

    monkeypatch.setattr(deepseek_voice, "reply", reply)
    app = create_app(settings=SETTINGS)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        session = (await client.post("/api/session")).json()["session"]
        old = (await client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})).json()["token"]
        slow = asyncio.create_task(client.post("/api/deepseek/reply", json={"user": "slow"}, headers={"X-Aegis-Call-Ticket": old}))
        await entered.wait()
        new = (await client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})).json()["token"]
        release.set()
        assert (await slow).status_code == 200
        assert (await client.post("/api/deepseek/reply", json={"user": "fresh"}, headers={"X-Aegis-Call-Ticket": new})).status_code == 200
    assert seen[-1] == []  # the new call's desk has nothing of the old call


def test_voice_requests_share_one_client_closed_on_shutdown(monkeypatch: pytest.MonkeyPatch) -> None:
    used: list[httpx.AsyncClient] = []

    async def transcribe(settings: Settings, wav: bytes, *, client: httpx.AsyncClient) -> str:
        used.append(client)
        return "hi"

    async def reply(settings: Settings, desk: list[dict[str, Any]], profile: Any, *, client: httpx.AsyncClient, **step: Any) -> dict[str, Any]:
        used.append(client)
        return {"say": "", "calls": []}

    async def speak(settings: Settings, text: str, *, client: httpx.AsyncClient) -> Any:
        used.append(client)

        async def chunks() -> Any:
            yield b"\x00\x00"
        return chunks()

    monkeypatch.setattr(deepseek_voice, "transcribe", transcribe)
    monkeypatch.setattr(deepseek_voice, "reply", reply)
    monkeypatch.setattr(deepseek_voice, "speak", speak)
    with TestClient(create_app(settings=SETTINGS)) as client:
        session = client.post("/api/session").json()["session"]
        auth = {"X-Aegis-Call-Ticket": client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()["token"]}
        client.post("/api/deepseek/hear", content=b"RIFF", headers=auth)
        client.post("/api/deepseek/reply", json={"user": "x"}, headers=auth)
        client.post("/api/deepseek/speech", json={"text": "x"}, headers=auth)
        assert len(used) == 3 and len({id(item) for item in used}) == 1
        assert not used[0].is_closed
    assert used[0].is_closed


def test_voice_requests_go_through_the_proxy_the_environment_names(monkeypatch: pytest.MonkeyPatch) -> None:
    # Client networks often allow provider traffic only through their HTTPS proxy; the text agent
    # and the screen generator already reach the same providers through it.
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.test:3128")
    used: list[httpx.AsyncClient] = []

    async def transcribe(settings: Settings, wav: bytes, *, client: httpx.AsyncClient) -> str:
        used.append(client)
        return "hi"

    monkeypatch.setattr(deepseek_voice, "transcribe", transcribe)
    with TestClient(create_app(settings=SETTINGS)) as client:
        session = client.post("/api/session").json()["session"]
        auth = {"X-Aegis-Call-Ticket": client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()["token"]}
        assert client.post("/api/deepseek/hear", content=b"RIFF", headers=auth).status_code == 200
        shared = used[0]
        # A request to DeepSeek goes through a proxy transport, not the direct one.
        proxied = shared._transport_for_url(httpx.URL(deepseek_voice.ASR_URL))
        assert proxied is not shared._transport


def test_the_desk_and_the_text_agent_send_each_model_the_same_request_settings() -> None:
    from littlepress_playground.aegis_live import brain as brain_module
    from littlepress_playground.aegis_live.config import CHAT_SECONDS

    model = ChatModel(base_url="https://chat.test/v1/", api_key="k9", model="m9", extra_body={"thinking": {"type": "disabled"}})
    agent: Any = brain_module._default_model_factory(model)
    assert (agent.openai_api_base, agent.model_name, agent.request_timeout, agent.extra_body) == (model.base_url, "m9", CHAT_SECONDS, model.extra_body)
    assert agent.openai_api_key.get_secret_value() == "k9"

    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=chat_answer("Okay."))

    asyncio.run(deepseek_voice.chat([model], [{"role": "user", "content": "hi"}], tools=False, client=http(httpx.MockTransport(handle))))
    body = json.loads(seen[0].content)
    assert str(seen[0].url) == model.completions_url == "https://chat.test/v1/chat/completions"
    assert seen[0].headers["authorization"] == model.headers["Authorization"] == "Bearer k9"
    assert body["model"] == "m9" and body["thinking"] == {"type": "disabled"}
    assert seen[0].extensions["timeout"]["read"] == CHAT_SECONDS


async def test_a_shared_client_is_used_and_left_open() -> None:
    client = httpx.AsyncClient(transport=ChatServer(chat_answer("Okay."), chat_answer("Okay.")).transport())
    message = await deepseek_voice.chat([MODEL], [{"role": "user", "content": "hi"}], tools=True, client=client)
    assert message["content"] == "Okay."
    assert not client.is_closed
    await client.aclose()


async def test_a_reply_hands_out_no_more_calls_than_one_answer_can_carry() -> None:
    many = [(f"c{index}", "set_ui_value", {"name": "n", "value": str(index)}) for index in range(deepseek_voice.MAX_TOOL_CALLS + 3)]
    server = ChatServer(chat_answer(calls=many), chat_answer("Done."))
    desk: list[dict[str, Any]] = []
    first = await deepseek_voice.reply(SETTINGS, desk, None, user="Set all values", client=server.client())
    assert len(first["calls"]) == deepseek_voice.MAX_TOOL_CALLS
    # The desk keeps only the calls handed out, so answering them all closes the step.
    assert len(desk[-1]["tool_calls"]) == deepseek_voice.MAX_TOOL_CALLS
    answers = router_module.DeskReplyBody.model_validate({"results": [{"id": call["id"], "output": {"ok": True}} for call in first["calls"]]})
    assert answers.results is not None
    done = await deepseek_voice.reply(SETTINGS, desk, None, results=[item.model_dump() for item in answers.results], client=server.client())
    assert done["say"] == "Done."
    assert deepseek_voice._open_calls(desk) == []


def test_trimming_a_run_of_tool_rounds_keeps_the_newest_messages() -> None:
    desk: list[dict[str, Any]] = [{"role": "user", "content": "go"}]
    for index in range(deepseek_voice.MAX_DESK_MESSAGES):
        desk += [
            {"role": "assistant", "content": "", "tool_calls": [{"id": f"c{index}", "type": "function", "function": {"name": "ask_agent", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": f"c{index}", "content": "{}"},
        ]
    newest = desk[-1]
    deepseek_voice._trim(desk)
    assert desk and desk[-1] is newest
    assert len(desk) <= deepseek_voice.MAX_DESK_MESSAGES
    assert desk[0]["role"] == "assistant"


async def test_speech_recognition_answering_something_other_than_an_object_gave_no_text() -> None:
    bodies: list[Any] = [[], "text", 3]
    for body in bodies:
        with pytest.raises(deepseek_voice.VoiceError, match="gave no text"):
            await deepseek_voice.transcribe(SETTINGS, b"RIFF", client=http(httpx.MockTransport(lambda request, body=body: httpx.Response(200, json=body))))


def test_a_forgotten_session_ends_its_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr("littlepress_playground.aegis_live.router.time.time", lambda: clock[0])
    sessions = Sessions(idle_seconds=60, now=lambda: clock[0])
    app = create_app(settings=SETTINGS, sessions=sessions)
    client = TestClient(app)
    session = client.post("/api/session").json()["session"]
    ticket = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()["token"]
    clock[0] += 120
    assert sessions.get(session) is None  # forgotten
    # As for every other request of a forgotten session: 404, so the page starts a new session.
    refused = client.post("/api/deepseek/reply", json={"user": "x"}, headers={"X-Aegis-Call-Ticket": ticket})
    assert refused.status_code == 404
    assert refused.json()["detail"] == "unknown session"
    # A ticket the service never gave (it restarted since) is the same.
    assert client.post("/api/deepseek/hear", content=b"RIFF", headers={"X-Aegis-Call-Ticket": "unknown"}).status_code == 404


def test_a_replaced_call_and_a_call_past_its_time_keep_their_reasons(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr("littlepress_playground.aegis_live.router.time.time", lambda: clock[0])
    sessions = Sessions(idle_seconds=10_000, now=lambda: clock[0])
    client = TestClient(create_app(settings=SETTINGS, sessions=sessions))
    session = client.post("/api/session").json()["session"]
    first = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()["token"]
    second = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"}).json()["token"]
    replaced = client.post("/api/deepseek/reply", json={"user": "x"}, headers={"X-Aegis-Call-Ticket": first})
    assert replaced.status_code == 403 and "start a new one" in replaced.json()["detail"]
    clock[0] += MAX_CALL_SECONDS + 1
    # Swept by another request first, the late call is still told why it ended.
    client.post("/api/deepseek/reply", json={"user": "x"}, headers={"X-Aegis-Call-Ticket": first})
    late = client.post("/api/deepseek/reply", json={"user": "x"}, headers={"X-Aegis-Call-Ticket": second})
    assert late.status_code == 429 and late.json()["detail"]["code"] == "call_too_long"


def test_a_call_does_not_keep_a_forgotten_session_in_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    import gc
    import weakref

    clock = [1000.0]
    monkeypatch.setattr("littlepress_playground.aegis_live.router.time.time", lambda: clock[0])
    sessions = Sessions(idle_seconds=60, now=lambda: clock[0])
    client = TestClient(create_app(settings=SETTINGS, sessions=sessions))
    session_id = client.post("/api/session").json()["session"]
    client.post("/api/voice-token", json={"session": session_id, "provider": "deepseek"})
    found = sessions.get(session_id)
    assert found is not None
    gone = weakref.ref(found)
    del found
    clock[0] += 120
    assert sessions.get(session_id) is None  # forgotten, and no DeepSeek request since
    gc.collect()
    assert gone() is None


def test_desk_requests_sweep_the_calls_of_forgotten_sessions(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr("littlepress_playground.aegis_live.router.time.time", lambda: clock[0])
    sessions = Sessions(idle_seconds=60, now=lambda: clock[0])
    app = create_app(settings=SETTINGS, sessions=sessions)
    client = TestClient(app)
    quiet = client.post("/api/session").json()["session"]
    client.post("/api/voice-token", json={"session": quiet, "provider": "deepseek"})
    clock[0] += 40
    busy = client.post("/api/session").json()["session"]
    ticket = client.post("/api/voice-token", json={"session": busy, "provider": "deepseek"}).json()["token"]
    calls = _desk_calls(app)
    assert len(calls) == 2
    clock[0] += 40  # the first session is now idle past its time; nothing has looked it up
    client.post("/api/deepseek/hear", content=b"", headers={"X-Aegis-Call-Ticket": ticket})
    assert len(calls) == 1
    assert len(sessions) == 1


def _desk_calls(app: Any) -> dict[str, Any]:
    """The router's DeepSeek calls by ticket, read from the closure of the hear endpoint's lookup."""
    endpoint = next(route.endpoint for route in app.routes if getattr(route, "path", "") == "/api/deepseek/hear")
    names = dict(zip(endpoint.__code__.co_freevars, (cell.cell_contents for cell in endpoint.__closure__ or ())))
    lookup = names["desk_call"]
    found = dict(zip(lookup.__code__.co_freevars, (cell.cell_contents for cell in lookup.__closure__ or ())))
    calls: dict[str, Any] = found["desk_calls"]
    return calls


class HeldSpeech(httpx.AsyncByteStream):
    """Speech that is never read: records whether the upstream response was closed."""

    def __init__(self) -> None:
        self.closed = False

    async def __aiter__(self) -> Any:
        yield b"\x00\x00"

    async def aclose(self) -> None:
        self.closed = True


async def test_speech_the_page_hung_up_on_before_the_first_chunk_is_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    upstream = HeldSpeech()
    real_speak = deepseek_voice.speak
    tts = http(httpx.MockTransport(lambda request: httpx.Response(200, stream=upstream)))

    async def speak(settings: Settings, text: str, *, client: httpx.AsyncClient) -> deepseek_voice.Speech:
        return await real_speak(settings, text, client=tts)

    monkeypatch.setattr(deepseek_voice, "speak", speak)
    app = create_app(settings=SETTINGS)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        session = (await client.post("/api/session")).json()["session"]
        ticket = (await client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})).json()["token"]

    body = json.dumps({"text": "Hello"}).encode()
    received = [{"type": "http.request", "body": body, "more_body": False}]

    async def receive() -> dict[str, Any]:
        return received.pop(0) if received else {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, Any]) -> None:
        if message["type"] == "http.response.start":
            raise OSError("the page is gone")

    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1", "method": "POST",
        "scheme": "http", "path": "/api/deepseek/speech", "raw_path": b"/api/deepseek/speech", "root_path": "", "query_string": b"",
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()), (b"x-aegis-call-ticket", ticket.encode())],
        "client": ("127.0.0.1", 1), "server": ("test", 80),
    }
    with pytest.raises(Exception):  # noqa: B017 - the hang-up surfaces however the server reports it
        await app(scope, receive, send)
    assert upstream.closed


async def test_an_utterance_past_the_limit_is_refused_without_reading_it_all(monkeypatch: pytest.MonkeyPatch) -> None:
    heard: list[bytes] = []

    async def transcribe(settings: Settings, wav: bytes, **_: Any) -> str:
        heard.append(wav)
        return "x"

    monkeypatch.setattr(deepseek_voice, "transcribe", transcribe)
    monkeypatch.setattr(deepseek_voice, "MAX_AUDIO_BYTES", 1000)
    app = create_app(settings=SETTINGS)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        session = (await client.post("/api/session")).json()["session"]
        ticket = (await client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})).json()["token"]
        auth = {"X-Aegis-Call-Ticket": ticket}
        # By its declared length.
        assert (await client.post("/api/deepseek/hear", content=b"R" * 1001, headers=auth)).status_code == 413
        assert (await client.post("/api/deepseek/hear", content=b"R" * 1000, headers=auth)).json() == {"text": "x"}

    # Without a declared length (chunked): refused once more than the limit has arrived; the rest
    # of the body is never read.
    read: list[int] = []

    async def receive() -> dict[str, Any]:
        read.append(1)
        return {"type": "http.request", "body": b"R" * 400, "more_body": len(read) < 100}

    sent: list[MutableMapping[str, Any]] = []

    async def send(message: MutableMapping[str, Any]) -> None:
        sent.append(message)

    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1", "method": "POST",
        "scheme": "http", "path": "/api/deepseek/hear", "raw_path": b"/api/deepseek/hear", "root_path": "", "query_string": b"",
        "headers": [(b"content-type", b"audio/wav"), (b"transfer-encoding", b"chunked"), (b"x-aegis-call-ticket", ticket.encode())],
        "client": ("127.0.0.1", 1), "server": ("test", 80),
    }
    await app(scope, receive, send)
    assert sent[0]["status"] == 413
    assert len(read) == 3
    assert heard == [b"R" * 1000]


async def test_a_repeated_tool_call_id_is_handed_out_and_kept_once() -> None:
    server = ChatServer(
        chat_answer(calls=[("c1", "set_ui_value", {"name": "a", "value": "1"}), ("c1", "set_ui_value", {"name": "b", "value": "2"}), ("c2", "ask_agent", {"request": "x"})]),
        chat_answer("Done."),
    )
    desk: list[dict[str, Any]] = []
    first = await deepseek_voice.reply(SETTINGS, desk, None, user="Set all values", client=server.client())
    assert [call["id"] for call in first["calls"]] == ["c1", "c2"]
    assert first["calls"][0]["args"] == {"name": "a", "value": "1"}
    assert [call["id"] for call in desk[-1]["tool_calls"]] == ["c1", "c2"]
    # One answer per id closes the step, and what is sent next has one answer per stored call.
    done = await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": "c1", "output": {}}, {"id": "c2", "output": {}}], client=server.client())
    assert done["say"] == "Done."
    sent = server.requests[1]["body"]["messages"]
    assert [item["tool_call_id"] for item in sent if item["role"] == "tool"] == ["c1", "c2"]


async def test_after_the_last_tool_round_of_a_turn_the_desk_answers_in_words() -> None:
    rounds = deepseek_voice.MAX_TOOL_ROUNDS
    answers = [chat_answer(calls=[(f"c{index}", "set_ui_value", {"name": "n", "value": str(index)})]) for index in range(rounds)]
    # The model asks for yet another call after the last round; it is neither handed out nor stored.
    answers.append(chat_answer("All set.", calls=[("late", "set_ui_value", {"name": "n", "value": "x"})]))
    answers.append(chat_answer(calls=[("next", "ask_agent", {"request": "y"})]))
    server = ChatServer(*answers)
    desk: list[dict[str, Any]] = []
    step = await deepseek_voice.reply(SETTINGS, desk, None, user="Keep adjusting", client=server.client())
    for index in range(rounds):
        assert [call["id"] for call in step["calls"]] == [f"c{index}"]
        step = await deepseek_voice.reply(SETTINGS, desk, None, results=[{"id": f"c{index}", "output": {"ok": True}}], client=server.client())
    assert step == {"say": "All set.", "calls": []}
    assert "tool_calls" not in desk[-1]
    assert server.requests[rounds]["body"]["tool_choice"] == "none"
    assert deepseek_voice._open_calls(desk) == []
    # The next thing the user says starts a new turn, with tools again.
    again = await deepseek_voice.reply(SETTINGS, desk, None, user="Build another one", client=server.client())
    assert [call["id"] for call in again["calls"]] == ["next"]
    assert server.requests[-1]["body"]["tool_choice"] == "auto"


def test_the_router_s_own_sessions_drop_a_forgotten_session_s_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [1000.0]
    monkeypatch.setattr("littlepress_playground.aegis_live.router.time.time", lambda: clock[0])
    monkeypatch.setattr(router_module, "Sessions", lambda **options: Sessions(idle_seconds=60, now=lambda: clock[0], **options))
    app = create_app(settings=SETTINGS)
    client = TestClient(app)
    quiet = client.post("/api/session").json()["session"]
    client.post("/api/voice-token", json={"session": quiet, "provider": "deepseek"})
    clock[0] += 40
    busy = client.post("/api/session").json()["session"]
    ticket = client.post("/api/voice-token", json={"session": busy, "provider": "deepseek"}).json()["token"]
    calls = _desk_calls(app)
    clock[0] += 40
    # The sweep finds the first session idle; forgetting it drops its call on the way.
    assert client.post("/api/deepseek/hear", content=b"", headers={"X-Aegis-Call-Ticket": ticket}).status_code == 400
    assert list(calls) == [ticket]
    clock[0] += 70
    # Forgotten when the store prunes for a new session, with no DeepSeek request since.
    client.post("/api/session")
    assert calls == {}
