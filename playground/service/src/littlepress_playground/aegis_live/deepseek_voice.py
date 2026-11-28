"""DeepSeek voice: a voice front desk made of three calls, since DeepSeek has no realtime voice model.

The page records one utterance at a time and sends it here. DeepSeek speech recognition turns it
into text; a chat model, told the same instructions and given the same two tools as the realtime
voice models, writes what to say and which tools to call; DeepSeek speech synthesis reads the
answer back as 24 kHz PCM, streamed while it is made. The keys stay here, and the front desk's
conversation is kept on the session, since no provider connection holds it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
import json
import logging
from typing import Any

import httpx

from littlepress_playground.aegis_live.config import CHAT_SECONDS, ChatModel, Settings, chat_models
from littlepress_playground.aegis_live.profiles import Profile, voice_addendum
from littlepress_playground.aegis_live.prompts import (
    ASK_AGENT_DESCRIPTION,
    ASK_AGENT_PARAMS,
    SET_UI_VALUE_DESCRIPTION,
    SET_UI_VALUE_PARAMS,
    VOICE_INSTRUCTIONS,
)

ASR_URL = "https://api.deepseek.com/v1/tools/asr"
TTS_URL = "https://api.deepseek.com/v1/tools/tts"
# DeepSeek takes WAV up to 8 MiB and 120 s; one utterance is far shorter (16 kHz mono: 32 KB/s).
MAX_AUDIO_BYTES = 4 * 1024 * 1024
# What one spoken answer may be: the instructions ask for two sentences. A longer answer is cut
# at its last full sentence within this, so /speech can read all of what the page is shown.
MAX_SPEECH_CHARS = 800
# Where a spoken answer may be cut: the end of a sentence, in Chinese or English.
SENTENCE_ENDS = "。！？；.!?;\n"
# Front desk messages kept per session; older turns go, starting at a user message.
MAX_DESK_MESSAGES = 40
# Tool calls one reply may hand out; the page answers them all in one /reply, which takes this many.
# Calls past it are dropped from the reply and from the desk alike, so none is left unanswered.
MAX_TOOL_CALLS = 8
# Rounds of tool calls one user turn may take (each round: calls handed out, then their answers).
# The last round's answers are replied to without tools, so the desk ends the turn in words and
# never stores a call the page would not run.
MAX_TOOL_ROUNDS = 4
# How long one chat model may take is `config.CHAT_SECONDS`; /reply tries the primary model, then
# the fallback, so a client should wait at least twice that for it.
# Longest reply the front desk may write (two spoken sentences, or a tool call).
MAX_REPLY_TOKENS = 400

SPOKEN = (
    "\n\nYour words are read aloud by a speech synthesizer: write plain spoken sentences, "
    "no lists, markdown, emoji or symbols."
)

TOOLS = [
    {"type": "function", "function": {"name": "ask_agent", "description": ASK_AGENT_DESCRIPTION, "parameters": ASK_AGENT_PARAMS}},
    {"type": "function", "function": {"name": "set_ui_value", "description": SET_UI_VALUE_DESCRIPTION, "parameters": SET_UI_VALUE_PARAMS}},
]

log = logging.getLogger("uvicorn.error")


class VoiceError(RuntimeError):
    """A provider call failed; the message is safe to show."""


def instructions(profile: Profile | None) -> str:
    return VOICE_INSTRUCTIONS + (voice_addendum(profile) if profile else "") + SPOKEN


def speakable(text: str, limit: int = MAX_SPEECH_CHARS) -> str:
    """`text` cut to at most `limit` characters, at the last sentence end when there is one in
    the second half, so a long answer is still read aloud instead of refused."""
    text = text.strip()
    if len(text) <= limit:
        return text
    head = text[:limit]
    cut = max(head.rfind(mark) for mark in SENTENCE_ENDS)
    return (head[: cut + 1] if cut >= limit // 2 else head).strip()


async def transcribe(settings: Settings, wav: bytes, *, client: httpx.AsyncClient) -> str:
    """What was said in one WAV utterance; empty when nothing was."""
    if not settings.deepseek_api_key:
        raise VoiceError("DeepSeek voice is not configured")
    try:
        response = await client.post(
            ASR_URL, files={"file": ("speech.wav", wav, "audio/wav")},
            headers={"Authorization": f"Bearer {settings.deepseek_api_key}"}, timeout=30,
        )
    except httpx.HTTPError as error:
        log.warning("deepseek asr failed: %s", type(error).__name__)
        raise VoiceError("DeepSeek speech recognition could not be reached") from error
    if response.status_code >= 400:
        log.warning("deepseek asr refused: HTTP %s", response.status_code)
        raise VoiceError(f"DeepSeek speech recognition refused the audio (HTTP {response.status_code})")
    try:
        answer = response.json()
    except ValueError as error:
        raise VoiceError("DeepSeek speech recognition gave no text") from error
    if not isinstance(answer, dict):
        raise VoiceError("DeepSeek speech recognition gave no text")
    text = answer.get("text")
    return text.strip() if isinstance(text, str) else ""


class Speech:
    """Speech arriving from DeepSeek: iterate it for the PCM chunks, and always `aclose` it, also
    when it was never iterated (the page hung up before the first chunk), since the upstream
    response stays open until then."""

    def __init__(self, response: httpx.Response) -> None:
        self._response = response

    @property
    def closed(self) -> bool:
        return self._response.is_closed

    async def __aiter__(self) -> AsyncIterator[bytes]:
        try:
            async for chunk in self._response.aiter_bytes():
                if chunk:
                    yield chunk
        except httpx.HTTPError as error:
            log.warning("deepseek tts stream ended: %s", type(error).__name__)
        finally:
            await self.aclose()

    async def aclose(self) -> None:
        await self._response.aclose()


async def speak(settings: Settings, text: str, *, client: httpx.AsyncClient) -> Speech:
    """`text` read aloud: 24 kHz 16-bit mono PCM, chunk by chunk as DeepSeek makes it. Raises
    VoiceError before the first chunk when the call is refused."""
    if not settings.deepseek_api_key:
        raise VoiceError("DeepSeek voice is not configured")
    try:
        request = client.build_request(
            "POST", TTS_URL,
            json={"text": speakable(text), "voice_id": settings.voice_name_deepseek, "format": "pcm", "filter_markdown": True},
            headers={"Authorization": f"Bearer {settings.deepseek_api_key}"}, timeout=httpx.Timeout(30, read=60),
        )
        response = await client.send(request, stream=True)
    except httpx.HTTPError as error:
        log.warning("deepseek tts failed: %s", type(error).__name__)
        raise VoiceError("DeepSeek speech synthesis could not be reached") from error
    if response.status_code >= 400:
        await response.aclose()
        log.warning("deepseek tts refused: HTTP %s", response.status_code)
        raise VoiceError(f"DeepSeek speech synthesis refused the text (HTTP {response.status_code})")
    return Speech(response)


async def chat(
    models: list[ChatModel],
    messages: list[dict[str, Any]],
    *,
    tools: bool,
    client: httpx.AsyncClient,
) -> dict[str, Any]:
    """One reply from the first chat model that answers: the assistant message as sent. The
    request is the one the text agent sends to the same models (`ChatModel`), with raw tool calls:
    the desk keeps them as JSON and hands them to the page, which LangChain messages do not."""
    if not models:
        raise VoiceError("no chat model is configured")
    last: Exception | None = None
    for model in models:
        body = model.request_body(messages=messages, max_tokens=MAX_REPLY_TOKENS, tools=TOOLS, tool_choice="auto" if tools else "none")
        try:
            response = await client.post(model.completions_url, json=body, headers=model.headers, timeout=CHAT_SECONDS)
            response.raise_for_status()
            message = response.json()["choices"][0]["message"]
            if isinstance(message, dict):
                return message
            raise ValueError("no message")
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as error:
            log.warning("deepseek voice reply from %s failed: %s", model.model, type(error).__name__)
            last = error
    raise VoiceError("The voice model did not answer") from last


def _calls_of(message: dict[str, Any]) -> list[dict[str, Any]]:
    """The tool calls of an assistant message, as the page receives them. A repeated id is kept
    once (the first): the page answers each id once, so a second call with it would never be
    answered and the stored conversation would be refused by every later chat request."""
    found: list[dict[str, Any]] = []
    seen: set[str] = set()
    for call in message.get("tool_calls") or []:
        function = (call.get("function") or {}) if isinstance(call, dict) else {}
        try:
            args = json.loads(function.get("arguments") or "{}")
        except (TypeError, ValueError):
            args = {}
        if isinstance(call, dict) and call.get("id") and function.get("name") and str(call["id"]) not in seen:
            seen.add(str(call["id"]))
            found.append({"id": str(call["id"]), "name": str(function["name"]), "args": args if isinstance(args, dict) else {}})
    return found


def _open_calls(desk: list[dict[str, Any]]) -> list[str]:
    """Ids of the latest assistant message's tool calls that have no answer yet."""
    for index in range(len(desk) - 1, -1, -1):
        item = desk[index]
        if item.get("role") == "assistant":
            answered = {later.get("tool_call_id") for later in desk[index + 1:] if later.get("role") == "tool"}
            return [call["id"] for call in _calls_of(item) if call["id"] not in answered]
    return []


