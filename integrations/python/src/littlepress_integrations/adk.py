"""LittlePress for Google ADK agents.

Install with the ``adk`` extra (``littlepress-integrations[adk]``). It is for a Host that runs
its own ``Runner.run_async`` loop and adds no generation logic:

- ``answer_callback(compiler)`` is a ``before_model_callback`` for your ``LlmAgent``. On a turn
  that ``stream_answer`` follows with the switch on, it adds the LP-MDX authoring guide and
  your section after the agent's system instruction. The agent's own instruction, including
  its ``{state}`` templating, is left as it is. Outside ``stream_answer`` (``adk web``,
  evaluations) it does nothing.
- ``stream_answer(events, compiler, ...)`` follows one ``run_async`` call. It passes each ADK
  ``Event`` on unchanged and puts the answer frames that ``answer_node`` writes in between:
  ``{"type": "littlepress.answer", "event": "snapshot" | "update" | "host_rendered", ...}``.
  When the run ends, ``result`` holds the ``AnswerTurn``.

The answer is the text of the agents ``answer_callback`` prompted in this run: their text parts
that are not thoughts, never a function call or response. Each model response streams as
fragments (``partial``) and then once whole, after the agent's ``after_model_callback``.
The whole response decides: when it starts with what the fragments brought, only the rest is
added; when it does not, it replaces them and the answer is drawn again on a new surface of
the same turn. Text from separate model responses, such as a sentence before a tool call and
the answer after it, is separated by a blank line.

The Runner, sessions, ``RunConfig``, transport, tool display and action handling stay in the
Host.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import AsyncIterable, AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextvars import Context, ContextVar, copy_context
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Any, cast
from uuid import uuid4
import warnings

from google.adk.agents.callback_context import CallbackContext
from google.adk.events.event import Event
from google.adk.models.llm_request import LlmRequest

from littlepress_contracts.contracts import AnswerAction, AnswerEntity, AnswerSource

from .answers import (
    _TURN_DIGITS,
    ANSWER_FRAME,
    DEFAULT_ANSWER_INTERVAL_SECONDS,
    MAX_ANSWER_PREFIX_LENGTH,
    AnswerCompiler,
    AnswerStream,
    AnswerTurn,
    _check_prefix,
    _export_paths,
    _host_rendered_frame,
    _snapshot_frame,
    _update_frame,
    answer_system_prompt,
)


@dataclass
class _Turn:
    """One turn as ``stream_answer`` was asked to run it, shared with ``answer_callback``."""

    enabled: bool
    guide: str | None
    instructions: str | None
    actions: list[AnswerAction]
    data: dict[str, Any] | None
    exports: list[str]
    sources: list[AnswerSource]
    entities: list[AnswerEntity]
    #: The ADK invocation this turn follows; a nested run (an ``AgentTool``) is another one.
    invocation_id: str | None = None
    #: The agents whose model calls went through ``answer_callback`` in this invocation.
    agents: set[str] = field(default_factory=set)
    #: Decided by the turn's first model call: the system prompt section, or ``None``.
    decided: bool = False
    section: str | None = None
    error: dict[str, Any] | None = None


_current: ContextVar[_Turn | None] = ContextVar("littlepress_adk_turn", default=None)


def answer_callback(
    compiler: AnswerCompiler,
) -> Callable[[CallbackContext, LlmRequest], Awaitable[None]]:
    """A ``before_model_callback`` that tells the model how to write an LP-MDX answer.

    Give it to the agent that answers the user, before callbacks of your own that may return a
    response in place of the model's (ADK skips the callbacks after one that does). On each
    model call of a turn ``stream_answer`` follows, it records the agent, so its text becomes
    the answer. On a turn that is on, it also appends the authoring guide and your section
    (``answer_system_prompt``) to the request's system instruction. The turn's first model call
    decides: when the guide cannot be read, no call of the turn gets the section and the turn
    is shown by the Host with ``error.code == "guide_unavailable"``.

    Without ``stream_answer(guide=...)`` the guide is read from ``compiler`` on the first turn
    that is on, and kept. Outside ``stream_answer`` the callback does nothing.
    """
    if not callable(getattr(compiler, "get_authoring_guide", None)):
        raise TypeError("answer_callback needs a compiler with get_authoring_guide().")
    known: str | None = None

    async def read_guide() -> str:
        nonlocal known
        if known is None:
            known = str(await compiler.get_authoring_guide())  # type: ignore[attr-defined]
        return known

    async def before_model(callback_context: CallbackContext, llm_request: LlmRequest) -> None:
        turn = _current.get()
        if turn is None:
            return None
        if turn.invocation_id is None:
            turn.invocation_id = callback_context.invocation_id
        elif callback_context.invocation_id != turn.invocation_id:
            return None
        turn.agents.add(callback_context.agent_name)
        if not turn.decided:
            turn.decided = True
            if turn.enabled:
                try:
                    turn.section = answer_system_prompt(
                        turn.guide if turn.guide is not None else await read_guide(),
                        instructions=turn.instructions,
                        actions=turn.actions,
                        data=turn.data,
                        exports=turn.exports,
                        sources=turn.sources,
                        entities=turn.entities,
                    )
                except Exception as exc:  # the guide is not readable: answer as the Host would
                    turn.error = {"code": "guide_unavailable", "message": str(exc)}
        if turn.section is not None:
            llm_request.append_instructions([turn.section])
        return None

    return before_model


class _End:
    """The run has no more events."""


@dataclass
class _Segment:
    """The text one model response added to the answer, after its separator."""

    separator: str
    text: str = ""


_END = _End()


class AnswerRun:
    """What ``stream_answer`` returns: iterate it once, then read ``result``.

    Each item is an ADK ``Event`` from your run, unchanged and in order, or an answer frame
    (a ``dict`` whose ``type`` is ``"littlepress.answer"``). A frame can arrive while the run
    waits, for example during a tool call. ``aclose()`` stops the run and the compiles, also
    while a read is waiting; that read then ends as the iteration does. To close the turn
    whenever your loop stops, iterate it in ``contextlib.aclosing(turn)``.
    """

    def __init__(
        self,
        events: AsyncIterable[Event],
        compiler: AnswerCompiler,
        turn: _Turn,
        *,
        locale: str,
        surface_id_prefix: str,
        min_interval: float,
    ) -> None:
        self._events = aiter(events)
        self._compiler = compiler
        self._turn = turn
        self._locale = locale
        self._prefix = surface_id_prefix
        self._min_interval = min_interval
        #: The run's own context: every step of the run runs in it, so context variables ADK
        #: sets in one step (tracing spans) are there in the next, and ``answer_callback``
        #: finds the turn without it leaking into the Host's context.
        self._context: Context | None = None
        self._next: asyncio.Task[Event | _End] | None = None
        self._wake: asyncio.Future[None] | None = None
        self._frames: deque[dict[str, Any]] = deque()
        self._stream: AnswerStream | None = None
        #: Every model response that added text, in order, and each agent's current one.
        self._segments: list[_Segment] = []
        self._open: dict[str, _Segment] = {}
        self._text = ""
        self._saw_reply = False
        self._turn_id: str | None = None
        self._surface_id = ""
        self._ended = False
        self._result: AnswerTurn | None = None
        self._closed = False

    @property
    def result(self) -> AnswerTurn:
        """The turn, once iteration has ended without an error."""
        if self._result is None:
            raise RuntimeError("The turn has not ended: iterate stream_answer() to its end first.")
        return self._result

    def __aiter__(self) -> AsyncIterator[Event | dict[str, Any]]:
        return self

    async def __anext__(self) -> Event | dict[str, Any]:
        while True:
            if self._frames:
                return self._frames.popleft()
            if self._closed:
                raise StopAsyncIteration
            if self._ended:
                await self._finish()
                continue
            task = self._next
            if task is None:
                if self._context is None:
                    self._context = copy_context()
                    self._context.run(_current.set, self._turn)
                task = asyncio.get_running_loop().create_task(self._step(), context=self._context)
                self._next = task
            wake = asyncio.get_running_loop().create_future()
            self._wake = wake
            # The next event, or a frame from a compile, whichever comes first.
            waiting: set[asyncio.Future[Any]] = {task, wake}
            try:
                await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
            except BaseException:
                self._stop()
                raise
            finally:
                self._wake = None
            if self._closed:
                # aclose() while this read waited: the read ends like the run.
                raise StopAsyncIteration
            if not task.done():
                continue
            self._next = None
            try:
                event = task.result()
            except BaseException:
                # A failure of the model or of ADK is yours to handle, unchanged.
                self._stop()
                raise
            if isinstance(event, _End):
                self._ended = True
                continue
            self._take(event)
            return event

    async def aclose(self) -> None:
        """Stop following the run: the run is closed and no more compiles are sent."""
        task = self._next
        self._stop()
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        if self._context is not None:
            closing = asyncio.get_running_loop().create_task(
                self._close_events(), context=self._context
            )
            await asyncio.gather(closing, return_exceptions=True)

    async def _step(self) -> Event | _End:
        try:
            return await anext(self._events)
        except StopAsyncIteration:
            return _END

    async def _close_events(self) -> None:
        close = getattr(self._events, "aclose", None)
        if close is not None:
            await close()

    def _stop(self) -> None:
        self._closed = True
        self._frames.clear()
        if self._next is not None and not self._next.done():
            self._next.cancel()
        self._next = None
        if self._stream is not None:
            self._stream.cancel()

    def _push(self, frame: dict[str, Any]) -> None:
        if self._closed:
            return
        self._frames.append(frame)
        if self._wake is not None and not self._wake.done():
            self._wake.set_result(None)

    def _ids(self) -> tuple[str, str]:
        if self._turn_id is None:
            invocation = self._turn.invocation_id
            key = (
                sha256(invocation.encode()).hexdigest()[:_TURN_DIGITS]
                if invocation
                else uuid4().hex[:_TURN_DIGITS]
            )
            self._turn_id = f"{self._prefix}_{key}"
            self._surface_id = f"{self._turn_id}.a{uuid4().hex[:10]}"
        return self._turn_id, self._surface_id

    def _redraw(self) -> None:
        """Draw the whole answer again on a new surface of the same turn.

        Compiled text cannot be taken back, so when a complete response replaces what its
        fragments streamed, the app gets a new snapshot under the same ``turn_id`` and replaces
        what it drew for the turn.
        """
        old = self._stream
        if old is None:
            return
        old.cancel()
        self._stream = None
        replaced = self._surface_id
        self._frames = deque(frame for frame in self._frames if frame["surface_id"] != replaced)
        self._surface_id = f"{self._ids()[0]}.a{uuid4().hex[:10]}"
        if self._text:
            self._open_stream().append(self._text)

    def _open_stream(self) -> AnswerStream:
        if self._stream is None:
            turn_id, surface_id = self._ids()
            turn = self._turn
            stream = AnswerStream(
                compiler=self._compiler,
                surface_id=surface_id,
                locale=self._locale,
                format="lp-mdx",
                actions=turn.actions or None,
                data=turn.data,
                exports=turn.exports or None,
                sources=turn.sources or None,
                entities=turn.entities or None,
                min_interval=self._min_interval,
            )
            stream.on_snapshot(
                lambda artifact: self._push(_snapshot_frame(turn_id, surface_id, artifact))
            )
            stream.on_update(lambda update: self._push(_update_frame(turn_id, surface_id, update)))
            self._stream = stream
        return self._stream

    def _take(self, event: Event) -> None:
        """Add the answer text an event brings."""
        turn = self._turn
        if turn.invocation_id is None and event.invocation_id:
            turn.invocation_id = event.invocation_id
        if event.author != "user" and event.content is not None:
            self._saw_reply = True
        if event.author not in turn.agents or (
            event.invocation_id and event.invocation_id != turn.invocation_id
        ):
            return
        parts = (event.content.parts if event.content is not None else None) or []
        piece = "".join(part.text for part in parts if part.text and not part.thought)
        if event.partial:
            self._add(event.author, piece)
            return
        # The whole response is what ADK keeps, after the agent's after_model_callback: it
        # decides. When it starts with what the fragments brought, only the rest is added;
        # otherwise it replaces them and the answer is drawn again.
        segment = self._open.get(event.author)
        streamed = segment.text if segment is not None else ""
        if piece.startswith(streamed):
            self._add(event.author, piece[len(streamed) :])
        elif segment is not None:
            segment.text = piece
            self._text = "".join(item.separator + item.text for item in self._segments if item.text)
            self._redraw()
        self._open.pop(event.author, None)

    def _add(self, author: str, piece: str) -> None:
        if not piece:
            return
        segment = self._open.get(author)
        if segment is None:
            # A new model response after one with text: keep them apart as paragraphs.
            trailing = len(self._text) - len(self._text.rstrip("\n"))
            segment = _Segment("\n" * max(0, 2 - trailing) if self._text else "")
            self._open[author] = segment
            self._segments.append(segment)
            piece_out = segment.separator + piece
        else:
            piece_out = piece
        segment.text += piece
        self._text += piece_out
        if self._turn.section is not None:
            self._open_stream().append(piece_out)

    async def _finish(self) -> None:
        turn = self._turn
        turn_id, surface_id = self._ids()
        if not turn.agents and self._saw_reply:
            warnings.warn(
                "stream_answer(): no model call of this run went through answer_callback; "
                "add answer_callback(compiler) to the answering agent's before_model_callback.",
                RuntimeWarning,
                stacklevel=2,
            )
        result: dict[str, Any] = {
            "enabled": turn.enabled,
            "turn_id": turn_id,
            "surface_id": surface_id,
            "message_id": turn.invocation_id or turn_id,
            "text": self._text,
        }
        if turn.error is not None:
            result["error"] = turn.error
        artifact = None
        if turn.section is not None:
            stream = self._open_stream()
            try:
                artifact = await stream.finish()
            except asyncio.CancelledError:
                self._stop()
                raise
            except Exception as exc:  # compiling failed: the Host shows the text
                result["error"] = {"code": "compile_failed", "message": str(exc)}
            finally:
                # After finish() this only drops the listeners.
                stream.cancel()
        if artifact is not None:
            result["rendered_by"] = "littlepress"
            result["artifact"] = artifact.model_dump(mode="json", exclude_none=True)
        else:
            result["rendered_by"] = "host"
            self._push(_host_rendered_frame(turn_id, surface_id, self._text))
        self._result = cast(AnswerTurn, result)
        self._ended = False
        self._closed = True


def stream_answer(
    events: AsyncIterable[Event],
    compiler: AnswerCompiler,
    *,
    locale: str,
    enabled: bool = True,
    guide: str | None = None,
    instructions: str | None = None,
    actions: Sequence[AnswerAction | Mapping[str, Any]] | None = None,
    data: Mapping[str, Any] | None = None,
    exports: Sequence[str] | None = None,
    sources: Sequence[AnswerSource | Mapping[str, Any]] | None = None,
    entities: Sequence[AnswerEntity | Mapping[str, Any]] | None = None,
    surface_id_prefix: str = "answer",
    min_interval: float = DEFAULT_ANSWER_INTERVAL_SECONDS,
) -> AnswerRun:
    """Follow one ``runner.run_async(...)`` call and draw its answer with LittlePress.

    Pass the run as it is, not yet started; ``stream_answer`` starts it when you iterate. The
    agent that answers needs ``answer_callback`` as its ``before_model_callback``. Use
    ``RunConfig(streaming_mode=StreamingMode.SSE)`` to draw the answer while it is written.

    The values are this turn's, read once: ``enabled`` decides both the prompt and the
    display, which ``AnswerTurn.enabled`` records.

    - On: the answering agent's model calls get the authoring guide followed by your section
      (``instructions``, ``actions``, the keys of ``data``, ``exports``, ``sources`` and
      ``entities``; see ``answer_system_prompt``), and their text streams through
      ``AnswerStream`` with ``format="lp-mdx"`` and the same values. Each snapshot and update
      is yielded as ``{"type": "littlepress.answer", "event": "snapshot" | "update",
      "turn_id", "surface_id", "artifact" | "update"}``; a snapshot that brings a script block
      carries its program in ``artifact["scripts"]``, so store those before you forward the
      frame. The turn is ``rendered_by="littlepress"`` with the final ``artifact``.
    - Off: the model calls are left as they are, nothing is compiled, and the turn is
      ``rendered_by="host"``: show its ``text`` as you show any answer.

    When the answer cannot be compiled (or the guide cannot be read), the turn falls back to
    ``rendered_by="host"`` with ``error`` and keeps the model's text; the last item is then
    ``{"event": "host_rendered", "turn_id", "surface_id", "text"}``, so the app replaces what
    it drew with the text. Off turns end with the same frame. A compile failure never raises;
    a failure of the model or of ADK is raised unchanged.

    ``turn_id`` is ``<surface_id_prefix>_<12 hex digits>`` from the run's ``invocation_id``,
    so a resumed invocation keeps it; ``surface_id`` is ``<turn_id>.a<10 random hex digits>``,
    new for each call. ``surface_id_prefix`` takes up to ``MAX_ANSWER_PREFIX_LENGTH`` (135)
    characters. ``AnswerTurn.message_id`` is the ``invocation_id``.
    """
    _check_prefix(surface_id_prefix)
    turn = _Turn(
        enabled=bool(enabled),
        guide=guide,
        instructions=instructions,
        actions=[
            item if isinstance(item, AnswerAction) else AnswerAction.model_validate(item)
            for item in actions or []
        ],
        data=dict(data) if data is not None else None,
        exports=_export_paths(exports),
        sources=[
            item if isinstance(item, AnswerSource) else AnswerSource.model_validate(item)
            for item in sources or []
        ],
        entities=[
            item if isinstance(item, AnswerEntity) else AnswerEntity.model_validate(item)
            for item in entities or []
        ],
    )
    return AnswerRun(
        events,
        compiler,
        turn,
        locale=locale,
        surface_id_prefix=surface_id_prefix,
        min_interval=min_interval,
    )


__all__ = [
    "ANSWER_FRAME",
    "MAX_ANSWER_PREFIX_LENGTH",
    "AnswerRun",
    "AnswerTurn",
    "answer_callback",
    "stream_answer",
]
