"""Sessions: who is talking, what happened, and the event stream to the browser."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
import json
import math
import secrets
import time
from typing import Any

from littlepress_playground.aegis_live.profiles import Profile

Event = dict[str, Any]

# What one session keeps. The agent reads only the latest items; the rest bounds memory, since
# every page event and every turn adds to a session that lives for hours.
MAX_STORED_HISTORY = 120
MAX_HISTORY_CHARS = 2000
MAX_PROGRAMS = 20
MAX_PENDING_NOTICES = 32
# Open event streams per session (a page that reconnects opens a new one before the old one
# notices it is gone) and events waiting in one stream before it counts as stuck.
MAX_STREAMS = 3
STREAM_QUEUE = 200


@dataclass
class Artifact:
    """A program ready to mount: compiled source, its digest and the host meta file."""

    job_id: str
    program: str
    sha256: str
    host_meta: dict[str, Any] | None
    # What the model wrote (its description and source), kept so a later request can change this
    # program instead of writing a new one; and which program it changed, as the how-many-th version.
    spec: dict[str, Any] = field(default_factory=dict)
    source: str = ""
    base: str | None = None
    version: int = 1
    # When it was asked for, in its session: the screen on display is the latest asked for that is
    # ready, as on the page, not the latest to finish.
    seq: int = 0
    # The runtime the checker ran it on (`{id, version, manifest_sha256}`); the page loads the same
    # one. None for a checker that names none: the page then uses its default runtime.
    runtime: dict[str, str] | None = None
    # It has a scene of its own three.js code, which the page runs only when it is told so.
    scene_scripts: bool = False


MAX_VALUE_CHARS = 200


def fits_input(item: dict[str, Any], value: Any) -> bool:
    """Whether `value` is one the declared input `item` can hold."""
    kind = item.get("type")
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            return False
        return not ("min" in item and value < item["min"] or "max" in item and value > item["max"])
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "enum":
        return value in item.get("options", [])
    return isinstance(value, str) and len(value) <= MAX_VALUE_CHARS


@dataclass
class Session:
    id: str
    profile: Profile = field(default_factory=lambda: Profile(id="default", name="General"))
    created: float = field(default_factory=time.time)
    # Last time a request used it; idle sessions are forgotten first (see Sessions).
    used: float = field(default_factory=time.time)
    # Conversation as the text agent sees it: {"role": "user"|"assistant"|"ui", "content": str}.
    history: list[dict[str, str]] = field(default_factory=list)
    artifacts: dict[str, Artifact] = field(default_factory=dict)
    # Latest declared inputs per program, for the fast path and for the agent's context.
    inputs: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # Language of the user's latest request ("zh" or "en"); notes to the voice model name it.
    language: str = "en"
    # The user's own words in the latest turn (the raw transcription when spoken); the screen
    # generator reads them for an explicit wish about language.
    last_words: str = ""
    # How much the model thinks before writing a screen (`reasoning_effort`: "none", "low" or
    # "high"); None leaves it to the chat endpoint's own setting.
    thinking: str | None = None
    # Whether the page that sent the latest request runs scene scripts, so a screen may draw its 3D
    # with three.js. Off for a page that does not say (the Android and iOS demo apps have none).
    scene_scripts: bool = False
    # Whether the agent may look things up on the web; off means it answers from its own knowledge.
    search: bool = True
    # The customer's own documents for this session (the local knowledge base) and its switch.
    local_text: str = ""
    local: bool = True
    local_customized: bool = False
    # Values the page or the voice model set on a program, waiting for the agent to record them
    # (one per program and name, so a dragged slider is one entry, not hundreds).
    pending_sets: dict[tuple[str, str], Any] = field(default_factory=dict)
    # How many screens were asked for, and the number of each one still being built.
    next_seq: int = 0
    started_seq: dict[str, int] = field(default_factory=dict)
    # Turns and page events accepted but not yet handled; past a few, new ones are refused.
    pending_turns: int = 0
    pending_events: int = 0
    # When the current voice call started (0: none yet); a call's reconnects stop after its time.
    call_started: float = 0.0
    closed: bool = False
    # Open streams, oldest first.
    _subscribers: list[asyncio.Queue[Event | None]] = field(default_factory=list)
    # The last few events, for tests and debugging.
    _backlog: list[Event] = field(default_factory=list)
    # Server-authored "say" notices keyed by one-time opaque id, for OpenAI WS relay delivery.
    pending_notices: dict[str, str] = field(default_factory=dict)

    def remember(self, role: str, content: str, *, key: str | None = None) -> None:
        """Add to the conversation, keeping it bounded. An item with the same `key` as the last
        one replaces it (a value set again)."""
        item = {"role": role, "content": content[:MAX_HISTORY_CHARS]}
        if key is not None:
            item["key"] = key
            if self.history and self.history[-1].get("key") == key:
                self.history[-1] = item
                return
        self.history.append(item)
        if len(self.history) > MAX_STORED_HISTORY:
            del self.history[: len(self.history) - MAX_STORED_HISTORY]

    def keep_program(self, artifact: Artifact, inputs: list[dict[str, Any]]) -> None:
        """Keep a ready program and its inputs; the oldest go past MAX_PROGRAMS."""
        self.artifacts[artifact.job_id] = artifact
        self.inputs[artifact.job_id] = inputs
        for store in (self.artifacts, self.inputs):
            while len(store) > MAX_PROGRAMS:
                del store[next(iter(store))]

    def latest_program(self) -> Artifact | None:
        """The ready program asked for last: the one on screen unless it failed to run there."""
        if not self.artifacts:
            return None
        return max(enumerate(self.artifacts.values()), key=lambda pair: (pair[1].seq, pair[0]))[1]

    def set_value(self, job_id: str, name: str, value: Any) -> None:
        """Record a value the page or the voice model set, so a changed program starts from it.
        Only a value of the input's declared type and range is kept."""
        for item in self.inputs.get(job_id, ()):
            if item.get("name") == name and fits_input(item, value):
                item["value"] = value

    def input_names(self, job_id: str) -> set[str]:
        return {str(item.get("name")) for item in self.inputs.get(job_id, ()) if isinstance(item, dict)}

    async def emit(self, event: Event) -> None:
        """Send an event to every open stream. A stream too far behind is closed; the page
        reconnects."""
        if event.get("type") == "say" and isinstance(event.get("text"), str) and "notice_id" not in event:
            notice_id = secrets.token_urlsafe(12)
            self.pending_notices[notice_id] = event["text"]
            while len(self.pending_notices) > MAX_PENDING_NOTICES:
                del self.pending_notices[next(iter(self.pending_notices))]
            event = {**event, "notice_id": notice_id}
        self._backlog = [*self._backlog[-49:], event]
        for queue in list(self._subscribers):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                self._drop(queue)

    def pop_notice(self, notice_id: str) -> str | None:
        """Consume a Studio-authored `say` notice once, or return None if unknown/reused."""
        return self.pending_notices.pop(notice_id, None)

    def close(self) -> None:
        """The session is forgotten: end its streams."""
        self.closed = True
        for queue in list(self._subscribers):
            self._drop(queue)

    def _drop(self, queue: asyncio.Queue[Event | None]) -> None:
        if queue in self._subscribers:
            self._subscribers.remove(queue)
        try:
            queue.put_nowait(None)
        except asyncio.QueueFull:
            pass  # the stream sees it is no longer subscribed at its next wake-up

    async def stream(self) -> AsyncIterator[str]:
        queue: asyncio.Queue[Event | None] = asyncio.Queue(maxsize=STREAM_QUEUE)
        self._subscribers.append(queue)
        while len(self._subscribers) > MAX_STREAMS:
            self._drop(self._subscribers[0])
        try:
            yield ": connected\n\n"
            while not self.closed and queue in self._subscribers:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                if event is None:
                    break
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        finally:
            if queue in self._subscribers:
                self._subscribers.remove(queue)


