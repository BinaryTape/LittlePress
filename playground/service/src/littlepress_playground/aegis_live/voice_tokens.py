"""Voice calls: the browser talks to OpenAI Realtime or Gemini Live, the real keys stay here.

Gemini: a one-use token that carries the whole setup (model, instructions, the two tools). Without
`lock_additional_fields` the setup the browser sends is ignored entirely, so the page cannot turn
the voice model into something else.

OpenAI: its tokens cannot lock anything (the browser may change instructions and tools with
`session.update`) and one token opens any number of calls for its lifetime. So the browser never
gets one. It sends its WebRTC offer here; the server opens the call with the real key, then
watches it over a second connection to the same call, and hangs up when the instructions or tools
change or the call runs past its time.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import UTC, datetime, timedelta
import json
import logging
import os
from typing import Any
from urllib.parse import quote

import httpx

from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.profiles import Profile, voice_addendum
from littlepress_playground.aegis_live.prompts import (
    ASK_AGENT_DESCRIPTION,
    ASK_AGENT_PARAMS,
    SET_UI_VALUE_DESCRIPTION,
    SET_UI_VALUE_PARAMS,
    VOICE_INSTRUCTIONS,
)

OPENAI_CALLS = "https://api.openai.com/v1/realtime/calls"
OPENAI_REALTIME = "wss://api.openai.com/v1/realtime"
# The longest one voice call may run; a Gemini call reconnects about every ten minutes and is
# refused new tokens past this, an OpenAI call is hung up.
MAX_CALL_SECONDS = int(os.environ.get("AEGIS_LIVE_MAX_CALL_MINUTES", "30") or "30") * 60
MAX_WS_CLIENT_FRAME_BYTES = 256 * 1024

#: Fixed server-authored notices a client may request by code (never arbitrary text).
TRUSTED_NOTICE_CODES: dict[str, str] = {
    "ui_not_shown": (
        "[UI] The interface could not be shown on this device. "
        "Tell the user briefly; they can ask again."
    ),
}

log = logging.getLogger("uvicorn.error")

# Dedicated silent logger for upstream OpenAI WebSocket handshakes and frames so enabling
# DEBUG on `websockets` or root loggers never prints Authorization headers or voice audio.
_SILENT_WS_LOGGER = logging.getLogger("littlepress_playground.aegis_live.openai_ws_silent")
_SILENT_WS_LOGGER.addHandler(logging.NullHandler())
_SILENT_WS_LOGGER.propagate = False
_SILENT_WS_LOGGER.disabled = True


def _open_openai_ws(uri: str, *, additional_headers: dict[str, str]) -> Any:
    """Open an upstream OpenAI WebSocket without following redirects or logging headers/frames."""
    from websockets.asyncio.client import connect as ws_connect

    class _NoRedirectConnect(ws_connect):
        def process_redirect(self, exc: Exception) -> Exception:
            return exc

    return _NoRedirectConnect(
        uri,
        additional_headers=additional_headers,
        logger=_SILENT_WS_LOGGER,
        proxy=None,
    )


class TokenError(RuntimeError):
    pass


def openai_session(settings: Settings, profile: Profile | None = None) -> dict[str, Any]:
    """The OpenAI call's setup: model, instructions, the two tools, audio."""
    tools = [
        {"type": "function", "name": "ask_agent", "description": ASK_AGENT_DESCRIPTION, "parameters": ASK_AGENT_PARAMS},
        {"type": "function", "name": "set_ui_value", "description": SET_UI_VALUE_DESCRIPTION, "parameters": SET_UI_VALUE_PARAMS},
    ]
    return {
        "type": "realtime",
        "model": settings.openai_realtime_model,
        "instructions": VOICE_INSTRUCTIONS + (voice_addendum(profile) if profile else ""),
        "tools": tools,
        "tool_choice": "auto",
        "audio": {
            "input": {"transcription": {"model": "gpt-4o-mini-transcribe"}, "turn_detection": {"type": "semantic_vad"}},
            "output": {"voice": settings.voice_name_openai},
        },
    }


