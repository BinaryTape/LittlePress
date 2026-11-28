"""Bounded in-memory action contexts for completed Playground Widgets."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
import json
import time
from typing import Any

from pydantic import BaseModel, Field

from littlepress_foundation.contracts import (
    GenerateRequest,
    GenerationEvent,
    pinned_protocol_descriptor,
)
from littlepress_integrations import (
    ActionInvocation,
    HostActionError,
    HostBridge,
    IdempotencyConflictError,
)


_ACTION_CONTEXT_LIMIT = 48
_ACTION_CONTEXT_TTL_SECONDS = 30 * 60
_ACTION_INVOCATION_LIMIT = 64
_ACTION_CONTEXT_BYTES_LIMIT = 2 * 1024 * 1024
_ACTION_PAYLOAD_BYTES_LIMIT = 64 * 1024
_DEMO_ACTION_NAMES = frozenset(
    {
        "flight.open_pass",
        "registration.submit",
        "reservation.slot.select",
        "ticket.escalate",
    }
)


class WidgetActionRequest(BaseModel):
    """Browser locators and one invocation; policy stays in the retained server contracts."""

    request_id: str = Field(min_length=1, max_length=160)
    artifact_id: str = Field(min_length=1, max_length=160)
    invocation_id: str = Field(min_length=1, max_length=160)
    action_name: str = Field(min_length=1, max_length=160)
    item_id: str | None = Field(default=None, max_length=160)
    payload: dict[str, Any]


@dataclass(slots=True)
class _WidgetActionContext:
    request_id: str
    run_id: str
    artifact_id: str
    created_at: float
    host: HostBridge
    surface: Any
    invocation_fingerprints: dict[str, str] = field(default_factory=dict)
    tasks: dict[str, asyncio.Task[object]] = field(default_factory=dict)
    active: int = 0

    @property
    def key(self) -> tuple[str, str, str]:
        return self.request_id, self.run_id, self.artifact_id


class WidgetActionRegistry:
    """Keep one bounded HostBridge per completed Widget result."""

    def __init__(
        self,
        *,
        now: Callable[[], float] = time.monotonic,
        context_limit: int = _ACTION_CONTEXT_LIMIT,
        ttl_seconds: float = _ACTION_CONTEXT_TTL_SECONDS,
        invocation_limit: int = _ACTION_INVOCATION_LIMIT,
        context_bytes_limit: int = _ACTION_CONTEXT_BYTES_LIMIT,
        demo_handler: Callable[[Any], Awaitable[object]] | None = None,
    ) -> None:
        self._now = now
        self._context_limit = context_limit
        self._ttl_seconds = ttl_seconds
        self._invocation_limit = invocation_limit
        self._context_bytes_limit = context_bytes_limit
        self._demo_handler = demo_handler
        self._contexts: OrderedDict[tuple[str, str, str], _WidgetActionContext] = OrderedDict()
        self._run_keys: dict[tuple[str, str], tuple[str, str, str]] = {}
        self._lock = asyncio.Lock()
        self._owned_tasks: set[asyncio.Task[object]] = set()
        self._handler_tasks: set[asyncio.Task[object]] = set()
        self.handler_counts: dict[str, int] = {name: 0 for name in _DEMO_ACTION_NAMES}

    def _expired(self, context: _WidgetActionContext) -> bool:
        return self._now() - context.created_at >= self._ttl_seconds

    @staticmethod
    def _json_bytes(value: object) -> int:
        return len(
            json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )

    def _dispose(self, key: tuple[str, str, str]) -> None:
        context = self._contexts.pop(key)
        self._run_keys.pop((context.request_id, context.run_id), None)
        context.host.dispose()

    def _prune(self) -> None:
        for key, context in list(self._contexts.items()):
            if self._expired(context) and context.active == 0:
                self._dispose(key)

    async def remember(self, request: GenerateRequest, event: GenerationEvent) -> bool:
        """Attach a valid completed result before it is sent to the browser."""

        if event.event != "completed" or event.artifact is None:
            return False
        artifact = event.artifact
        if event.request_id != request.request_id:
            raise HostActionError("Completed event request_id does not match the generation request.")
        if request.render_target.protocol != "a2ui" or request.render_target.protocol_version != "1.0":
            raise HostActionError("Completed Widget uses an unsupported render protocol.")
        if artifact.protocol != pinned_protocol_descriptor():
            raise HostActionError("Completed artifact protocol does not match the pinned protocol.")
        retained_bytes = self._json_bytes(request.model_dump(mode="json")) + self._json_bytes(
            artifact.model_dump(mode="json")
        )
        if retained_bytes > self._context_bytes_limit:
            raise HostActionError("Completed Widget is too large to retain an action context.")
        key = (request.request_id, event.run_id, artifact.artifact_id)
        run_key = (request.request_id, event.run_id)
        async with self._lock:
            self._prune()
            existing_key = self._run_keys.get(run_key)
            if existing_key is not None:
                if existing_key != key:
                    raise HostActionError("A completed run cannot replace its retained artifact.")
                return False
            while len(self._contexts) >= self._context_limit:
                evictable = next(
                    (candidate for candidate, value in self._contexts.items() if value.active == 0),
                    None,
                )
                if evictable is None:
                    return False
                self._dispose(evictable)
            host = HostBridge()

            async def simulated_handler(action: Any) -> object:
                handler_task = asyncio.current_task()
                if handler_task is not None:
                    self._handler_tasks.add(handler_task)
                try:
                    self.handler_counts[action.action_name] += 1
                    if self._demo_handler is not None:
                        return await self._demo_handler(action)
                    return {
                        "accepted": True,
                        "simulation": True,
                        "action_name": action.action_name,
                        "invocation_id": action.invocation_id,
                    }
                finally:
                    if handler_task is not None:
                        self._handler_tasks.discard(handler_task)

            for action_name in _DEMO_ACTION_NAMES:
                host.register(action_name, simulated_handler)
            surface = host.attach(request, artifact)
            context = _WidgetActionContext(
                request_id=request.request_id,
                run_id=event.run_id,
                artifact_id=artifact.artifact_id,
                created_at=self._now(),
                host=host,
                surface=surface,
            )
            self._contexts[key] = context
            self._run_keys[run_key] = key
            return True

    async def dispatch(self, run_id: str, body: WidgetActionRequest) -> object:
        payload_bytes = self._json_bytes(body.payload)
        if payload_bytes > _ACTION_PAYLOAD_BYTES_LIMIT:
            raise HostActionError("Action payload exceeds 64 KiB.")
        key = (body.request_id, run_id, body.artifact_id)
        invocation = ActionInvocation(
            invocation_id=body.invocation_id,
            action_name=body.action_name,
            payload=body.payload,
            item_id=body.item_id,
        )
        async with self._lock:
            self._prune()
            context = self._contexts.get(key)
            if context is None:
                raise LookupError(
                    "This Widget action context has expired. Generate the Widget again before retrying."
                )
            event = context.surface.create_action_event(invocation)
            fingerprint = json.dumps(
                event.model_dump(mode="json", exclude_none=True),
                sort_keys=True,
                separators=(",", ":"),
            )
            previous_fingerprint = context.invocation_fingerprints.get(body.invocation_id)
            if self._expired(context) and previous_fingerprint is None:
                raise LookupError(
                    "This Widget action context has expired. Generate the Widget again before retrying."
                )
            if previous_fingerprint is not None and previous_fingerprint != fingerprint:
                raise IdempotencyConflictError(
                    f"Invocation ID {body.invocation_id} was already used for different action content."
                )
            existing_task = context.tasks.get(body.invocation_id)
            if existing_task is None:
                if len(context.invocation_fingerprints) >= self._invocation_limit:
                    raise OverflowError(
                        "This Widget reached its action invocation limit. Generate it again to continue."
                    )
                context.invocation_fingerprints[body.invocation_id] = fingerprint
                context.active += 1
                task = asyncio.create_task(context.surface.dispatch(invocation))
                context.tasks[body.invocation_id] = task
                self._owned_tasks.add(task)

                def finished(done: asyncio.Task[object]) -> None:
                    context.active -= 1
                    self._owned_tasks.discard(done)

                task.add_done_callback(finished)
            else:
                task = existing_task
            self._contexts.move_to_end(key)
        return await asyncio.shield(task)

    async def close(self) -> None:
        tasks = list(self._owned_tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        # HostBridge shields the Partner handler from a cancelled dispatch waiter. Give a
        # just-created handler one turn to register, then cancel and await the actual work.
        await asyncio.sleep(0)
        handler_tasks = list(self._handler_tasks)
        for task in handler_tasks:
            task.cancel()
        if handler_tasks:
            await asyncio.gather(*handler_tasks, return_exceptions=True)
        async with self._lock:
            for key in list(self._contexts):
                self._dispose(key)


__all__ = [
    "WidgetActionRegistry",
    "WidgetActionRequest",
]
