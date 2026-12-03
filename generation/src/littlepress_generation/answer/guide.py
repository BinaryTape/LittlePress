"""The LP-MDX authoring guide: what a model reads before it writes an LP-MDX answer.

The shared Rust core renders it from the same tag registry the compiler checks every tag
against, so the guide and the compiler cannot disagree. The guide is static: it names no Host
action and no data key. The Host appends its own section below it (its instructions, the actions
an answer may name and the keys of ``data``); the Host SDKs render that section.
"""

from __future__ import annotations

from functools import lru_cache
from typing import cast

from ._core import rust_core


@lru_cache(maxsize=1)
def authoring_guide() -> str:
    """The guide as Markdown, the same text on every call."""
    return cast(str, rust_core.authoring_guide())


def authoring_guide_sha256() -> str:
    return cast(str, rust_core.authoring_guide_sha256())
