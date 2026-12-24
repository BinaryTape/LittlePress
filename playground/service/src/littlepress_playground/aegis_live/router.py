"""Aegis Live: talk to a realtime voice model, a text agent behind it decides, and Aegis programs
are written, checked and drawn live. One router, sessions in memory; the Playground mounts it at
/api/aegis/live behind the studio token."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
import json
import logging
import secrets
import time
from typing import Annotated, Any, Literal
import weakref

import anyio
import httpx
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from starlette.types import Receive, Scope, Send

from littlepress_playground.aegis_live.brain import Brain
from littlepress_playground.aegis_live.config import Settings, load_settings
from littlepress_playground.aegis_live import deepseek_voice
from littlepress_playground.aegis_live.generation import Generator
from littlepress_playground.aegis_live.program_service import ProgramService
from littlepress_playground.aegis_live.profiles import DEFAULT_ID, load_profiles
from littlepress_playground.local_keys import SelectedKeys
from littlepress_playground.aegis_live.session import Session, Sessions, TurnContext, detect_language
from littlepress_playground.aegis_live.voice_tokens import (
    MAX_CALL_SECONDS,
    TokenError,
    gemini_token,
    guard_openai_call,
    openai_call,
    openai_session,
    relay_openai_ws,
)

PREFIX = "/api/aegis/live"
log = logging.getLogger("uvicorn.error")
# Requests one session may have waiting at once; past that the page is told to wait.
MAX_PENDING_TURNS = 2
# Page events waiting for the agent; past that new ones are dropped (reactions are best effort).
MAX_PENDING_EVENTS = 4
MAX_EVENT_DATA = 4096
MAX_OFFER_SDP = 20_000
# How long the page has to start an OpenAI call after asking for it.
OFFER_SECONDS = 60
# DeepSeek voice tickets that were replaced by a newer call or ran out of time, remembered so their
# requests are told why (403, 429) instead of "unknown session" (404); the oldest go first.
MAX_RETIRED_TICKETS = 256
SessionId = Annotated[str, Field(max_length=32)]


# How much the model thinks before writing a screen: sent as `reasoning_effort` ("none" turns
# thinking off on DeepSeek and OpenAI); None keeps the chat endpoint's own setting.
Thinking = Literal["none", "low", "high"] | None


class NewSessionBody(BaseModel):
    profile: str = Field(default=DEFAULT_ID, max_length=64)
    search: bool = True
    local: bool = True
    language: str = Field(default="en", max_length=16)
    thinking: Thinking = None


class ThinkingBody(BaseModel):
    session: SessionId
    thinking: Thinking = None


class SourcesBody(BaseModel):
    session: SessionId
    local: bool | None = None
    web: bool | None = None


class KnowledgeBody(BaseModel):
    session: SessionId
    text: str = Field(default="", max_length=50_000)


class SearchBody(BaseModel):
    session: SessionId
    search: bool


@dataclass
class DeskCall:
    """One DeepSeek voice call: its session, when it started, and the front desk's conversation
    (chat messages with tool calls). The conversation belongs to the call, not the session, so a
    reply still under way for an old call can never write into a new one. The call refers to its
    session weakly, so a call nobody ended does not keep a forgotten session in memory; once the
    service forgets that session the call is over with it."""

    session_ref: weakref.ref[Session]
    started: float
    desk: list[dict[str, Any]] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def session(self, sessions: Sessions) -> Session | None:
        """The call's session while the service still has it; None once it is forgotten."""
        session = self.session_ref()
        if session is None or session.closed or sessions.peek(session.id) is not session:
            return None
        return session


class TokenBody(BaseModel):
    session: SessionId
    provider: str = Field(pattern="^(openai|gemini|deepseek)$")
    # Gemini session resumption handle from the previous connection; locked into the new token.
    resume: str | None = Field(default=None, max_length=2000)


