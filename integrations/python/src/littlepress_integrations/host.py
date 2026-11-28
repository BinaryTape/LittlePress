"""Host-side ActionEvent creation, authorization, validation, and idempotency."""

from __future__ import annotations

import asyncio
import inspect
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, cast
from uuid import uuid4

from pydantic import BaseModel

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    ActionEvent,
    CatalogReference,
    GenerateRequest,
    HostAction,
    HostActions,
    SurfaceArtifact,
    validate_action_event,
)

PartnerActionHandler = Callable[[ActionEvent], object | Awaitable[object]]


class HostActionError(RuntimeError):
    """The Host rejected an action before Partner business code ran."""


class IdempotencyConflictError(HostActionError):
    """One invocation ID was reused with different action content."""


@dataclass(frozen=True, slots=True)
class ActionInvocation:
    action_name: str
    payload: dict[str, Any]
    invocation_id: str | None = None
    item_id: str | None = None


@dataclass(frozen=True, slots=True)
class _InvocationRecord:
    fingerprint: str
    task: asyncio.Task[object]


_MAX_TRACKED_INVOCATIONS = 10_000


def _invocation_id() -> str:
    return f"invoke_{uuid4().hex}"


async def _call_handler(handler: PartnerActionHandler, event: ActionEvent) -> object:
    result = handler(event)
    if inspect.isawaitable(result):
        return await cast(Awaitable[object], result)
    return result


class HostBridge:
    def __init__(self, *, create_invocation_id: Callable[[], str] = _invocation_id) -> None:
        self._handlers: dict[str, PartnerActionHandler] = {}
        self._invocations: dict[str, _InvocationRecord] = {}
        self._create_invocation_id = create_invocation_id

    def register(self, action_name: str, handler: PartnerActionHandler) -> Callable[[], None]:
        if action_name in self._handlers:
            raise HostActionError(f"Handler {action_name} is already registered.")
        self._handlers[action_name] = handler

        def unregister() -> None:
            if self._handlers.get(action_name) is handler:
                del self._handlers[action_name]

        return unregister

    def attach(self, request: GenerateRequest, artifact: SurfaceArtifact) -> SurfaceHostBridge:
        try:
            validated_request = GenerateRequest.model_validate(request.model_dump(mode="json"))
        except ValueError as exc:
            raise HostActionError(f"Cannot attach invalid generation contracts: {exc}") from exc
        return self._attach_declared(
            request_id=validated_request.request_id,
            catalog=validated_request.render_target.catalog,
            actions=validated_request.actions,
            artifact=artifact,
        )

    def _attach_declared(
        self, *, request_id: object, catalog: object, actions: object, artifact: object
    ) -> SurfaceHostBridge:
        """Attach from only what a tap is checked against (internal, not part of the API).

        The LangGraph layer keeps no question, answer, data or instructions in graph state,
        so it cannot rebuild a ``GenerateRequest``. It passes the request's ``request_id``,
        ``render_target.catalog`` and ``actions`` instead, as models or as plain JSON; they
        are validated here exactly as ``attach`` validates them inside a request.
        """
        try:
            validated_catalog = CatalogReference.model_validate(_plain(catalog))
            validated_actions = HostActions.model_validate(_plain(actions))
            validated_artifact = SurfaceArtifact.model_validate(_plain(artifact))
        except ValueError as exc:
            raise HostActionError(f"Cannot attach invalid generation contracts: {exc}") from exc
        if validated_artifact.request_id != request_id:
            raise HostActionError("SurfaceArtifact request_id does not match the GenerateRequest.")
        if validated_artifact.catalog != validated_catalog:
            raise HostActionError(
                "SurfaceArtifact catalog does not match the requested render target."
            )
        return SurfaceHostBridge._declared(
            request_id=validated_artifact.request_id,
            actions=validated_actions,
            artifact=validated_artifact,
            handlers=self._handlers,
            invocations=self._invocations,
            create_invocation_id=self._create_invocation_id,
        )

    def dispose(self) -> None:
        self._invocations.clear()


def _unresolvable_ref(exc: Exception) -> bool:
    """Whether JSON Schema validation failed because a ``$ref`` does not resolve.

    jsonschema raises an error derived from ``referencing.exceptions.Unresolvable`` and
    asks callers to catch that class. ``referencing`` is a dependency of Foundation, not of
    this package, so the class is recognized by name instead of imported.
    """
    return any(
        cls.__module__ == "referencing.exceptions" and cls.__name__ == "Unresolvable"
        for cls in type(exc).__mro__
    )


def _plain(value: object) -> object:
    return value.model_dump(mode="json") if isinstance(value, BaseModel) else value


