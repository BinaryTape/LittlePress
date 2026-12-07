"""Host-side ActionEvent creation, authorization, validation, and idempotency."""

from __future__ import annotations

import asyncio
import inspect
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast
from uuid import uuid4

from pydantic import BaseModel, ValidationError

from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    ActionEvent,
    AnswerAction,
    AnswerCompileRequest,
    CatalogReference,
    GenerateRequest,
    HostAction,
    HostActions,
    SurfaceArtifact,
    UnusablePayloadSchema,
    validate_action_event,
    validate_payload_instance,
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


#: The prefix of a Widget's component ids inside an answer. Its actions are a ``GenerateRequest``'s,
#: checked by ``HostBridge``, so they never count as the answer offering an action.
_WIDGET_PREFIX = "w."
#: Where the answer compiler puts a declared action's event: a button's or image's tap, a form's submit.
_EVENT_KEYS = ("tapAction", "submitAction")


def check_answer_action(
    actions: Sequence[AnswerAction | Mapping[str, Any]],
    action_name: str,
    payload: object,
    *,
    answer: SurfaceArtifact | Mapping[str, Any] | None = None,
) -> AnswerAction:
    """Check one event from an LP-MDX answer's button, image or form before the Host acts on it.

    ``actions`` are the ones passed to ``AnswerStream`` for that answer, as models or plain
    JSON. The action must be declared there and ``payload`` must match its ``payload_schema``.
    With ``answer`` (that answer's final artifact), a button, image or form of the answer must
    also name the action (an answer whose surface was deleted names none); a Widget shown with
    the answer does not count. Choosing which answer to pass (this user's, the one the event
    came from) is the Host's job. Returns the declared action; raises ``HostActionError``
    otherwise. Error text names fields and rules, never the payload's values.

    Only the check: what the action means, running it once per event, and the reply stay
    with the Host.
    """
    declared = _answer_actions(actions)
    action = declared.get(action_name) if isinstance(action_name, str) else None
    if action is None:
        # The name came with the event, so it is not repeated here.
        raise HostActionError("The event names an action this answer does not declare.")
    if answer is not None and action.name not in _offered_actions(answer):
        raise HostActionError(f"Action {action.name} is not offered by this answer.")
    if not isinstance(payload, Mapping):
        raise HostActionError(f"Action {action.name} payload must be a JSON object.")
    try:
        issue = validate_payload_instance(action.payload_schema, dict(payload))
    except UnusablePayloadSchema as exc:
        raise HostActionError(
            f"Action {action.name} payload cannot be checked: its payload_schema is invalid."
        ) from exc
    if issue is not None:
        raise HostActionError(
            f"Action {action.name} payload does not match its schema at "
            f"{issue.path or '<root>'}: {issue.safe_message}"
        )
    return action


def _answer_actions(actions: object) -> dict[str, AnswerAction]:
    if isinstance(actions, (str, bytes, Mapping)) or not isinstance(actions, Sequence):
        raise HostActionError("Answer actions must be a list.")
    # Checked exactly as the compile request checks them: each action, their number, unique names.
    try:
        request = AnswerCompileRequest.model_validate(
            {
                "contract_version": "1.0",
                "request_id": "answer_action_check",
                "surface_id": "answer_action_check",
                "revision": 0,
                "answer": "",
                "done": True,
                "locale": "en",
                "format": "lp-mdx",
                "actions": [_plain(action) for action in actions],
            }
        )
    except ValidationError as exc:
        raise HostActionError(f"Answer actions are invalid at {_error_path(exc)}.") from None
    return {action.name: action for action in request.actions or []}


def _offered_actions(answer: object) -> set[str]:
    try:
        artifact = SurfaceArtifact.model_validate(_plain(answer))
    except ValidationError as exc:
        raise HostActionError(
            f"The answer is not a valid SurfaceArtifact at {_error_path(exc) or '<root>'}."
        ) from None
    # The components the Web renderer holds after every message, folded as its applyMessages
    # does (ui-foundation/surface/typescript/packages/renderer-web/src/core/state.ts): the first
    # createSurface creates the surface and any later one is refused (`duplicate_surface`), even
    # after a delete; updateComponents replaces components by id; deleteSurface empties the
    # surface for good, and every later message to it is refused (`deleted_surface`).
    components: dict[object, Mapping[str, Any]] = {}
    surface_id: object = None
    deleted = False
    for message in artifact.messages:
        create = message.get("createSurface")
        if isinstance(create, Mapping):
            if surface_id is None:
                surface_id = create.get("surfaceId")
                components = _components_by_id(create, {})
            continue
        for operation in ("updateComponents", "deleteSurface"):
            body = message.get(operation)
            if not isinstance(body, Mapping) or surface_id is None or deleted:
                continue
            if body.get("surfaceId") != surface_id:
                continue
            if operation == "deleteSurface":
                components, deleted = {}, True
            else:
                components = _components_by_id(body, components)
    if deleted:
        raise HostActionError("This answer's surface was deleted, so it offers no actions.")
    offered: set[str] = set()
    for component_id, component in components.items():
        if isinstance(component_id, str) and component_id.startswith(_WIDGET_PREFIX):
            continue
        for key in _EVENT_KEYS:
            action = component.get(key)
            event = action.get("event") if isinstance(action, Mapping) else None
            name = event.get("name") if isinstance(event, Mapping) else None
            if isinstance(name, str):
                offered.add(name)
    return offered


def _components_by_id(
    body: Mapping[str, Any], components: dict[object, Mapping[str, Any]]
) -> dict[object, Mapping[str, Any]]:
    table = dict(components)
    for component in body.get("components") or []:
        if isinstance(component, Mapping):
            table[component.get("id")] = component
    return table


def _error_path(exc: ValidationError) -> str:
    """Where validation failed, as a JSON Pointer, without the value found there."""
    errors = exc.errors(include_input=False, include_url=False)
    location = errors[0]["loc"] if errors else ()
    return "".join(f"/{part}" for part in location)


__all__ = [
    "ActionInvocation",
    "HostActionError",
    "HostBridge",
    "IdempotencyConflictError",
    "PartnerActionHandler",
    "SurfaceHostBridge",
    "check_answer_action",
]