async def openai_call(settings: Settings, setup: dict[str, Any], offer_sdp: str) -> tuple[str, str]:
    """Open an OpenAI call with the browser's offer; returns the answer SDP and the call id."""
    if not settings.openai_api_key:
        raise TokenError("OpenAI voice is not configured")
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=False, trust_env=False) as client:
            response = await client.post(
                OPENAI_CALLS,
                files={"sdp": (None, offer_sdp), "session": (None, json.dumps(setup))},
                headers={"Authorization": f"Bearer {settings.openai_api_key}"},
            )
    except httpx.HTTPError as error:
        log.warning("openai call failed: %s", type(error).__name__)
        raise TokenError("OpenAI could not be reached") from error
    if response.status_code >= 400:
        log.warning("openai call refused: HTTP %s", response.status_code)
        raise TokenError(f"OpenAI refused the call (HTTP {response.status_code})")
    call_id = response.headers.get("location", "").rstrip("/").rsplit("/", 1)[-1]
    if not call_id:
        raise TokenError("OpenAI gave no call id")
    return response.text, call_id


def _tools_of(setup: dict[str, Any]) -> list[str]:
    """The tools as comparable text: type, name, description and the whole parameter schema."""
    tools = [tool for tool in setup.get("tools") or [] if isinstance(tool, dict)]
    return sorted(json.dumps({key: tool.get(key) for key in ("type", "name", "description", "parameters")}, sort_keys=True) for tool in tools)


def changed_setup(expected: dict[str, Any], seen: dict[str, Any]) -> str | None:
    """Why the call's current setup is not the one the server opened it with, or None. Compared:
    what decides what the voice model does (instructions, tools with their parameters, when to
    use them) and the model; the rest (audio, tracing, ...) cannot repurpose it."""
    if seen.get("instructions") != expected["instructions"]:
        return "instructions changed"
    if _tools_of(seen) != _tools_of(expected):
        return "tools changed"
    if seen.get("tool_choice") != expected["tool_choice"]:
        return "tool choice changed"
    if seen.get("model") not in (None, expected["model"]):
        return "model changed"
    return None


async def guard_openai_call(
    settings: Settings,
    call_id: str,
    expected: dict[str, Any],
    *,
    max_seconds: float = MAX_CALL_SECONDS,
    connect: Any = None,
    hang_up: Any = None,
) -> str:
    """Watch one call until it ends, then make sure it has ended: on a changed setup, past its
    time, when it cannot be watched, when the watching connection closes, and when this task is
    cancelled (the service stopping), the call is hung up. Returns why watching stopped."""
    connect = connect or _open_openai_ws
    end = hang_up or openai_hang_up
    reason = "watch closed"
    try:
        async with asyncio.timeout(max_seconds):
            async with connect(f"{OPENAI_REALTIME}?call_id={call_id}", additional_headers={"Authorization": f"Bearer {settings.openai_api_key}"}) as socket:
                async for raw in socket:
                    try:
                        event = json.loads(raw)
                    except (TypeError, ValueError):
                        continue
                    if isinstance(event, dict) and event.get("type") in ("session.created", "session.updated"):
                        found = changed_setup(expected, event.get("session") or {})
                        if found:
                            reason = found
                            break
    except asyncio.CancelledError:
        await asyncio.shield(end(settings, call_id))
        raise
    except TimeoutError:
        reason = "too long"
    except Exception as error:  # noqa: BLE001 - a call nobody watches is not left running
        reason = f"watch failed: {type(error).__name__}"
    log.info("openai call %s: %s; hanging up", call_id, reason)
    await end(settings, call_id)
    return reason