def _tool_rounds(desk: list[dict[str, Any]]) -> int:
    """Rounds of tool calls handed out since the latest user message."""
    rounds = 0
    for item in reversed(desk):
        if item.get("role") == "user":
            break
        if item.get("role") == "assistant" and item.get("tool_calls"):
            rounds += 1
    return rounds


def _trim(desk: list[dict[str, Any]]) -> None:
    """Keep the latest messages, starting at a user message so no tool answer loses its call. When
    the latest ones have no user message (a long run of tool rounds), start at an assistant
    message instead; when there is none either, keep them all. The newest are never dropped, and
    the kept conversation never starts with a tool answer."""
    if len(desk) <= MAX_DESK_MESSAGES:
        return
    window = range(len(desk) - MAX_DESK_MESSAGES, len(desk))
    start = next((index for index in window if desk[index].get("role") == "user"), None)
    if start is None:
        start = next((index for index in window if desk[index].get("role") == "assistant"), 0)
    del desk[:start]


async def reply(
    settings: Settings,
    desk: list[dict[str, Any]],
    profile: Profile | None,
    *,
    user: str | None = None,
    notice: str | None = None,
    results: list[dict[str, Any]] | None = None,
    client: httpx.AsyncClient,
) -> dict[str, Any]:
    """The front desk's next step after the user spoke, a notice came, or tools answered:
    `{"say": text, "calls": [{"id", "name", "args"}]}`. Updates `desk` in place.

    When no model answers, the user's words or the notice are taken back, so the desk is as it
    was. Tool answers are kept: the page has run those calls and does not send their answers
    again, and a call left unanswered would be closed as cancelled at the next user turn, so the
    model would ask for the same work (another `ask_agent` job) a second time.

    A notice is answered without tools, as the realtime models are told to, and so is the step
    after the last of `MAX_TOOL_ROUNDS` rounds of tool calls in one user turn: the desk then
    answers in words, and no call is handed out or stored. `say` is cut to what /speech reads
    (see `speakable`). A step with nothing in it (no words, no notice, no tool answers) changes
    nothing."""
    text = (user if user is not None else notice or "").strip()
    if results is None and not text:
        return {"say": "", "calls": []}
    before = list(desk)
    if results is not None:
        open_ids = set(_open_calls(desk))
        for result in results:
            if result.get("id") in open_ids:
                desk.append({"role": "tool", "tool_call_id": result["id"], "content": json.dumps(result.get("output", {}), ensure_ascii=False)[:2000]})
                open_ids.discard(result["id"])
        if open_ids or len(desk) == len(before):  # more answers to come, or none of these was asked for
            return {"say": "", "calls": []}
        before = list(desk)  # the calls have run: their answers stay whatever the model does
    else:
        # The user spoke over calls that were never answered: close them so the history stays valid.
        for call_id in _open_calls(desk):
            desk.append({"role": "tool", "tool_call_id": call_id, "content": json.dumps({"status": "cancelled"})})
        desk.append({"role": "user", "content": text[:2000]})
    _trim(desk)
    tools = notice is None and _tool_rounds(desk) < MAX_TOOL_ROUNDS
    models = chat_models(settings.primary, settings.fallback)
    try:
        message = await chat(models, [{"role": "system", "content": instructions(profile)}, *desk], tools=tools, client=client)
    except BaseException:
        desk[:] = before  # no answer: take back the words or the notice; tool answers stay
        raise
    # Without tools a model may still write a call; it is neither handed out nor stored.
    calls = _calls_of(message)[:MAX_TOOL_CALLS] if tools else []
    content = message.get("content")
    say = speakable(content if isinstance(content, str) else "")
    kept: dict[str, Any] = {"role": "assistant", "content": say}
    if calls:
        kept["tool_calls"] = [
            {"id": call["id"], "type": "function", "function": {"name": call["name"], "arguments": json.dumps(call["args"], ensure_ascii=False)}}
            for call in calls
        ]
    desk.append(kept)
    return {"say": say, "calls": calls}