class SurfaceHostBridge:
    def __init__(
        self,
        *,
        request: GenerateRequest,
        artifact: SurfaceArtifact,
        handlers: Mapping[str, PartnerActionHandler],
        invocations: dict[str, _InvocationRecord],
        create_invocation_id: Callable[[], str],
    ) -> None:
        self._bind(
            request_id=request.request_id,
            actions=request.actions,
            artifact=artifact,
            handlers=handlers,
            invocations=invocations,
            create_invocation_id=create_invocation_id,
        )

    @classmethod
    def _declared(
        cls,
        *,
        request_id: str,
        actions: HostActions,
        artifact: SurfaceArtifact,
        handlers: Mapping[str, PartnerActionHandler],
        invocations: dict[str, _InvocationRecord],
        create_invocation_id: Callable[[], str],
    ) -> SurfaceHostBridge:
        """A bridge built from the action declaration alone, for ``HostBridge._attach_declared``."""
        bridge = cls.__new__(cls)
        bridge._bind(
            request_id=request_id,
            actions=actions,
            artifact=artifact,
            handlers=handlers,
            invocations=invocations,
            create_invocation_id=create_invocation_id,
        )
        return bridge

    def _bind(
        self,
        *,
        request_id: str,
        actions: HostActions,
        artifact: SurfaceArtifact,
        handlers: Mapping[str, PartnerActionHandler],
        invocations: dict[str, _InvocationRecord],
        create_invocation_id: Callable[[], str],
    ) -> None:
        # Only the request's id and action declaration are kept: a tap is checked against
        # them, never against the question, answer, data or instructions.
        self._request_id = request_id
        self._artifact = artifact
        self._handlers = handlers
        self._invocations = invocations
        self._create_invocation_id = create_invocation_id
        self._actions: dict[str, HostAction] = {action.name: action for action in actions.allowed}

    def create_action_event(self, invocation: ActionInvocation) -> ActionEvent:
        action = self._actions.get(invocation.action_name)
        if action is None:
            raise HostActionError(
                f"Action {invocation.action_name} is not allowed for this surface."
            )
        item_bindings = [
            (field, binding)
            for field, binding in action.payload_bindings.items()
            if binding.source == "item"
        ]
        if item_bindings and not invocation.item_id:
            raise HostActionError(
                f"Item-bound action {invocation.action_name} requires a stable item_id."
            )
        mismatched_id = next(
            (
                field
                for field, binding in item_bindings
                if binding.path == "/id" and invocation.payload.get(field) != invocation.item_id
            ),
            None,
        )
        if mismatched_id is not None:
            raise HostActionError(
                f"Action payload field {mismatched_id} must match the renderer item_id."
            )
        event = ActionEvent(
            contract_version=CONTRACT_VERSION,
            invocation_id=invocation.invocation_id or self._create_invocation_id(),
            action_name=invocation.action_name,
            request_id=self._request_id,
            run_id=self._artifact.run_id,
            surface_id=self._artifact.surface_id,
            revision=self._artifact.revision,
            item_id=invocation.item_id,
            payload=invocation.payload,
        )
        try:
            validate_action_event(action, event)
        except ValueError as exc:
            raise HostActionError(f"ActionEvent is invalid: {exc}") from exc
        except Exception as exc:
            if not _unresolvable_ref(exc):
                raise
            # A $ref in the registered schema points nowhere. Request validation refuses
            # such a schema; this keeps a schema that reached here some other way a typed
            # refusal, worded as the TypeScript bridge words it.
            raise HostActionError(
                "ActionEvent is invalid at /payload: registered action payload_schema is "
                "invalid: a $ref in it does not resolve."
            ) from exc
        return event

    async def dispatch(self, invocation: ActionInvocation) -> object:
        event = self.create_action_event(invocation)
        fingerprint = json.dumps(
            event.model_dump(mode="json", exclude_none=True),
            sort_keys=True,
            separators=(",", ":"),
        )
        previous = self._invocations.get(event.invocation_id)
        if previous is not None:
            if previous.fingerprint != fingerprint:
                raise IdempotencyConflictError(
                    f"Invocation ID {event.invocation_id} was already used for different action content."
                )
            return await asyncio.shield(previous.task)
        handler = self._handlers.get(event.action_name)
        if handler is None:
            raise HostActionError(f"No Partner handler is registered for {event.action_name}.")

        if len(self._invocations) >= _MAX_TRACKED_INVOCATIONS:
            # Dict insertion order is invocation creation order; never evict in-flight work.
            completed = next(
                (key for key, record in self._invocations.items() if record.task.done()), None
            )
            if completed is None:
                raise HostActionError(
                    "This HostBridge has reached its in-flight invocation limit. "
                    "No new action was executed."
                )
            del self._invocations[completed]

        task = asyncio.create_task(_call_handler(handler, event))
        self._invocations[event.invocation_id] = _InvocationRecord(
            fingerprint=fingerprint,
            task=task,
        )
        return await asyncio.shield(task)


__all__ = [
    "ActionInvocation",
    "HostActionError",
    "HostBridge",
    "IdempotencyConflictError",
    "PartnerActionHandler",
    "SurfaceHostBridge",
]