async def openai_hang_up(settings: Settings, call_id: str, *, attempts: int = 3, transport: httpx.AsyncBaseTransport | None = None, pause: float = 1.0) -> bool:
    """End a call. True once OpenAI says it ended or was already over (404); a server error or a
    failed request is tried again, up to `attempts` times."""
    for attempt in range(attempts):
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False, transport=transport) as client:
                response = await client.post(f"{OPENAI_CALLS}/{call_id}/hangup", headers={"Authorization": f"Bearer {settings.openai_api_key}"})
        except httpx.HTTPError as error:
            problem = type(error).__name__
        else:
            if response.status_code < 300 or response.status_code == 404:
                return True
            problem = f"HTTP {response.status_code}"
            if response.status_code < 500 and response.status_code != 429:
                break  # a refusal that will not change by asking again
        if attempt + 1 < attempts:
            await asyncio.sleep(pause * (2**attempt))
    log.error("openai hang-up of %s failed: %s", call_id, problem)
    return False


def _optional_str(payload: dict[str, Any], key: str) -> bool:
    value = payload.get(key)
    return value is None or isinstance(value, str)


def parse_studio_notice_request(raw: str) -> tuple[str | None, str | None] | None:
    """Parse a Studio-only `studio.say` notice trigger, or return None if `raw` is not one.

    Raises ValueError when `raw` claims `type == "studio.say"` with invalid/disallowed fields.
    """
    if len(raw.encode("utf-8")) > MAX_WS_CLIENT_FRAME_BYTES:
        return None
    try:
        event = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(event, dict) or event.get("type") != "studio.say":
        return None
    keys = set(event)
    if keys == {"type", "notice_id"}:
        notice_id = event.get("notice_id")
        if isinstance(notice_id, str) and 1 <= len(notice_id) <= 128:
            return (notice_id, None)
        raise ValueError("invalid notice_id")
    if keys == {"type", "code"}:
        code = event.get("code")
        if isinstance(code, str) and code in TRUSTED_NOTICE_CODES:
            return (None, code)
        raise ValueError("unknown notice code")
    raise ValueError("unexpected field in studio.say")


def validate_openai_client_event(raw: str) -> str | None:
    """Return None if `raw` is on the strict client-to-OpenAI WS allowlist, else the violation.

    Clients may never send `session.update`, `conversation.item.create` with `type=message`
    (including `role=system`), or `response.create` overrides (`instructions`/`tools`/`voice`).
    """
    if len(raw.encode("utf-8")) > MAX_WS_CLIENT_FRAME_BYTES:
        return "frame too large"
    try:
        event = json.loads(raw)
    except ValueError:
        return "invalid json"
    if not isinstance(event, dict):
        return "event must be an object"
    event_type = event.get("type")
    if not isinstance(event_type, str) or not event_type:
        return "missing event type"
    if not _optional_str(event, "event_id"):
        return "invalid event_id"

    if event_type == "input_audio_buffer.append":
        if not set(event).issubset({"type", "audio", "event_id"}):
            return "unexpected field in input_audio_buffer.append"
        audio = event.get("audio")
        if not isinstance(audio, str) or not audio:
            return "missing audio payload"
        return None

    if event_type in ("input_audio_buffer.commit", "input_audio_buffer.clear"):
        if not set(event).issubset({"type", "event_id"}):
            return f"unexpected field in {event_type}"
        return None

    if event_type == "response.cancel":
        if not set(event).issubset({"type", "response_id", "event_id"}):
            return "unexpected field in response.cancel"
        if not _optional_str(event, "response_id"):
            return "invalid response_id"
        return None

    if event_type == "conversation.item.create":
        if not set(event).issubset({"type", "item", "previous_item_id", "event_id"}):
            return "unexpected field in conversation.item.create"
        if not _optional_str(event, "previous_item_id"):
            return "invalid previous_item_id"
        item = event.get("item")
        if not isinstance(item, dict):
            return "missing item"
        if not _optional_str(item, "id"):
            return "invalid item id"
        if item.get("type") != "function_call_output":
            return f"disallowed item type: {item.get('type')!r}"
        if not set(item).issubset({"type", "call_id", "output", "id"}):
            return "unexpected field in function_call_output"
        if not isinstance(item.get("call_id"), str) or not item["call_id"]:
            return "missing call_id"
        if not isinstance(item.get("output"), str):
            return "missing output"
        return None

    if event_type == "conversation.item.truncate":
        if not set(event).issubset({"type", "item_id", "content_index", "audio_end_ms", "event_id"}):
            return "unexpected field in conversation.item.truncate"
        item_id = event.get("item_id")
        if not isinstance(item_id, str) or not (1 <= len(item_id) <= 128) or item_id.strip() != item_id:
            return "invalid item_id"
        content_index = event.get("content_index")
        if isinstance(content_index, bool) or not isinstance(content_index, int) or not (0 <= content_index <= 16):
            return "invalid content_index"
        audio_end_ms = event.get("audio_end_ms")
        max_audio_ms = max(MAX_CALL_SECONDS, 3600) * 1000
        if isinstance(audio_end_ms, bool) or not isinstance(audio_end_ms, int) or not (0 <= audio_end_ms <= max_audio_ms):
            return "invalid audio_end_ms"
        return None

    if event_type == "response.create":
        if not set(event).issubset({"type", "event_id"}):
            return "disallowed response.create override"
        return None

    return f"disallowed event type: {event_type}"


