"""What an LP-MDX ``<download>`` may save, and the name it saves under.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any, Literal, cast

from ._core import clean_text, dump_core_json, rust_core

DEFAULT_FILENAME = "download"
MAX_FILENAME_BASE = 80
Shape = Literal["objects", "rows"]


def safe_filename(name: str, format: str) -> str:
    return cast(str, rust_core.safe_filename(clean_text(name), clean_text(format)))


def table_shape(value: Any) -> Shape | None:
    try:
        encoded = dump_core_json(value)
    except TypeError:
        return None
    result = rust_core.table_shape(encoded)
    if result in ("objects", "rows"):
        return cast(Shape, result)
    return None


def unicode_clash(rows: Iterable[Mapping[str, Any]], columns: Sequence[str]) -> str | None:
    encoded = dump_core_json(list(rows))
    return cast(str | None, rust_core.unicode_clash(encoded, [clean_text(col) for col in columns]))


def leading_bom(rows: Sequence[Any], columns: Sequence[str]) -> bool:
    encoded = dump_core_json(list(rows))
    return cast(bool, rust_core.leading_bom(encoded, [clean_text(col) for col in columns]))


def exported(path: str, exports: Sequence[str]) -> bool:
    return cast(bool, rust_core.exported(clean_text(path), [clean_text(e) for e in exports]))


__all__ = [
    "DEFAULT_FILENAME",
    "MAX_FILENAME_BASE",
    "Shape",
    "exported",
    "leading_bom",
    "safe_filename",
    "table_shape",
    "unicode_clash",
]
