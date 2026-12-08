"""Compile a Markdown answer into the whole-answer components.

The renderers never parse Markdown: this module is the one place that reads it, so Web,
Compose and SwiftUI draw the same tree. Raw HTML is not interpreted (it stays literal
text). Absolute link targets are offered to the Host. Executable targets keep their
words and lose the tap.

Ids follow the order blocks appear: top-level blocks are ``b1``, ``b2`` …; a child takes
its parent's id, a kind letter and a count, for example ``b3.i1.p1`` for the first
paragraph in the first item of list ``b3``. Text appended later never renumbers what came
before it, which is what lets a stream replace one block in place.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
import re
from typing import Any
from unicodedata import category, east_asian_width

from markdown_it import MarkdownIt
from markdown_it.parser_inline import RuleFuncInlineType
from markdown_it.rules_core import block as core_block
from markdown_it.rules_core import normalize as core_normalize
from markdown_it.rules_core.state_core import StateCore
from markdown_it.rules_inline import emphasis, strikethrough
from markdown_it.rules_inline.state_inline import StateInline
from markdown_it.token import Token
from mdit_py_plugins.dollarmath import dollarmath_plugin

from .highlight import code_tokens
from .host_values import image_reference, link_reference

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

#: Components this compiler emits; the Atlas Chat Answer browse scope lists the same set.
ANSWER_COMPONENTS = frozenset({RICH_TEXT, LIST, LIST_ITEM, TABLE, CODE_BLOCK, BLOCKQUOTE, MATH, DIVIDER, STACK, IMAGE})

MAX_TABLE_COLUMNS = 16
MAX_TABLE_ROWS = 200
MAX_CODE_LENGTH = 20000
MAX_MATH_LENGTH = 2000
MAX_SPAN_LENGTH = 4000
MAX_SPANS = 400
MAX_CELL_SPANS = 200
_LANGUAGE = re.compile(r"^[A-Za-z0-9_+#.-]{1,32}$")
_TASK = re.compile(r"^\[([ xX])\][ \t]+")
_ALIGN = {"left": "start", "center": "center", "right": "end"}
_MARK_TOKENS = {"strong": "bold", "em": "italic", "s": "strikethrough"}


# These marks are ambiguous in Unicode but commonly used as Chinese punctuation.
_CJK_AMBIGUOUS_PUNCTUATION = frozenset("“”‘’—…")


def _is_cjk_punctuation(character: str) -> bool:
    return character in _CJK_AMBIGUOUS_PUNCTUATION or (
        category(character).startswith("P") and east_asian_width(character) in {"W", "F"}
    )


def _with_cjk_boundaries(tokenize: RuleFuncInlineType) -> RuleFuncInlineType:
    """Allow CJK punctuation inside asterisks and double tildes."""

    def rule(state: StateInline, silent: bool) -> bool:
        start = state.pos
        if silent or state.src[start] not in "*~":
            return tokenize(state, silent)
        first_delimiter = len(state.delimiters)
        if not tokenize(state, silent):
            return False
        end = state.pos
        if start == 0 or end >= state.posMax or len(state.delimiters) == first_delimiter:
            return True

        before, after = state.src[start - 1], state.src[end]
        # The upstream rule creates the delimiter run. Adjust only its two
        # boundaries so the normal pairing and precedence rules still apply.
        opens = _is_cjk_punctuation(after)
        closes = _is_cjk_punctuation(before)
        if opens or closes:
            for delimiter in state.delimiters[first_delimiter:]:
                delimiter.open = delimiter.open or opens
                delimiter.close = delimiter.close or closes
        return True

    return rule


def _parser(*, lpmdx: bool = False) -> MarkdownIt:
    # CommonMark plus GFM tables and strikethrough; `html` stays off so raw HTML is text.
    md = MarkdownIt("commonmark", {"html": False, "linkify": False, "typographer": False})
    md.enable(["table", "strikethrough"])
    md.inline.ruler.at("emphasis", _with_cjk_boundaries(emphasis.tokenize))
    md.inline.ruler.at("strikethrough", _with_cjk_boundaries(strikethrough.tokenize))
    if lpmdx:
        # LP-MDX typesets inline formulas, so `$` follows Pandoc: no space inside the dollars and
        # no digit after the closing one (`$5 and $10` stays text), and `$$…$$` in a sentence is
        # one display formula rather than an inline one between two stray dollars.
        md.use(dollarmath_plugin, allow_space=False, allow_digits=False, double_inline=True)
    else:
        md.use(dollarmath_plugin, allow_space=True, double_inline=False)
    # Parse every link target as a link so its words are kept; `inline_spans` decides which
    # targets may be tapped. markdown-it would otherwise leave `[words](file:…)` as source.
    md.validateLink = lambda url: True  # type: ignore[method-assign]
    return md


_MD = _parser()


def _lpmdx_parser() -> MarkdownIt:
    # LP-MDX nests Markdown inside indented component tags, so (as in MDX) four leading spaces
    # never start a code block; fenced code is the only code block.
    md = _parser(lpmdx=True)
    md.disable("code")
    return md


_MDX = _lpmdx_parser()

#: An LP-MDX inline tag stands in the Markdown source as SENTINEL_OPEN, its index, SENTINEL_CLOSE.
#: The two characters are private-use code points markdown-it treats as plain text.
SENTINEL_OPEN = "\ue000"
SENTINEL_CLOSE = "\ue001"
_SENTINEL = re.compile("\ue000([0-9]+)\ue001")


@dataclass(frozen=True)
class InlineTag:
    """What one LP-MDX inline tag does to the text after it.

    ``action`` is ``mark+`` / ``mark-`` (``value`` names the mark) or ``link+`` / ``link-``
    (``value`` is a tappable URL, or ``None`` for a link that keeps its words only).
    ``source`` is the tag as written, put back wherever Markdown shows text literally.
    """

    action: str
    value: str | None
    source: str


@dataclass
class Compiled:
    """The blocks of one answer: top-level ids in order and every component by id.

    ``data`` holds what LP-MDX components read from the data model (``answer``: image
    addresses and written-out options; ``data``: what they use of the Host's data and their
    local state); ``diagnostics`` the LP-MDX notes for the Host; ``open_last`` says whether
    the last top-level block may still grow while streaming. Markdown answers leave them empty.
    """

    top: list[str] = field(default_factory=list)
    components: dict[str, dict[str, Any]] = field(default_factory=dict)
    data: dict[str, Any] = field(default_factory=dict)
    diagnostics: list[dict[str, str]] = field(default_factory=list)
    open_last: bool = True
    #: LP-MDX script blocks' compiled programs by asset key, for the blocks drawn.
    scripts: dict[str, bytes] = field(default_factory=dict)
    #: LP-MDX block formulas too long for ``LPMath_Default``, shown as code: the first code block of each.
    math_overflow: list[dict[str, Any]] = field(default_factory=list)

    def ordered(self) -> list[dict[str, Any]]:
        return list(self.components.values())


def compile_markdown(text: str) -> Compiled:
    """Compile a whole Markdown answer. Every block is complete."""

    tokens = _MD.parse(text)
    compiled = Compiled()
    _Builder(compiled).blocks(tokens, 0, len(tokens), parent=None)
    return compiled


def top_level_ranges(text: str, *, parser: MarkdownIt = _MD) -> list[tuple[int, int]]:
    """Line ranges ``[start, end)`` of the top-level blocks, in order (for streaming)."""

    # Only the block pass: inline parsing (about half of a full parse) never changes a block's lines.
    state = StateCore(text, parser, {})
    core_normalize(state)
    core_block(state)
    ranges: list[tuple[int, int]] = []
    for token in state.tokens:
        if token.level == 0 and token.map is not None and token.nesting in (0, 1):
            ranges.append((token.map[0], token.map[1]))
    return ranges


class _Builder:
    def __init__(self, out: Compiled, tags: Sequence[InlineTag] = (), *, math: bool = False) -> None:
        self.out = out
        self.counts: dict[str, int] = {}
        #: LP-MDX inline tags by sentinel index; empty for a Markdown answer.
        self.tags = tags
        #: LP-MDX: inline formulas become spans for the typesetter (``typeset.py``), not text.
        self.math = math

    def restore(self, text: str) -> str:
        """Text with every inline-tag sentinel turned back into the tag as written."""

        if not self.tags or SENTINEL_OPEN not in text:
            return text
        return _SENTINEL.sub(lambda match: _tag_at(self.tags, match).source, text)

    def spans(self, children: list[Token]) -> list[dict[str, Any]]:
        return inline_spans(children, self.tags, math=self.math)

    def _id(self, parent: str | None, kind: str) -> str:
        # Top-level blocks share one count (b1, b2 …); children count per kind (p1, l1 …).
        key = "/" if parent is None else f"{parent}/{kind}"
        self.counts[key] = self.counts.get(key, 0) + 1
        number = self.counts[key]
        return f"b{number}" if parent is None else f"{parent}.{kind}{number}"

    def _add(self, parent: str | None, component: dict[str, Any]) -> str:
        self.out.components[component["id"]] = component
        if parent is None:
            self.out.top.append(component["id"])
        return str(component["id"])

    # The kind letters keep sibling ids readable: p paragraph, h heading, l list, i item,
    # t table, c code, q quote, m math, d divider.
    def blocks(self, tokens: list[Token], start: int, end: int, parent: str | None) -> list[str]:
        ids: list[str] = []
        index = start
        while index < end:
            token = tokens[index]
            kind = token.type
            if kind == "paragraph_open":
                inline = tokens[index + 1]
                children = inline.children or []
                if len(children) == 1 and children[0].type == "image":
                    image = children[0]
                    source = image_reference(self.restore(str(image.attrGet("src") or "")))
                    if source is not None:
                        ids.append(self._add(parent, {
                            "id": self._id(parent, "v"), "component": IMAGE, "source": source,
                            "alt": _plain(self.spans(image.children or [])), "ratio": "wide",
                        }))
                        index = _close(tokens, index) + 1
                        continue
                content = self.spans(children)
                # A paragraph with more spans than one component holds continues as the next paragraph.
                for start in range(0, len(content), MAX_SPANS):
                    block_id = self._id(parent, "p")
                    ids.append(self._add(parent, {
                        "id": block_id, "component": RICH_TEXT, "role": "body", "content": content[start:start + MAX_SPANS],
                    }))
                index = _close(tokens, index) + 1
            elif kind == "heading_open":
                level = int(token.tag[1])
                content = self.spans(tokens[index + 1].children or [])
                if content:
                    block_id = self._id(parent, "h")
                    role = "title" if level == 1 else "heading"
                    ids.append(self._add(parent, {
                        "id": block_id, "component": RICH_TEXT, "role": role, "content": content, "headingLevel": level,
                    }))
                index = _close(tokens, index) + 1
            elif kind in ("bullet_list_open", "ordered_list_open"):
                close = _close(tokens, index)
                ids.append(self._list(tokens, index, close, parent))
                index = close + 1
            elif kind == "blockquote_open":
                close = _close(tokens, index)
                block_id = self._id(parent, "q")
                component: dict[str, Any] = {"id": block_id, "component": BLOCKQUOTE, "children": []}
                self._add(parent, component)
                component["children"] = self.blocks(tokens, index + 1, close, block_id)
                if not component["children"]:
                    self._drop(parent, block_id)
                else:
                    ids.append(block_id)
                index = close + 1
            elif kind in ("fence", "code_block"):
                if token.content.strip():
                    language = (token.info or "").strip().split(" ")[0] if kind == "fence" else ""
                    code = self.restore(token.content)
                    ids.extend(self._code(parent, code, language if language and _LANGUAGE.match(language) else None))
                index += 1
            elif kind == "math_block":
                tex = self.restore(token.content).strip()
                if tex and len(tex) <= MAX_MATH_LENGTH:
                    block_id = self._id(parent, "m")
                    ids.append(self._add(parent, {"id": block_id, "component": MATH, "tex": tex}))
                elif tex:
                    # Too long to typeset as one formula: show every character of its source.
                    shown = self._code(parent, tex + "\n", "latex")
                    if self.math:
                        # LP-MDX reports it like any formula over a limit (typeset.typeset_formulas).
                        self.out.math_overflow.append(self.out.components[shown[0]])
                    ids.extend(shown)
                index += 1
            elif kind == "hr":
                block_id = self._id(parent, "d")
                ids.append(self._add(parent, {"id": block_id, "component": DIVIDER, "emphasis": "normal"}))
                index += 1
            elif kind == "table_open":
                close = _close(tokens, index)
                ids.extend(self._table(tokens, index, close, parent))
                index = close + 1
            else:
                index += 1
        return ids

    def _code(self, parent: str | None, code: str, language: str | None) -> list[str]:
        """One code block, or several in a row at line breaks when it is longer than one may be."""

        chunks: list[str] = []
        current = ""
        for line in code.splitlines(keepends=True):
            while len(line) > MAX_CODE_LENGTH:
                if current:
                    chunks.append(current)
                    current = ""
                chunks.append(line[:MAX_CODE_LENGTH])
                line = line[MAX_CODE_LENGTH:]
            if len(current) + len(line) > MAX_CODE_LENGTH:
                chunks.append(current)
                current = ""
            current += line
        if current:
            chunks.append(current)
        ids = []
        for chunk in chunks:
            block_id = self._id(parent, "c")
            component: dict[str, Any] = {"id": block_id, "component": CODE_BLOCK, "code": chunk}
            if language:
                component["language"] = language
                tokens = code_tokens(chunk, language)
                if tokens:
                    component["tokens"] = tokens
            ids.append(self._add(parent, component))
        return ids

    def _drop(self, parent: str | None, block_id: str) -> None:
        self.out.components.pop(block_id, None)
        if parent is None and self.out.top and self.out.top[-1] == block_id:
            self.out.top.pop()

    def _list(self, tokens: list[Token], start: int, close: int, parent: str | None) -> str:
        opening = tokens[start]
        ordered = opening.type == "ordered_list_open"
        block_id = self._id(parent, "l")
        component: dict[str, Any] = {"id": block_id, "component": LIST, "ordered": ordered, "children": []}
        if ordered:
            component["start"] = int(opening.attrGet("start") or 1)
        self._add(parent, component)
        index = start + 1
        while index < close:
            if tokens[index].type == "list_item_open":
                item_close = _close(tokens, index)
                item_id = self._id(block_id, "i")
                item: dict[str, Any] = {"id": item_id, "component": LIST_ITEM, "children": []}
                self._add(block_id, item)
                checked = _take_task_marker(tokens, index + 1, item_close)
                if checked is not None:
                    item["checked"] = checked
                item["children"] = self.blocks(tokens, index + 1, item_close, item_id)
                if not item["children"]:
                    # An empty item still shows its bullet, so it gets an empty-looking line.
                    text_id = self._id(item_id, "p")
                    self._add(item_id, {"id": text_id, "component": RICH_TEXT, "role": "body", "content": [{"text": " "}]})
                    item["children"] = [text_id]
                component["children"].append(item_id)
                index = item_close + 1
            else:
                index += 1
        return block_id

    def _table(self, tokens: list[Token], start: int, close: int, parent: str | None) -> list[str]:
        header: list[list[dict[str, Any]]] = []
        rows: list[list[dict[str, Any]]] = []
        aligns: list[str] = []
        section = "body"
        row: list[dict[str, Any]] | None = None
        for index in range(start + 1, close):
            token = tokens[index]
            if token.type == "thead_open":
                section = "head"
            elif token.type == "tbody_open":
                section = "body"
            elif token.type == "tr_open":
                row = []
            elif token.type == "tr_close" and row is not None:
                (header if section == "head" else rows).append(row)
                row = None
            elif token.type in ("th_open", "td_open") and row is not None:
                style = str(token.attrGet("style") or "")
                match = re.search(r"text-align:(left|center|right)", style)
                if section == "head":
                    aligns.append(_ALIGN[match.group(1)] if match else "start")
                inline = tokens[index + 1]
                row.append({"content": self.spans(inline.children or []) if inline.type == "inline" else []})
        columns = len(aligns) or max((len(r) for r in rows), default=1)
        block_id = self._id(parent, "t")
        crowded = any(len(cell["content"]) > MAX_CELL_SPANS for row in header + rows for cell in row)
        if columns > MAX_TABLE_COLUMNS or len(rows) > MAX_TABLE_ROWS or not rows or crowded:
            # Too big (or no body) for the table component: keep every cell's words as text.
            source = "\n".join(" · ".join(_plain(cell["content"]) for cell in r) for r in header + rows) or " "
            content = [{"text": source[i:i + MAX_SPAN_LENGTH]} for i in range(0, len(source), MAX_SPAN_LENGTH)]
            self._add(parent, {"id": block_id, "component": RICH_TEXT, "role": "body", "content": content[:MAX_SPANS]})
            ids = [block_id]
            for begin in range(MAX_SPANS, len(content), MAX_SPANS):
                more = self._id(parent, "t")
                ids.append(self._add(parent, {"id": more, "component": RICH_TEXT, "role": "body", "content": content[begin:begin + MAX_SPANS]}))
            return ids
        component = {
            "id": block_id, "component": TABLE,
            "columns": [{"align": align} for align in (aligns or ["start"] * columns)],
            "rows": rows,
        }
        if header:
            component["header"] = header
        self._add(parent, component)
        return [block_id]


def _close(tokens: list[Token], start: int) -> int:
    """Index of the token that closes ``tokens[start]``."""

    depth = 0
    for index in range(start, len(tokens)):
        depth += tokens[index].nesting
        if depth == 0:
            return index
    return len(tokens) - 1


def _take_task_marker(tokens: list[Token], start: int, end: int) -> bool | None:
    """Strip a leading ``[ ]`` / ``[x]`` from the item's first paragraph and return the tick."""

    for index in range(start, end):
        token = tokens[index]
        if token.type == "inline":
            children = token.children or []
            if children and children[0].type == "text":
                match = _TASK.match(children[0].content)
                if match:
                    children[0].content = children[0].content[match.end():]
                    return match.group(1).lower() == "x"
            return None
        if token.type not in ("paragraph_open",):
            return None
    return None