class TurnBody(BaseModel):
    session: SessionId
    call_id: str = Field(default="", max_length=64)
    request: str = Field(min_length=1, max_length=2000)
    transcript: str = Field(default="", max_length=2000)
    # The page can run a program's three.js scenes and the person wants them.
    scene_scripts: bool = False


class ToolResult(BaseModel):
    id: str = Field(max_length=128)
    output: dict[str, Any] = Field(default_factory=dict)


class DeskReplyBody(BaseModel):
    """One step of a DeepSeek voice call: the user's words, a notice, or the tools' answers."""

    user: str | None = Field(default=None, max_length=2000)
    notice: str | None = Field(default=None, max_length=2000)
    # As many as the front desk ever hands out in one step (see `deepseek_voice.MAX_TOOL_CALLS`).
    results: list[ToolResult] | None = Field(default=None, max_length=deepseek_voice.MAX_TOOL_CALLS)


class SpeechBody(BaseModel):
    text: str = Field(min_length=1, max_length=deepseek_voice.MAX_SPEECH_CHARS)


class SpeechResponse(StreamingResponse):
    """Streams DeepSeek speech, and closes the upstream response however this one ends: done,
    failed, cancelled, or with the page gone before the first chunk was read."""

    def __init__(self, speech: deepseek_voice.Speech) -> None:
        super().__init__(speech, media_type="audio/L16;rate=24000;channels=1", headers={"Cache-Control": "no-store"})
        self.speech = speech

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.speech.aclose()


class UiEventBody(BaseModel):
    session: SessionId
    job_id: str = Field(default="", max_length=32)
    kind: str = Field(pattern="^(report|output|action|set)$")
    name: str = Field(default="", max_length=64)
    data: Any = None

    @field_validator("data")
    @classmethod
    def _small(cls, value: Any) -> Any:
        if len(json.dumps(value, ensure_ascii=False, default=str)) > MAX_EVENT_DATA:
            raise ValueError(f"data is larger than {MAX_EVENT_DATA} characters")
        return value


CALL_TOO_LONG = {"code": "call_too_long", "message": "This voice call has reached its time limit; start a new one."}
CALL_REPLACED = "This voice call has ended; start a new one."


