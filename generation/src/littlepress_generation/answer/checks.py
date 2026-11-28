"""The compiler's exit check: every message it sends passes the catalog, properties included."""

from __future__ import annotations

from typing import Any

from littlepress_generation.a2ui.schema import validate_catalog_messages


class AnswerCompileError(ValueError):
    """The compiled answer failed catalog validation; nothing is returned rather than a broken surface."""


def check_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate messages against the catalog (component properties included) or raise."""

    errors = validate_catalog_messages(messages)
    if errors:
        raise AnswerCompileError("; ".join(f"{error.path}: {error.message[:300]}" for error in errors[:3]))
    return messages