def detect_language(text: str) -> str:
    """"zh" when the text is mostly Chinese, else "en". One Chinese character in an English
    sentence ("a flashcard for the character 月") does not make it Chinese; a Chinese sentence
    with a brand or a unit in it ("帮我设置 iPhone 的静音") still is."""
    chinese = sum(1 for char in text if "\u4e00" <= char <= "\u9fff")
    latin = sum(1 for char in text if char.isascii() and char.isalpha())
    return "zh" if chinese and chinese * 3 >= latin else "en"


class Sessions:
    """Sessions in memory. Each keeps its conversation, programs and documents, so the service
    forgets one idle for `idle_seconds` and the longest idle ones past `limit`. `on_forget` hears
    the id of every session forgotten, for state kept elsewhere."""

    def __init__(
        self,
        *,
        limit: int = 20,
        idle_seconds: float = 2 * 3600,
        now: Callable[[], float] = time.time,
        on_forget: Callable[[str], None] | None = None,
    ) -> None:
        self._sessions: dict[str, Session] = {}
        self._limit = limit
        self._idle = idle_seconds
        self._now = now
        self._on_forget = on_forget

    def create(self, profile: Profile | None = None) -> Session:
        self._prune(room_for=1)
        session = Session(id=secrets.token_urlsafe(12), created=self._now(), used=self._now())
        if profile is not None:
            session.profile = profile
        self._sessions[session.id] = session
        return session

    def get(self, session_id: str) -> Session | None:
        session = self._sessions.get(session_id)
        if session is None:
            return None
        if self._now() - session.used > self._idle:
            self._forget(session_id)
            return None
        session.used = self._now()
        return session

    def peek(self, session_id: str) -> Session | None:
        """The session while the service still has it, like `get`, but without counting the
        look as use, so checking on a session does not keep it from going idle."""
        session = self._sessions.get(session_id)
        if session is not None and self._now() - session.used > self._idle:
            self._forget(session_id)
            return None
        return session

    def __len__(self) -> int:
        return len(self._sessions)

    def _forget(self, session_id: str) -> None:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return
        session.close()
        if self._on_forget is not None:
            self._on_forget(session_id)

    def _prune(self, room_for: int = 0) -> None:
        now = self._now()
        for key in [key for key, session in self._sessions.items() if now - session.used > self._idle]:
            self._forget(key)
        extra = len(self._sessions) + room_for - self._limit
        if extra > 0:
            for key in sorted(self._sessions, key=lambda key: self._sessions[key].used)[:extra]:
                self._forget(key)


