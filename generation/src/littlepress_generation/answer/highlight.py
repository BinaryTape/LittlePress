"""Split a finished code block into coloured tokens, so renderers need no highlighter.

Renderers only colour each token by its kind with the style pack's colours; the kinds are
the ten in ``LPCodeBlock_Default``. Tokens always spell the code exactly; if they would not
(an unknown language, a lexer that rewrites whitespace, too many tokens) the block gets
none and is drawn plain.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from pygments.lexers import get_lexer_by_name
from pygments.token import Comment, Keyword, Name, Number, Operator, Punctuation, String, _TokenType
from pygments.util import ClassNotFound

MAX_TOKENS = 8000

_KINDS: tuple[tuple[_TokenType, str], ...] = (
    (Comment, "comment"),
    (Keyword.Type, "type"),
    (Keyword, "keyword"),
    (String, "string"),
    (Number, "number"),
    (Name.Function, "function"),
    (Name.Builtin, "function"),
    (Name.Class, "type"),
    (Name, "variable"),
    (Operator, "operator"),
    (Punctuation, "punctuation"),
)


def _kind(token_type: _TokenType) -> str:
    for parent, kind in _KINDS:
        if token_type in parent:
            return kind
    return "plain"


@lru_cache(maxsize=256)
def _tokens(code: str, language: str) -> tuple[tuple[str, str], ...] | None:
    try:
        lexer = get_lexer_by_name(language, stripnl=False, stripall=False, ensurenl=False)
    except ClassNotFound:
        return None
    merged: list[list[str]] = []
    for token_type, text in lexer.get_tokens(code):
        if not text:
            continue
        kind = _kind(token_type)
        if merged and merged[-1][1] == kind:
            merged[-1][0] += text
        else:
            merged.append([text, kind])
    if len(merged) > MAX_TOKENS or "".join(text for text, _ in merged) != code:
        return None
    return tuple((text, kind) for text, kind in merged)


def code_tokens(code: str, language: str | None) -> list[dict[str, Any]] | None:
    """The tokens of ``code`` in ``language``, or None when it should be drawn plain."""

    if not language:
        return None
    tokens = _tokens(code, language.lower())
    return None if tokens is None else [{"text": text, "kind": kind} for text, kind in tokens]