#: Safe Studio-authored upstream error mappings; raw provider error text is never relayed to clients.
_UPSTREAM_SETUP_ERRORS: dict[str, tuple[str, str]] = {
    "invalid_api_key": ("authentication_error", "OpenAI voice authentication failed"),
    "authentication_error": ("authentication_error", "OpenAI voice authentication failed"),
    "session_expired": ("session_expired", "OpenAI voice session expired"),
}
_UPSTREAM_RUNTIME_ERRORS: dict[str, tuple[str, str]] = {
    "conversation_already_has_active_response": (
        "conversation_already_has_active_response",
        "A voice response is already in progress",
    ),
    "session_expired": ("session_expired", "OpenAI voice session expired"),
    "invalid_api_key": ("authentication_error", "OpenAI voice authentication failed"),
    "authentication_error": ("authentication_error", "OpenAI voice authentication failed"),
    "rate_limit_exceeded": ("rate_limit_exceeded", "OpenAI voice rate limit reached"),
}


def sanitize_upstream_error(event: dict[str, Any], *, before_ready: bool) -> dict[str, Any]:
    """Translate an upstream OpenAI `error` event into a controlled Studio error frame.

    Never copies provider `message`, `param`, or unrecognized `code` strings so secrets or
    internal upstream details cannot cross the relay boundary to the app.
    """
    err_obj = event.get("error")
    raw_code = err_obj.get("code") if isinstance(err_obj, dict) else None
    code_key = raw_code if isinstance(raw_code, str) else ""
    if before_ready:
        safe_code, safe_message = _UPSTREAM_SETUP_ERRORS.get(
            code_key,
            ("session_setup_failed", "OpenAI rejected the voice session setup"),
        )
    else:
        safe_code, safe_message = _UPSTREAM_RUNTIME_ERRORS.get(
            code_key,
            ("upstream_error", "OpenAI voice error"),
        )
    return {"type": "error", "error": {"code": safe_code, "message": safe_message}}


async def _close_upstream(upstream: Any) -> None:
    close = getattr(upstream, "close", None)
    if callable(close):
        with suppress(Exception):
            result = close()
            if asyncio.iscoroutine(result):
                await result


