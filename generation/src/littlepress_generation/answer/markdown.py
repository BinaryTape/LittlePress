"""Compile Markdown into A2UI whole-answer components.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
import json
from typing import Any, cast

from ._core import clean_text, dump_core_json, highlight_callback, rust_core

RICH_TEXT = "LPRichText_Default"
LIST = "LPList_Default"
LIST_ITEM = "LPListItem_Default"
TABLE = "LPTable_Default"
CODE_BLOCK = "LPCodeBlock_Default"
BLOCKQUOTE = "LPBlockquote_Default"
MATH = "LPMath_Default"
DIVIDER = "LPDivider_Default"
STACK = "LPStack_Default"
IMAGE = "LPImage_Default"

ANSWER_COMPONENTS = frozenset({RICH_TEXT, LIST, LIST_ITEM, TABLE, CODE_BLOCK, BLOCKQUOTE, MATH, DIVIDER, STACK, IMAGE})

MAX_SPAN_LENGTH = 4_000



@dataclass
class Compiled:
    """The compiled blocks of one answer: top-level ids in order and every component by id."""

    top: list[str] = field(default_factory=list)
    components: dict[str, dict[str, Any]] = field(default_factory=dict)
    data: dict[str, Any] = field(default_factory=dict)
    diagnostics: list[dict[str, str]] = field(default_factory=list)
    open_last: bool = True
    scripts: dict[str, bytes] = field(default_factory=dict)
    math_overflow: list[dict[str, Any]] = field(default_factory=list)

    def ordered(self) -> list[dict[str, Any]]:
        return list(self.components.values())


def compiled_from_core_json(raw: str) -> Compiled:
    payload = json.loads(raw)
    components: dict[str, dict[str, Any]] = payload.get("components", {})
    raw_scripts: dict[str, str] = payload.get("scripts", {})
    scripts_bytes = {
        key: base64.b64decode(val) for key, val in raw_scripts.items() if isinstance(val, str)
    }
    overflow_ids: list[str] = payload.get("math_overflow", [])
    math_overflow = [components[cid] for cid in overflow_ids if cid in components]
    return Compiled(
        top=list(payload.get("top", [])),
        components=components,
        data=payload.get("data", {}),
        diagnostics=payload.get("diagnostics", []),
        open_last=bool(payload.get("open_last", True)),
        scripts=scripts_bytes,
        math_overflow=math_overflow,
    )


def compile_markdown(text: str) -> Compiled:
    raw = rust_core.compile_partial(
        clean_text(text),
        "markdown",
        json.dumps({"final_frame": True}),
        highlight_callback,
    )
    return compiled_from_core_json(raw)


def link_target(href: str) -> str | None:
    return cast(str | None, rust_core.link_target(clean_text(href)))


def plain_text(component: dict[str, Any]) -> str:
    return cast(str, rust_core.plain_text(dump_core_json(component)))


__all__ = [
    "ANSWER_COMPONENTS",
    "BLOCKQUOTE",
    "CODE_BLOCK",
    "DIVIDER",
    "IMAGE",
    "LIST",
    "LIST_ITEM",
    "MATH",
    "MAX_SPAN_LENGTH",
    "RICH_TEXT",
    "STACK",
    "TABLE",
    "Compiled",
    "compile_markdown",
    "compiled_from_core_json",
    "link_target",
    "plain_text",
]