def create_aegis_live_router(
    settings: Settings | None = None,
    brain: Brain | None = None,
    generator: Generator | None = None,
    *,
    prefix: str = PREFIX,
    sessions: Sessions | None = None,
    keys: SelectedKeys | None = None,
    programs: ProgramService | None = None,
) -> APIRouter:
    """`programs` writes the screens. `keys`, when given, are the keys the generation service has selected: on every request
    the assistant switches to them if they changed (a key saved in Settings, an edited `.env`).
    Without them, or while the generation service has no local key management, the keys this
    process started with stay."""
    settings = settings or load_settings()
    generator = generator or Generator(programs or ProgramService(), artifact_prefix=prefix)
    brain = brain or Brain(settings.primary, settings.fallback, search_api_key=settings.gemini_api_key)
    # DeepSeek voice calls by ticket.
    desk_calls: dict[str, DeskCall] = {}
    # Tickets of DeepSeek calls that ended without their session going: ticket -> (status, detail).
    retired: OrderedDict[str, tuple[int, Any]] = OrderedDict()
    if sessions is None:  # (an empty store is falsy)
        brain_forget = getattr(brain, "forget", None)

        def forgotten(session_id: str) -> None:
            if brain_forget is not None:
                brain_forget(session_id)
            # The calls of a forgotten session go with it (their tickets then get 404).
            for ticket, call in list(desk_calls.items()):
                owner = call.session_ref()
                if owner is None or owner.id == session_id:
                    del desk_calls[ticket]

        sessions = Sessions(on_forget=forgotten)
    tasks: set[asyncio.Task[Any]] = set()
    # OpenAI calls the page asked for and has not started yet: ticket -> (session id, deadline).
    offers: dict[str, tuple[str, float]] = {}
    # One connection pool for every DeepSeek voice request (speech, chat), closed on shutdown.
    voice_http: httpx.AsyncClient | None = None
    applied_revision: int | None = None

    async def follow_selected_keys() -> None:
        nonlocal settings, applied_revision
        found = await keys.read() if keys is not None else None
        if found is None or found.revision == applied_revision:
            return
        applied_revision = found.revision
        settings = load_settings(found.endpoint, managed=True)
        use_models = getattr(brain, "use_models", None)
        if use_models is not None:
            use_models(settings.primary, settings.fallback, search_api_key=settings.gemini_api_key)

    app = APIRouter(prefix=prefix, dependencies=[Depends(follow_selected_keys)])

    def voice_client() -> httpx.AsyncClient:
        nonlocal voice_http
        if voice_http is None or voice_http.is_closed:
            # Through the process's HTTP(S)_PROXY settings, as the text agent reaches the same
            # providers.
            voice_http = httpx.AsyncClient()
        return voice_http

    async def close_voice_client() -> None:
        nonlocal voice_http
        if voice_http is not None:
            await voice_http.aclose()
            voice_http = None

    app.add_event_handler("shutdown", close_voice_client)

    def retire(ticket: str, status: int, detail: Any) -> None:
        desk_calls.pop(ticket, None)
        retired[ticket] = (status, detail)
        while len(retired) > MAX_RETIRED_TICKETS:
            retired.popitem(last=False)

    def sweep_desk_calls(now: float) -> None:
        """Drop DeepSeek calls whose session the service has forgotten (their tickets are then
        unknown: 404) and calls past their time (429)."""
        for ticket, found in list(desk_calls.items()):
            if found.session(sessions) is None:
                desk_calls.pop(ticket, None)  # (forgetting it may have dropped it already)
            elif now - found.started > MAX_CALL_SECONDS:
                retire(ticket, 429, CALL_TOO_LONG)

    def session_or_404(session_id: str) -> Session:
        session = sessions.get(session_id)
        if session is None:
            raise HTTPException(status_code=404, detail="unknown session")
        return session

    def busy(message: str) -> HTTPException:
        return HTTPException(status_code=429, detail={"code": "busy", "message": message})

    def context(session: Session) -> TurnContext:
        return TurnContext(session=session, _start_ui=generator.start)

    def background(coro: Any) -> None:
        task = asyncio.create_task(coro)
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    @app.get("/profiles")
    async def profiles(lang: str = "en") -> dict[str, Any]:
        return {"default": DEFAULT_ID, "profiles": [profile.summary(lang) for profile in load_profiles().values()]}

    @app.post("/session")
    async def new_session(body: NewSessionBody | None = None) -> dict[str, Any]:
        found = load_profiles()  # read again on every session, so edited files apply on reload
        wanted = (body.profile if body else DEFAULT_ID) or DEFAULT_ID
        if wanted not in found:
            raise HTTPException(status_code=404, detail=f"unknown profile {wanted!r}")
        session = sessions.create(found[wanted])
        session.search = body.search if body else True
        session.local = body.local if body else True
        session.thinking = body.thinking if body else None
        lang = (body.language if body else "en") or "en"
        session.local_text = session.profile.default_local_text(lang)
        session.local_customized = False
        return {"session": session.id, "profile": session.profile.id, "search": session.search, "local": session.local, "thinking": session.thinking}

    @app.post("/session/thinking")
    async def set_thinking(body: ThinkingBody) -> dict[str, Any]:
        """The page's thinking choice; applies to screens started from now on."""
        session = session_or_404(body.session)
        session.thinking = body.thinking
        return {"session": session.id, "thinking": session.thinking}

    @app.post("/session/sources")
    async def set_sources(body: SourcesBody) -> dict[str, Any]:
        """The page's knowledge-source switches; apply from the next turn."""
        session = session_or_404(body.session)
        if body.local is not None:
            session.local = body.local
        if body.web is not None:
            session.search = body.web
        return {"session": session.id, "local": session.local, "web": session.search}

    @app.get("/session/knowledge")
    async def get_knowledge(session: str) -> dict[str, Any]:
        current = session_or_404(session)
        return {"session": current.id, "text": current.local_text}

    @app.post("/session/knowledge")
    async def set_knowledge(body: KnowledgeBody) -> dict[str, Any]:
        """Replace this session's local knowledge base with the text from the page."""
        from littlepress_playground.aegis_live.local_knowledge import paragraphs

        session = session_or_404(body.session)
        session.local_text = body.text
        session.local_customized = True
        return {"session": session.id, "paragraphs": len(paragraphs(body.text))}

    @app.post("/session/search")
    async def set_search(body: SearchBody) -> dict[str, Any]:
        """The page's web-search switch; applies from the next turn."""
        session = session_or_404(body.session)
        session.search = body.search
        return {"session": session.id, "search": session.search}

    @app.post("/voice-token")
    async def voice_token(body: TokenBody) -> dict[str, Any]:
        """What the page needs to start a voice call. A Gemini reconnect inside a call (with
        `resume`) works only within the call's time; OpenAI gets a one-time ticket for
        /openai/call, never a provider token."""
        session = session_or_404(body.session)
        resuming = body.provider == "gemini" and bool(body.resume)
        if resuming and time.time() - session.call_started > MAX_CALL_SECONDS:
            raise HTTPException(status_code=429, detail=CALL_TOO_LONG)
        if body.provider == "deepseek":
            # Speech uses its own DeepSeek key. Replies use the configured chat model.
            if not settings.deepseek_api_key:
                raise HTTPException(status_code=502, detail="DeepSeek voice is not configured")
            if settings.primary is None and settings.fallback is None:
                raise HTTPException(
                    status_code=502,
                    detail="DeepSeek voice requires a chat model. Set LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL.",
                )
            now = time.time()
            sweep_desk_calls(now)
            # This session's earlier call ends: a new call starts a new conversation; the old
            # call's, and any reply still under way for it, are left behind with its ticket.
            for earlier in [key for key, call in desk_calls.items() if call.session_ref() is session]:
                retire(earlier, 403, CALL_REPLACED)
            ticket = secrets.token_urlsafe(24)
            desk_calls[ticket] = DeskCall(weakref.ref(session), now)
            session.call_started = now
            return {"provider": "deepseek", "token": ticket, "model": settings.voice_name_deepseek, "endpoint": f"{prefix}/deepseek"}
        if body.provider == "openai":
            if not settings.openai_api_key:
                raise HTTPException(status_code=502, detail="OpenAI voice is not configured")
            now = time.time()
            for stale in [key for key, (_, deadline) in offers.items() if deadline < now]:
                del offers[stale]
            ticket = secrets.token_urlsafe(24)
            offers[ticket] = (session.id, now + OFFER_SECONDS)
            session.call_started = now
            return {
                "provider": "openai",
                "token": ticket,
                "model": settings.openai_realtime_model,
                "endpoint": f"{prefix}/openai/call?session={session.id}",
                "ws_endpoint": f"{prefix}/openai/ws?session={session.id}",
            }
        try:
            token = await gemini_token(settings, body.resume, session.profile)
        except TokenError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        if not resuming:
            session.call_started = time.time()
        return token

    @app.post("/openai/call")
    async def openai_start(session: str, request: Request) -> Response:
        """The page's WebRTC offer for OpenAI, with the ticket from /voice-token. The server opens
        the call with its own key and the session's setup, and watches it until it ends."""
        current = session_or_404(session)
        ticket = request.headers.get("x-aegis-call-ticket", "").strip()
        offer = offers.pop(ticket, None)
        if offer is None or offer[0] != current.id or offer[1] < time.time():
            raise HTTPException(status_code=403, detail="ask for a voice token first")
        sdp = (await request.body()).decode("utf-8", "replace")
        if not sdp.strip() or len(sdp) > MAX_OFFER_SDP:
            raise HTTPException(status_code=400, detail="expected a WebRTC offer")
        setup = openai_session(settings, current.profile)
        try:
            answer, call_id = await openai_call(settings, setup, sdp)
        except TokenError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        background(guard_openai_call(settings, call_id, setup))
        return Response(content=answer, media_type="application/sdp", status_code=201)

    @app.websocket("/openai/ws")
    async def openai_ws(websocket: WebSocket, session: str = "") -> None:
        """WebSocket relay for native clients without WebRTC, sharing the one-time ticket pool."""
        current = sessions.get(session)
        if current is None:
            await websocket.close(code=1008, reason="unknown session")
            return
        ticket = websocket.headers.get("x-aegis-call-ticket", "").strip()
        offer = offers.pop(ticket, None)
        if offer is None or offer[0] != current.id or offer[1] < time.time():
            await websocket.close(code=1008, reason="ask for a voice token first")
            return
        if not settings.openai_api_key:
            await websocket.close(code=1011, reason="OpenAI voice is not configured")
            return
        await websocket.accept()
        setup = openai_session(settings, current.profile)
        await relay_openai_ws(
            settings,
            websocket,
            setup,
            consume_notice=current.pop_notice,
        )

    async def desk_call(request: Request) -> tuple[DeskCall, Session]:
        """A DeepSeek voice call and its session, by the ticket /voice-token gave (in the call
        ticket header, as the OpenAI offer has it, since `Authorization` carries the studio
        token), and only while the call is within its time and the service still has its
        session. A call replaced by a newer one is refused with 403 and one past its time with
        429; a ticket whose session the service has forgotten (or never had, as after a restart)
        gets 404, as every other request for that session does, so the page starts a new one."""
        ticket = request.headers.get("x-aegis-call-ticket", "").strip()
        if not ticket:
            raise HTTPException(status_code=403, detail="ask for a voice token first")
        sweep_desk_calls(time.time())
        found = desk_calls.get(ticket)
        session = found.session(sessions) if found is not None else None
        if found is None or session is None:
            ended = retired.get(ticket)
            if ended is not None:
                raise HTTPException(status_code=ended[0], detail=ended[1])
            raise HTTPException(status_code=404, detail="unknown session")
        sessions.get(session.id)  # in use: not idle
        return found, session

    @app.post("/deepseek/hear")
    async def deepseek_hear(request: Request) -> dict[str, str]:
        """One recorded utterance (WAV) as text. A body past `MAX_AUDIO_BYTES` is refused (413)
        by its Content-Length, or once that much has arrived, without reading the rest."""
        await desk_call(request)
        too_large = HTTPException(status_code=413, detail="the utterance is too long")
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > deepseek_voice.MAX_AUDIO_BYTES:
            raise too_large
        audio = bytearray()
        async for chunk in request.stream():
            audio += chunk
            if len(audio) > deepseek_voice.MAX_AUDIO_BYTES:
                raise too_large
        if not audio:
            raise HTTPException(status_code=400, detail="expected one WAV utterance")
        try:
            return {"text": await deepseek_voice.transcribe(settings, bytes(audio), client=voice_client())}
        except deepseek_voice.VoiceError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error

    @app.post("/deepseek/reply")
    async def deepseek_reply(body: DeskReplyBody, request: Request) -> dict[str, Any]:
        """The front desk's next words and tool calls."""
        call, session = await desk_call(request)
        try:
            async with call.lock:
                return await deepseek_voice.reply(
                    settings, call.desk, session.profile, user=body.user, notice=body.notice,
                    results=[item.model_dump() for item in body.results] if body.results is not None else None,
                    client=voice_client(),
                )
        except deepseek_voice.VoiceError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error

    @app.post("/deepseek/speech")
    async def deepseek_speech(body: SpeechBody, request: Request) -> SpeechResponse:
        """`text` read aloud as 24 kHz 16-bit mono PCM, streamed while it is made."""
        await desk_call(request)
        try:
            speech = await deepseek_voice.speak(settings, body.text, client=voice_client())
        except deepseek_voice.VoiceError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        return SpeechResponse(speech)

    @app.post("/turn")
    async def turn(body: TurnBody) -> dict[str, str]:
        session = session_or_404(body.session)
        if session.pending_turns >= MAX_PENDING_TURNS:
            raise busy("The previous request is still being answered.")
        job_id = secrets.token_urlsafe(9)
        session.pending_turns += 1

        async def run() -> None:
            # Under the lock, so a second request cannot land in the history while the agent is
            # still answering this one (the agent edits the latest user message in place).
            try:
                async with session.lock:
                    session.remember("user", body.request)
                    session.language = detect_language(body.transcript or body.request)
                    session.last_words = body.transcript or body.request
                    session.scene_scripts = body.scene_scripts
                    try:
                        await brain.turn(context(session), body.request, transcript=body.transcript)
                    except Exception as error:  # noqa: BLE001 - the voice model must hear something
                        log.warning("aegis live turn %s failed: %s", job_id, type(error).__name__)
                        await session.emit({"type": "say", "text": "[Agent] Something went wrong in this step. Tell the user briefly.", "job_id": job_id})
                        # The agent's answer to this request: it ends the page's wait (a page
                        # without voice hears nothing of the notice above).
                        failed = "这一步出错了，请再说一次。" if session.language == "zh" else "Something went wrong in this step. Please ask again."
                        await session.emit({"type": "transcript", "role": "agent", "text": failed})
            finally:
                session.pending_turns -= 1

        background(run())
        return {"job_id": job_id}

    @app.post("/ui-event", status_code=204)
    async def ui_event(body: UiEventBody) -> Response:
        session = session_or_404(body.session)
        if not body.job_id and body.kind == "set":
            return Response(status_code=204)
        if body.job_id not in session.artifacts:
            raise HTTPException(status_code=404, detail="unknown job")
        if body.kind == "set":
            # A value set on a program: free, but only for the program's own inputs, and only the
            # latest value per input waits for the agent (a dragged slider sends many).
            if body.name not in session.input_names(body.job_id):
                return Response(status_code=204)
            first = not session.pending_sets
            session.pending_sets[(body.job_id, body.name)] = body.data
            session.set_value(body.job_id, body.name, body.data)
            if first:
                background(record_sets(session))
            return Response(status_code=204)
        if session.pending_events >= MAX_PENDING_EVENTS:
            return Response(status_code=204)
        event = body.model_dump()
        session.pending_events += 1

        async def run() -> None:
            try:
                async with session.lock:
                    session.remember("ui", f"{body.kind} {body.name}: {json.dumps(body.data, ensure_ascii=False, default=str)}"[:500])
                    await brain.ui_event(context(session), event)
            finally:
                session.pending_events -= 1

        background(run())
        return Response(status_code=204)

    async def record_sets(session: Session) -> None:
        async with session.lock:
            waiting = list(session.pending_sets.items())
            session.pending_sets.clear()
            for (job_id, name), data in waiting:
                text = json.dumps(data, ensure_ascii=False, default=str)[:200]
                session.remember("ui", f"set {name}: {text}", key=f"set:{job_id}:{name}")
                await brain.ui_event(context(session), {"session": session.id, "job_id": job_id, "kind": "set", "name": name, "data": data})

    @app.get("/events")
    async def events(session: str) -> StreamingResponse:
        current = session_or_404(session)
        return StreamingResponse(
            current.stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
        )

    @app.get("/artifacts/{job_id}")
    async def artifact(job_id: str, session: str) -> JSONResponse:
        current = session_or_404(session)
        found = current.artifacts.get(job_id)
        if found is None:
            raise HTTPException(status_code=404, detail="unknown job")
        return JSONResponse({"program": found.program, "sha256": found.sha256, "host_meta": found.host_meta, "runtime": found.runtime, "scene_scripts": found.scene_scripts})

    return app


def create_standalone_app(**kwargs: Any) -> FastAPI:
    """The router alone at /api, without the studio token check: for tests."""
    app = FastAPI(title="LittlePress Aegis Live (test)")
    app.include_router(create_aegis_live_router(prefix="/api", **kwargs))
    return app
