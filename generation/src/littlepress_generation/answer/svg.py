"""Turn an ``<svg>`` written in an LP-MDX answer into a script-block program that draws it.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from typing import cast

from ._core import clean_text, parse_core_error, rust_core

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
DEFAULT_FALLBACK = "Image"
MAX_NODES = 4000
MAX_DEPTH = 64
MAX_USE_DEPTH = 8


class SvgError(ValueError):
    """The markup cannot become a drawing; ``code`` is ``script_invalid`` or ``script_limit``."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


def svg_program(markup: str) -> tuple[str, str]:
    try:
        return cast(tuple[str, str], rust_core.svg_program(clean_text(markup)))
    except ValueError as exc:
        err = parse_core_error(exc)
        raise SvgError(err["code"] or "script_invalid", err["message"]) from None


def svg_fallback(markup: str) -> str:
    return cast(str, rust_core.svg_fallback(clean_text(markup)))


__all__ = ["DEFAULT_FALLBACK", "MAX_DEPTH", "MAX_NODES", "MAX_USE_DEPTH", "SvgError", "svg_fallback", "svg_program"]
