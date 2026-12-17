"""Thin bridge to the Rust `_littlepress_answer_core` PyO3 extension."""

from __future__ import annotations

import base64
from collections.abc import Callable, Mapping, Sequence
from functools import lru_cache
import json
import math
import re
from typing import Any

import _littlepress_answer_core as rust_core
from littlepress_contracts.contracts import (
    AnswerAction,
    AnswerEntity,
    AnswerSource,
    UnusablePayloadSchema,
    validate_payload_instance,
)
from pydantic import BaseModel

from .checks import AnswerCompileError
from .highlight import code_tokens
from .scripts import CheckSession

MAX_DIAGNOSTICS = 32
_MAY_HAVE_SCRIPT_RE = re.compile(r"<(?:script-block|svg)", re.IGNORECASE)


def may_have_script(text: str) -> bool:
    """Fast check for whether `text` could contain a `<script-block>` or `<svg>` tag."""
    return _MAY_HAVE_SCRIPT_RE.search(text) is not None


def clean_text(text: str) -> str:
    """Make `text` encodable as UTF-8 for the Rust core.

    A Python `str` may hold lone surrogates (for example a provider splitting an emoji escape
    across deltas); PyO3 refuses those. Adjacent high and low halves are rejoined, and any
    remaining lone half becomes U+FFFD. Well-formed text is returned as is.
    """
    if text.isascii():
        return text
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return text


def sanitize_json(value: Any) -> Any:
    """Make arbitrary Python data JSON-serializable while preserving invalid-number rejection."""
    if isinstance(value, float):
        if not math.isfinite(value):
            return {"__lp_non_finite__": True}
        return value
    if isinstance(value, dict):
        return {str(k): sanitize_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [sanitize_json(item) for item in value]
    return value


def dump_core_json(value: Any, *, sanitize: bool = True) -> str:
    """Serialize `value` as valid UTF-8 JSON for the Rust core (no lone surrogates, no NaN/Inf)."""
    encoded = json.dumps(
        sanitize_json(value) if sanitize else value,
        allow_nan=False,
        ensure_ascii=False,
    )
    return clean_text(encoded)


def dump_models(items: Sequence[Any] | None) -> list[Any]:
    if not items:
        return []
    return [
        item.model_dump(mode="json") if isinstance(item, BaseModel) else sanitize_json(item)
        for item in items
    ]


@lru_cache(maxsize=256)
def highlight_callback(code: str, language: str) -> str | None:
    tokens = code_tokens(code, language)
    return dump_core_json(tokens, sanitize=False) if tokens else None


def validate_payload_callback(schema_json: str, payload_json: str) -> str | None:
    schema = json.loads(schema_json)
    payload = json.loads(payload_json)
    try:
        issue = validate_payload_instance(schema, payload)
    except UnusablePayloadSchema:
        return "payload"
    return f"payload: {issue.rule}" if issue is not None else None


def make_script_callback(session: CheckSession) -> Callable[[str], str]:
    def check(program: str) -> str:
        result = session.check(program)
        return dump_core_json(
            {
                "status": result.status,
                "compiled_base64": (
                    base64.b64encode(result.compiled).decode("ascii")
                    if result.compiled is not None
                    else None
                ),
                "runtime": result.runtime,
                "code": result.code,
            },
            sanitize=False,
        )

    return check


def serialize_lpmdx_options(
    *,
    final: bool,
    actions: Sequence[AnswerAction] | None = None,
    data: Mapping[str, Any] | None = None,
    sources: Sequence[AnswerSource] | None = None,
    entities: Sequence[AnswerEntity] | None = None,
    exports: Sequence[str] | None = None,
    defer_typeset: bool = True,
) -> str:
    raw_data: Any = data if isinstance(data, dict) else (dict(data) if data is not None else {})
    payload: dict[str, Any] = {
        "final_frame": final,
        "actions": dump_models(actions),
        "data": raw_data,
        "sources": dump_models(sources),
        "entities": dump_models(entities),
        "exports": list(exports or ()),
        "defer_typeset": defer_typeset,
    }
    try:
        return dump_core_json(payload, sanitize=False)
    except ValueError:
        # NaN / Infinity: replace with the sanitized marker form and retry.
        payload["data"] = sanitize_json(raw_data)
        return dump_core_json(payload, sanitize=False)
    except TypeError as exc:
        # `sanitize_json` does not coerce Decimal, datetime, set, ...; report it as a
        # compile error instead of leaking a bare TypeError to callers.
        raise AnswerCompileError(f"answer data is not JSON-serializable: {exc}") from exc


def parse_core_error(exc: ValueError) -> dict[str, str]:
    try:
        parsed = json.loads(str(exc))
        if isinstance(parsed, dict):
            return {
                "code": str(parsed.get("code", "")),
                "path": str(parsed.get("path", "")),
                "message": str(parsed.get("message", str(exc))),
            }
    except ValueError:
        pass
    return {"code": "", "path": "", "message": str(exc)}


__all__ = [
    "MAX_DIAGNOSTICS",
    "clean_text",
    "dump_core_json",
    "dump_models",
    "highlight_callback",
    "make_script_callback",
    "may_have_script",
    "parse_core_error",
    "rust_core",
    "sanitize_json",
    "serialize_lpmdx_options",
    "validate_payload_callback",
]
