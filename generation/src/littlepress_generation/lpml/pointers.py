"""Small RFC 6901 resolver shared by the public authoring compiler."""

from __future__ import annotations

import re
from collections.abc import Iterator
from typing import Any

from littlepress_contracts.contracts import has_text

from .surface import FoundationCompileError


MISSING = object()

# ASCII decimal only, no leading zeros. `str.isdigit()` would also accept
# Unicode digits such as U+0661, which `int()` may resolve to a different
# element than the TypeScript implementation, or reject outright (U+00B2).
_ARRAY_INDEX = re.compile(r"0|[1-9][0-9]*")


def resolve_json_pointer(document: Any, pointer: str) -> Any:
    if pointer == "":
        return document
    if not pointer.startswith("/"):
        raise ValueError("JSON Pointer must be empty or begin with '/'.")
    current = document
    for raw_token in pointer[1:].split("/"):
        token = _decode_token(raw_token)
        if isinstance(current, dict):
            if token not in current:
                return MISSING
            current = current[token]
            continue
        if isinstance(current, list):
            if _ARRAY_INDEX.fullmatch(token) is None:
                return MISSING
            index = int(token)
            if index >= len(current):
                return MISSING
            current = current[index]
            continue
        return MISSING
    return current


def _decode_token(token: str) -> str:
    if "~" not in token:
        return token
    index = 0
    while index < len(token):
        if token[index] == "~":
            if index + 1 >= len(token) or token[index + 1] not in "01":
                raise ValueError("JSON Pointer contains an invalid '~' escape.")
            index += 1
        index += 1
    return token.replace("~1", "/").replace("~0", "~")


def is_tool_array(data: Any) -> bool:
    """Only a pure array of tool envelopes has a named top-level address space."""
    return (
        isinstance(data, list)
        and bool(data)
        and all(isinstance(item, dict) and isinstance(item.get("tool"), str) for item in data)
        and any(any(key in item for key in ("result", "error", "arguments")) for item in data)
    )


def canonical_pointer(
    data: Any, pointer: str, *, strict_tools: bool = False
) -> tuple[str, str | None]:
    """Resolve a tool name while retaining Report's explicit positional fallback.

    Strict Widget mode refuses numeric tool selection and ambiguous names. Ordinary
    business arrays, including mixed arrays, keep standard RFC 6901 positions.
    """
    if not pointer or not pointer.startswith("/"):
        return pointer, None
    tokens = pointer[1:].split("/")
    if not strict_tools and not isinstance(data, list):
        return pointer, None
    try:
        name = _decode_token(tokens[0])
    except ValueError:
        if not strict_tools:
            return pointer, None
        raise
    if strict_tools:
        if not is_tool_array(data):
            return pointer, None
        if _ARRAY_INDEX.fullmatch(name):
            return pointer, "Tool arrays must be addressed by a unique tool name, not a number."
        calls = [(index, item.get("tool")) for index, item in enumerate(data)]
    else:
        if _ARRAY_INDEX.fullmatch(name) or not isinstance(data, list):
            return pointer, None
        calls = [
            (index, item["tool"])
            for index, item in enumerate(data)
            if isinstance(item, dict) and isinstance(item.get("tool"), str) and "result" in item
        ]
    matches = [index for index, tool in calls if tool == name]
    if not matches:
        return pointer, "Named tool source is missing." if strict_tools else None
    if len(matches) > 1:
        if strict_tools:
            return pointer, "Named tool source is ambiguous; provide uniquely named object keys."
        places = ", ".join(f"/{index}" for index in matches)
        return pointer, (
            f'names "{name}", which was called {len(matches)} times ({places}); point at one call by its '
            f"number, such as /{matches[0]}/result."
        )
    if strict_tools and (not isinstance(name, str) or not has_text(name) or name.isdecimal()):
        return pointer, "Tool names must be nonempty and nonnumeric."
    return "/" + "/".join([str(matches[0]), *tokens[1:]]), None


def read_source(data: Any, pointer: str, *, strict_tools: bool = True) -> Any:
    """Read request data at a source pointer, or return ``MISSING`` when nothing is there.

    This is the only reader of request data by pointer. A pure tool-call array is
    addressed by a unique tool name, such as ``/sales/result/total``; ordinary arrays
    keep RFC 6901 positions. ``strict_tools=False`` keeps Report's explicit positional
    fallback. A missing, ambiguous or numeric tool name raises ``FoundationCompileError``
    with code ``invalid_tool_source``; a malformed pointer raises ``ValueError``.
    Values inside a row that was already read are ordinary JSON and use
    ``resolve_json_pointer`` directly.
    """
    canonical, problem = canonical_pointer(data, pointer, strict_tools=strict_tools)
    if problem:
        raise FoundationCompileError("invalid_tool_source", pointer, problem)
    return resolve_json_pointer(data, canonical)


#: Names the Widget compiler adds to a request's data start with this, so a message that lists
#: what the data holds can leave them out.
PRIVATE_PREFIX = "__littlepress_"


def pointer_token(name: str) -> str:
    """An object key as one level of a pointer."""
    return name.replace("~", "~0").replace("/", "~1")


def named_tools(data: Any) -> Any:
    """Tool calls the way a source pointer addresses them: each call under its unique tool name.

    Any other data comes back as it is. A tool called more than once has no name to go by.
    """
    if not is_tool_array(data):
        return data
    names = [item["tool"] for item in data]
    return {item["tool"]: item for item in data if names.count(item["tool"]) == 1}


def source_values(data: Any, *, lists: bool = False) -> Iterator[tuple[str, Any]]:
    """The pointer and value of everything below ``data`` that is not an object, in source order.

    A list is one value, unless ``lists`` asks for what it holds.
    """
    stack: list[tuple[str, Any]] = [("", data)]
    while stack:
        pointer, value = stack.pop()
        if isinstance(value, dict):
            children = [(pointer_token(str(key)), child) for key, child in value.items()]
        elif lists and isinstance(value, list):
            children = [(str(index), child) for index, child in enumerate(value)]
        else:
            if pointer or isinstance(value, list):
                yield pointer, value
            continue
        stack.extend((f"{pointer}/{token}", child) for token, child in reversed(children))


__all__ = [
    "MISSING",
    "PRIVATE_PREFIX",
    "canonical_pointer",
    "is_tool_array",
    "named_tools",
    "pointer_token",
    "read_source",
    "resolve_json_pointer",
    "source_values",
]