def _tag_at(tags: Sequence[InlineTag], match: re.Match[str]) -> InlineTag:
    index = int(match.group(1))
    return tags[index] if index < len(tags) else InlineTag("text", None, "")


def link_target(href: str) -> str | None:
    """``href`` when it can be passed to the Host as a link target."""

    return link_reference(href)


def inline_spans(children: list[Token], tags: Sequence[InlineTag] = (), *, math: bool = False) -> list[dict[str, Any]]:
    """Turn inline tokens into spans: text with marks and, for a link, an ``openUrl`` action.

    ``tags`` are the LP-MDX inline tags whose sentinels the text tokens carry. With ``math`` (LP-MDX)
    each formula is a span of its own, its source as ``text`` and ``math`` the TeX the typesetter
    reads, ``{tex, display}``; otherwise a formula is its source as text.
    """

    spans: list[dict[str, Any]] = []
    marks: list[str] = []
    links: list[str | None] = []

    def attributes(extra: tuple[str, ...] = ()) -> dict[str, Any]:
        span: dict[str, Any] = {}
        span_marks = [mark for mark in dict.fromkeys([*marks, *extra])]
        if span_marks:
            span["marks"] = span_marks
        link = next((url for url in reversed(links) if url is not None), None) if links else None
        if link is not None:
            span["action"] = {"functionCall": {"call": "openUrl", "args": {"url": link}}}
        return span

    def emit(text: str, extra: tuple[str, ...] = ()) -> None:
        # A span holds at most MAX_SPAN_LENGTH characters; longer text continues in the next span.
        while len(text) > MAX_SPAN_LENGTH:
            emit(text[:MAX_SPAN_LENGTH], extra)
            text = text[MAX_SPAN_LENGTH:]
        if not text:
            return
        span: dict[str, Any] = {"text": text, **attributes(extra)}
        if spans and {k: v for k, v in spans[-1].items() if k != "text"} == {k: v for k, v in span.items() if k != "text"} \
                and len(spans[-1]["text"]) + len(text) <= MAX_SPAN_LENGTH:
            spans[-1]["text"] += text
        else:
            spans.append(span)

    def restore(text: str) -> str:
        return _SENTINEL.sub(lambda match: _tag_at(tags, match).source, text) if tags else text

    def tagged_text(text: str) -> None:
        pieces = _SENTINEL.split(text)
        for position, piece in enumerate(pieces):
            if position % 2 == 0:
                emit(piece)
                continue
            tag = tags[int(piece)] if int(piece) < len(tags) else None
            if tag is None:
                continue
            if tag.action == "mark+" and tag.value is not None:
                marks.append(tag.value)
            elif tag.action == "mark-" and tag.value in marks:
                del marks[len(marks) - 1 - marks[::-1].index(tag.value)]
            elif tag.action == "link+":
                links.append(tag.value)
            elif tag.action == "link-" and links:
                links.pop()
            elif tag.action == "cite" and tag.value is not None:
                import json
                payload = json.loads(tag.value)
                idx = int(payload["index"])
                spans.append({
                    "text": f"[{idx}]",
                    "cite": {
                        "sourceId": str(payload["sourceId"]),
                        "index": idx,
                        "sources": {"path": "/answer/sources"},
                    },
                })
            elif tag.action == "entity" and tag.value is not None:
                import json
                payload = json.loads(tag.value)
                spans.append({
                    "text": str(payload["name"]),
                    "entity": {
                        "entityId": str(payload["entityId"]),
                        "entities": {"path": "/answer/entities"},
                    },
                })

    for token in children:
        kind = token.type
        if kind == "text":
            if tags and SENTINEL_OPEN in token.content:
                tagged_text(token.content)
            else:
                emit(token.content)
        elif kind == "softbreak":
            emit(" ")
        elif kind == "hardbreak":
            emit("\n")
        elif kind == "code_inline":
            emit(restore(token.content), ("code",))
        elif kind in ("math_inline", "math_inline_double"):
            tex = restore(token.content)
            delimiter = "$$" if kind == "math_inline_double" else "$"
            if math and tex.strip():
                spans.append({"text": f"{delimiter}{tex}{delimiter}", **attributes(),
                              "math": {"tex": tex, "display": kind == "math_inline_double"}})
            else:
                # A Markdown answer keeps the source the reader wrote.
                emit(f"{delimiter}{tex}{delimiter}")
        elif kind.endswith("_open") and kind[:-5] in _MARK_TOKENS:
            marks.append(_MARK_TOKENS[kind[:-5]])
        elif kind.endswith("_close") and kind[:-6] in _MARK_TOKENS:
            mark = _MARK_TOKENS[kind[:-6]]
            if mark in marks:
                # Close the innermost open mark of this kind.
                del marks[len(marks) - 1 - marks[::-1].index(mark)]
        elif kind == "link_open":
            href = restore(str(token.attrGet("href") or ""))
            links.append(link_target(href))
        elif kind == "link_close":
            if links:
                links.pop()
        elif kind == "image":
            # Inline spans cannot draw images. Keep their description and a link to the image.
            alt = _plain(inline_spans(token.children or [], tags))
            source = image_reference(restore(str(token.attrGet("src") or "")))
            target = link_target(source) if source else None
            links.append(target)
            emit(alt)
            links.pop()
        elif kind == "html_inline":
            emit(restore(token.content))
    # A span may not be empty; a trailing hard break alone says nothing.
    while spans and spans[-1]["text"] == "\n":
        spans.pop()
    return spans


def _plain(content: list[dict[str, Any]]) -> str:
    return "".join(str(span["text"]) for span in content)


def plain_text(component: dict[str, Any]) -> str:
    """The words a component shows, for fallbacks and diagnostics."""

    return _plain(component.get("content") or [])