async def relay_openai_ws(
    settings: Settings,
    client_ws: Any,
    setup: dict[str, Any],
    *,
    consume_notice: Any = None,
    max_seconds: float = MAX_CALL_SECONDS,
    connect: Any = None,
    upstream_url_override: str | None = None,
) -> str:
    """Relay one OpenAI Realtime WebSocket call between a verified client and OpenAI.

    Studio owns the API key, sends `openai_session()` once on connect, and authors every
    `role=system` notice via `studio.say` (`notice_id` or fixed `code`). Every other client event
    must pass `validate_openai_client_event`; anything disallowed closes both sockets immediately
    without forwarding. Handshake and relay share `max_seconds` and cancel immediately on client
    disconnect or server shutdown, closing the paid upstream connection synchronously.
    """
    if not settings.openai_api_key:
        with suppress(Exception):
            await client_ws.close(code=1011, reason="OpenAI voice is not configured")
        return "not configured"

    connect_fn = connect or _open_openai_ws
    upstream_url = (
        upstream_url_override
        if upstream_url_override is not None
        else f"{OPENAI_REALTIME}?model={quote(settings.openai_realtime_model, safe='')}"
    )
    headers = {"Authorization": f"Bearer {settings.openai_api_key}"}

    ws_setup = {key: value for key, value in setup.items() if key != "model"}
    reason = "closed"
    close_code = 1000
    close_reason = ""
    client_disconnected = False
    session_ready = False
    handshake_aborted = False

    upstream_cm: Any = None
    upstream: Any = None
    connect_task: asyncio.Task[Any] | None = None
    early_client_task: asyncio.Task[dict[str, Any]] | None = None
    client_task: asyncio.Task[tuple[str, int, str, bool]] | None = None
    upstream_task: asyncio.Task[tuple[str, int, str, bool]] | None = None

    def classify_client_message(
        message: dict[str, Any], *, disconnecting_reason: str = "client closed"
    ) -> tuple[tuple[str, int, str, bool] | None, str | None, tuple[str | None, str | None] | None]:
        msg_type = message.get("type")
        if msg_type == "websocket.disconnect":
            return ((disconnecting_reason, 1000, "", True), None, None)
        if msg_type != "websocket.receive":
            return (None, None, None)
        if message.get("bytes") is not None:
            return (("disallowed binary frame", 1008, "disallowed event", False), None, None)
        text = message.get("text")
        if not isinstance(text, str):
            return (("disallowed frame", 1008, "disallowed event", False), None, None)
        try:
            notice_req = parse_studio_notice_request(text)
        except ValueError as error:
            return ((f"disallowed event: {error}", 1008, "disallowed event", False), None, None)
        if notice_req is not None:
            return (None, text, notice_req)
        violation = validate_openai_client_event(text)
        if violation is not None:
            return ((f"disallowed event: {violation}", 1008, "disallowed event", False), None, None)
        event = json.loads(text)
        if event["type"] == "response.create":
            # The native client requests a reply after a tool output. Speech detection
            # creates user-turn replies separately using the session's tool settings.
            event["response"] = {"tool_choice": "none"}
            text = json.dumps(event)
        return (None, text, None)

    async def handle_client_message(message: dict[str, Any]) -> tuple[str, int, str, bool] | None:
        outcome, text, notice_req = classify_client_message(message)
        if outcome is not None:
            return outcome
        if text is None or not session_ready:
            # Never forward client events or consume one-time notices before session.updated.
            return None
        if notice_req is not None:
            notice_id, code = notice_req
            trusted_text: str | None
            if notice_id is not None:
                trusted_text = consume_notice(notice_id) if callable(consume_notice) else None
            else:
                trusted_text = TRUSTED_NOTICE_CODES.get(code or "")
            if not trusted_text:
                return ("disallowed event: unknown notice", 1008, "disallowed event", False)
            await upstream.send(
                json.dumps(
                    {
                        "type": "conversation.item.create",
                        "item": {
                            "type": "message",
                            "role": "system",
                            "content": [{"type": "input_text", "text": trusted_text}],
                        },
                    }
                )
            )
            await upstream.send(
                json.dumps({"type": "response.create", "response": {"tool_choice": "none"}})
            )
            return None
        await upstream.send(text)
        return None

    async def pump_client() -> tuple[str, int, str, bool]:
        while True:
            message = await client_ws.receive()
            outcome = await handle_client_message(message)
            if outcome is not None:
                return outcome

    async def pump_upstream() -> tuple[str, int, str, bool]:
        nonlocal session_ready
        async for raw in upstream:
            text = raw.decode("utf-8", "replace") if isinstance(raw, (bytes, bytearray)) else str(raw)
            try:
                event = json.loads(text)
            except ValueError:
                event = None
            if isinstance(event, dict):
                event_type = event.get("type")
                if event_type == "session.updated":
                    found = changed_setup(setup, event.get("session") or {})
                    if found:
                        return (f"upstream setup drifted: {found}", 1008, "session setup changed", False)
                    session_ready = True
                elif event_type == "error":
                    sanitized = json.dumps(
                        sanitize_upstream_error(event, before_ready=not session_ready)
                    )
                    await client_ws.send_text(sanitized)
                    if not session_ready:
                        return ("upstream setup rejected", 1011, "OpenAI rejected session setup", False)
                    continue
            await client_ws.send_text(text)
        if not session_ready:
            return ("upstream closed before session ready", 1011, "OpenAI closed before ready", False)
        return ("upstream closed", 1000, "", False)

    async def cleanup_upstream() -> None:
        nonlocal upstream
        if connect_task is not None and not connect_task.done():
            connect_task.cancel()
        if connect_task is not None:
            with suppress(BaseException):
                maybe_socket = await connect_task
                if upstream is None and maybe_socket is not None:
                    upstream = maybe_socket
        if upstream is not None:
            await _close_upstream(upstream)
            upstream = None
        if upstream_cm is not None:
            with suppress(Exception):
                await upstream_cm.__aexit__(None, None, None)

    try:
        async with asyncio.timeout(max_seconds):
            upstream_cm = connect_fn(upstream_url, additional_headers=headers)
            connect_task = asyncio.create_task(upstream_cm.__aenter__())
            while True:
                early_client_task = asyncio.create_task(client_ws.receive())
                done, _pending = await asyncio.wait(
                    {connect_task, early_client_task}, return_when=asyncio.FIRST_COMPLETED
                )
                if connect_task in done:
                    upstream = connect_task.result()
                    if early_client_task not in done:
                        early_client_task.cancel()
                        with suppress(asyncio.CancelledError):
                            await early_client_task
                    else:
                        early_outcome, _, _ = classify_client_message(
                            early_client_task.result(),
                            disconnecting_reason="client closed during handshake",
                        )
                        if early_outcome is not None:
                            reason, close_code, close_reason, client_disconnected = early_outcome
                            handshake_aborted = True
                    early_client_task = None
                    break
                early_msg = early_client_task.result()
                early_client_task = None
                early_outcome, _, _ = classify_client_message(
                    early_msg,
                    disconnecting_reason="client closed during handshake",
                )
                if early_outcome is not None:
                    reason, close_code, close_reason, client_disconnected = early_outcome
                    handshake_aborted = True
                    break

            if upstream is not None and not handshake_aborted:
                await upstream.send(json.dumps({"type": "session.update", "session": ws_setup}))
                client_task = asyncio.create_task(pump_client())
                upstream_task = asyncio.create_task(pump_upstream())
                done, pending = await asyncio.wait(
                    {client_task, upstream_task}, return_when=asyncio.FIRST_COMPLETED
                )
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
                finished = next(iter(done))
                reason, close_code, close_reason, client_disconnected = finished.result()
    except asyncio.CancelledError:
        for running in (early_client_task, client_task, upstream_task):
            if running is not None and not running.done():
                running.cancel()
        await asyncio.gather(
            *(t for t in (early_client_task, client_task, upstream_task) if t is not None),
            return_exceptions=True,
        )
        await asyncio.shield(cleanup_upstream())
        with suppress(Exception):
            await client_ws.close(code=1001, reason="server shutting down")
        raise
    except TimeoutError:
        reason = "too long"
        close_code = 1000
        close_reason = "call reached time limit"
    except Exception as error:  # noqa: BLE001 - never log raw error details that may hold headers
        if upstream is None:
            log.warning("openai ws connect failed: %s", type(error).__name__)
            reason = f"connect failed: {type(error).__name__}"
            close_code = 1011
            close_reason = "OpenAI could not be reached"
        else:
            reason = f"relay failed: {type(error).__name__}"
            close_code = 1011
            close_reason = "OpenAI relay error"
    finally:
        for running in (early_client_task, client_task, upstream_task):
            if running is not None and not running.done():
                running.cancel()
        await asyncio.gather(
            *(t for t in (early_client_task, client_task, upstream_task) if t is not None),
            return_exceptions=True,
        )
        await cleanup_upstream()

    log.info("openai ws relay ended: %s", reason)
    if not client_disconnected:
        with suppress(Exception):
            await client_ws.close(code=close_code, reason=close_reason)
    return reason


