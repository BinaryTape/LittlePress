"""Small RFC 6901 reader shared by A2UI validation and layout planning."""

from __future__ import annotations

from typing import Any

MISSING = object()


def resolve_pointer(document: Any, pointer: str) -> Any:
    """Resolve an absolute JSON Pointer, returning ``MISSING`` when it dangles."""

    if pointer == "":
        return document
    if not pointer.startswith("/"):
        return MISSING
    current: Any = document
    for raw_token in pointer.lstrip("/").split("/"):
        token = raw_token.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict):
            if token not in current:
                return MISSING
            current = current[token]
        elif isinstance(current, list):
            if not token.lstrip("-").isdigit():
                return MISSING
            index = int(token)
            if index < 0 or index >= len(current):
                return MISSING
            current = current[index]
        else:
            return MISSING
    return current


def pointer_exists(document: Any, pointer: str) -> bool:
    """Return whether an absolute JSON Pointer resolves inside ``document``."""

    return resolve_pointer(document, pointer) is not MISSING
