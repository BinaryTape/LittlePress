"""Deterministic checks for Host-declared ``host:<org>.<name>`` components.

A Host declares its components on ``GenerateRequest.render_target.host_components``. A
compiled node for one of them has a fixed shape::

    {"id": "offer", "component": "host:acme.sku-group-buy",
     "props": {"title": {"path": "/sku/title"}, "price": 129},
     "actions": {"group_buy.join": {"event": {"name": "group_buy.join", "context": {...}}}},
     "fallback": {"strategy": "replace_with_text", "text": "<declared fallback_text>"}}

Props are literals or absolute data bindings; the bound values are read from the surface data
model and the result is checked against the declared ``props_schema``. Action keys must be
declared by the component and each must fire the event of the same name. The fallback is the
Host's own text, never model text, so a client without the renderer shows what the Host chose.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from jsonschema import Draft202012Validator
from referencing import Registry
from referencing.exceptions import NoSuchResource, Unresolvable

from littlepress_contracts.contracts import HostComponentDeclaration

HOST_COMPONENT_PREFIX = "host:"
_NODE_KEYS = frozenset({"id", "component", "props", "actions", "fallback", "accessibility"})
_MISSING = object()


def _refuse_retrieval(uri: str) -> Any:
    raise NoSuchResource(ref=uri)


# Declarations are Host input: no reference may ever be fetched, whatever the schema says.
_OFFLINE_REGISTRY: Registry[Any] = Registry(retrieve=_refuse_retrieval)


def is_host_component(name: object) -> bool:
    return isinstance(name, str) and name.startswith(HOST_COMPONENT_PREFIX)


def _is_array_index(token: str) -> bool:
    # RFC 6901: "0" or digits without a leading zero; ASCII only (int() rejects e.g. "²").
    return token.isascii() and token.isdigit() and (token == "0" or not token.startswith("0"))


def _read_pointer(document: Any, pointer: str) -> Any:
    if pointer == "":
        return document
    node = document
    for raw in pointer.split("/")[1:]:
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and token in node:
            node = node[token]
        elif isinstance(node, list) and _is_array_index(token) and int(token) < len(node):
            node = node[int(token)]
        else:
            return _MISSING
    return node


def host_component_problem(
    component: Mapping[str, Any],
    declaration: HostComponentDeclaration,
    data_model: Mapping[str, Any],
) -> tuple[str, str] | None:
    """``(relative path, message)`` for the first problem with a Host node, or None."""
    extra = sorted(set(component) - _NODE_KEYS)
    if extra:
        return "", f"Host component nodes do not take {', '.join(extra)}."
    props = component.get("props", {})
    if not isinstance(props, dict):
        return "/props", "Host component props must be an object."
    resolved: dict[str, Any] = {}
    for key, value in props.items():
        if isinstance(value, dict) and "path" in value:
            path = value["path"]
            if set(value) != {"path"} or not isinstance(path, str) or not path.startswith("/"):
                return f"/props/{key}", 'Host component bindings are {"path": "/absolute"}.'
            bound = _read_pointer(data_model, path)
            if bound is _MISSING:
                return f"/props/{key}", f"Binding {path!r} is not in the data model."
            resolved[key] = bound
        else:
            resolved[key] = value
    try:
        errors = sorted(
            Draft202012Validator(declaration.props_schema, registry=_OFFLINE_REGISTRY).iter_errors(
                resolved
            ),
            key=lambda error: list(error.absolute_path),
        )
    except Unresolvable:
        return (
            "/props",
            f"Component {declaration.name!r} has a props schema that cannot be checked.",
        )
    if errors:
        first = errors[0]
        suffix = "/".join(str(part) for part in first.absolute_path)
        return f"/props/{suffix}" if suffix else "/props", (
            f"Component {declaration.name!r} has invalid props: {first.message}"
        )
    actions = component.get("actions", {})
    if not isinstance(actions, dict):
        return "/actions", "Host component actions must be an object."
    for name, action in actions.items():
        if name not in declaration.actions:
            return f"/actions/{name}", (
                f"Component {declaration.name!r} does not declare action {name!r}."
            )
        event = action.get("event") if isinstance(action, dict) else None
        if (
            not isinstance(action, dict)
            or set(action) != {"event"}
            or not isinstance(event, dict)
            or event.get("name") != name
            or not set(event) <= {"name", "context"}
            or not isinstance(event.get("context", {}), dict)
        ):
            return f"/actions/{name}", f"Action {name!r} must fire the event {name!r}."
    expected = {"strategy": "replace_with_text", "text": declaration.fallback_text}
    if component.get("fallback") != expected:
        return "/fallback", "Host component fallback must be the declared fallback_text."
    return None


def declared_host_components(
    declarations: Iterable[HostComponentDeclaration] | None,
) -> dict[str, HostComponentDeclaration]:
    return {declaration.name: declaration for declaration in declarations or ()}


__all__ = [
    "HOST_COMPONENT_PREFIX",
    "declared_host_components",
    "host_component_problem",
    "is_host_component",
]