# (context, request, data for it, the program to change or None for a new one) -> job id
StartUi = Callable[..., Awaitable[str]]


@dataclass
class TurnContext:
    """What the text agent may do in one turn. The server builds one per turn."""

    session: Session
    _start_ui: StartUi

    @property
    def session_id(self) -> str:
        return self.session.id

    @property
    def profile(self) -> Profile:
        """The customer scenario: user facts, agent instructions and knowledge."""
        return self.session.profile

    @property
    def history(self) -> list[dict[str, str]]:
        return self.session.history

    @property
    def search_enabled(self) -> bool:
        """The page's web-search switch for this session (same as web_enabled)."""
        return self.session.search

    @property
    def web_enabled(self) -> bool:
        return self.session.search

    @property
    def local_enabled(self) -> bool:
        """The local knowledge base switch, and there is something in it."""
        return self.session.local and bool(self.session.local_text.strip())

    def search_local(self, question: str, limit: int = 3) -> str:
        """The most related paragraphs of the local knowledge base, as text with paragraph numbers."""
        from littlepress_playground.aegis_live.local_knowledge import as_text, search

        passages = search(self.session.local_text, question, limit=limit)
        if not passages and not self.session.local_customized:
            alternate = self.session.profile.alternate_local_text(self.session.local_text)
            if alternate:
                passages = search(alternate, question, limit=limit)
        return as_text(passages)

    async def say(self, text: str, job_id: str | None = None) -> None:
        """Hand a short text to the voice model to speak, naming the language to answer in."""
        reply_in = "Chinese" if self.session.language == "zh" else "English"
        event: Event = {"type": "say", "text": f"{text} (Reply in {reply_in}.)"}
        if job_id:
            event["job_id"] = job_id
        await self.session.emit(event)

    async def transcript(self, text: str, *, follow_up: bool = False) -> None:
        """The agent's own words, shown on the page. A follow-up (to something done on a screen)
        is not the answer to a request, so the page keeps waiting for the requests in flight."""
        self.session.remember("assistant", text)
        event: Event = {"type": "transcript", "role": "agent", "text": text}
        if follow_up:
            event["follow_up"] = True
        await self.session.emit(event)

    async def start_ui(self, request: str, context: str = "", *, base: str | None = None) -> str:
        """Start generating an interface, or a new version of program `base`; returns the job id
        at once. Generation emits ui events."""
        if base is None:
            return await self._start_ui(self, request, context)
        return await self._start_ui(self, request, context, base=base)