def _gemini_token_sync(settings: Settings, resume: str | None = None, profile: Profile | None = None) -> dict[str, Any]:
    from google import genai  # imported lazily: only the Gemini path needs it

    if not settings.gemini_api_key:
        raise TokenError("Gemini voice is not configured")
    client = genai.Client(api_key=settings.gemini_api_key, http_options={"api_version": "v1alpha"})
    now = datetime.now(UTC)
    declarations = [
        {"name": "ask_agent", "description": ASK_AGENT_DESCRIPTION, "parameters": ASK_AGENT_PARAMS, "behavior": "NON_BLOCKING"},
        {"name": "set_ui_value", "description": SET_UI_VALUE_DESCRIPTION, "parameters": SET_UI_VALUE_PARAMS, "behavior": "NON_BLOCKING"},
    ]
    config: dict[str, Any] = {
        "response_modalities": ["AUDIO"],
        "system_instruction": VOICE_INSTRUCTIONS + (voice_addendum(profile) if profile else ""),
        "tools": [{"function_declarations": declarations}],
        "input_audio_transcription": {},
        "output_audio_transcription": {},
        "session_resumption": {"handle": resume} if resume else {},
        "context_window_compression": {"sliding_window": {}},
        "speech_config": {"voice_config": {"prebuilt_voice_config": {"voice_name": settings.voice_name_gemini}}},
    }
    # No `lock_additional_fields`: the whole setup comes from this token and the browser's own
    # setup message is ignored. A connection lasts about ten minutes; after `expire_time` Gemini
    # rejects its messages, so one token never carries more than a quarter of an hour.
    token = client.auth_tokens.create(
        config={
            "uses": 1,
            "expire_time": now + timedelta(minutes=15),
            "new_session_expire_time": now + timedelta(minutes=1),
            "live_connect_constraints": {"model": settings.gemini_live_model, "config": config},
            "http_options": {"api_version": "v1alpha"},
        }
    )
    return {
        "provider": "gemini",
        "token": token.name,
        "model": settings.gemini_live_model,
        "expires_at": (now + timedelta(minutes=15)).isoformat(),
    }


async def gemini_token(settings: Settings, resume: str | None = None, profile: Profile | None = None) -> dict[str, Any]:
    """A new token per connection; a resumption handle only works when it is locked into the token."""
    try:
        return await asyncio.to_thread(_gemini_token_sync, settings, resume, profile)
    except TokenError:
        raise
    except Exception as error:  # noqa: BLE001 - the details go to the log, not to the browser
        log.warning("gemini token failed: %s %s", type(error).__name__, getattr(error, "code", ""))
        raise TokenError("Gemini refused the token") from error
