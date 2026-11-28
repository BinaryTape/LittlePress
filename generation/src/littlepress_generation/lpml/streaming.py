"""Incremental Widget LPML scanning for compile streaming.

A model writes one Widget LPML document token by token. ``LpmlSectionStream`` watches the
text as it arrives and, each time a *section* closes, offers a snapshot: the closed prefix
plus synthetic closing tags, which parses as a complete document. A section is a direct
child of the leading container chain (``ui-surface`` > ``ui-column`` > child), or a direct
child of the root when the root holds leaves directly. ADR 0004 section 6 allows committing
complete semantic sections; nothing half-open ever reaches a renderer.

``strip_pending_actions`` removes section-level buttons from a snapshot so actions appear
only once the document is complete: content first, actions last.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from littlepress_foundation.contracts import AuthoringDocument, AuthoringNode

_ROOT_TAG = "ui-surface"
_SECTION_CONTAINERS = frozenset({"ui-column", "ui-card"})
_MAX_SECTION_DEPTH = 4
_TAG_NAME = re.compile(r"[^\s/>]+")


def _find_tag_end(text: str, start: int) -> int:
    """Index of the ``>`` closing the tag that opens at ``start``; -1 when incomplete."""
    quote: str | None = None
    for index in range(start + 1, len(text)):
        char = text[index]
        if quote is not None:
            if char == quote:
                quote = None
        elif char in {'"', "'"}:
            quote = char
        elif char == ">":
            return index
    return -1


@dataclass
class LpmlSectionStream:
    """Feed streamed Widget LPML text; take a parseable snapshot whenever a section closes."""

    # None: no limit, for a caller whose input is bounded another way.
    max_bytes: int | None = 30_000
    sections: int = 0
    closed: bool = False
    malformed: bool = False
    _buffer: str = ""
    _pos: int = 0
    _root_start: int | None = None
    _stack: list[str] = field(default_factory=list)
    _section_depth: int | None = None
    _boundary: int | None = None
    # The elements still open at the boundary: one push may scan past it into the next
    # section, and the snapshot must close only what was open where it ends.
    _boundary_stack: list[str] = field(default_factory=list)
    _pending: bool = False
    # Direct children of the root started so far, and how many of them the snapshot holds.
    _children: int = 0
    _boundary_children: int = 0

    @property
    def section_depth(self) -> int:
        """Depth (root = 1) of the elements treated as sections; 2 until the tree says more."""
        return self._section_depth or 2

    @property
    def snapshot_children(self) -> int:
        """How many direct children of the root the latest snapshot holds.

        The last one may be closed only to parse. A caller that shows only whole children
        can skip a snapshot holding no more children than the one it last read.
        """
        return self._boundary_children

    def push(self, text: str) -> bool:
        """Append streamed text. Returns True when a new snapshot is available."""
        if not text or self.closed or self.malformed:
            return False
        self._buffer += text
        if self.max_bytes is not None and len(self._buffer.encode("utf-8", errors="replace")) > self.max_bytes:
            self.malformed = True
            return False
        self._scan()
        return self._pending

    def snapshot(self) -> str | None:
        """The closed prefix as a complete document, or None when nothing new closed."""
        if not self._pending or self._boundary is None or self._root_start is None:
            return None
        self._pending = False
        prefix = self._buffer[self._root_start : self._boundary]
        if self.closed:
            return prefix
        return prefix + "".join(f"</{tag}>" for tag in reversed(self._boundary_stack))

    def _scan(self) -> None:
        text = self._buffer
        while not (self.closed or self.malformed):
            start = text.find("<", self._pos)
            if start < 0:
                return
            end = _find_tag_end(text, start)
            if end < 0:
                return
            body = text[start + 1 : end]
            self._pos = end + 1
            if body.startswith(("!", "?")):
                continue
            if body.startswith("/"):
                self._close(body[1:].strip(), self._pos)
                continue
            match = _TAG_NAME.match(body)
            if match is None:
                self.malformed = True
                return
            self._open(match.group(0), start, self._pos, body.rstrip().endswith("/"))

    def _open(self, name: str, start: int, end: int, self_closing: bool) -> None:
        if self._root_start is None:
            if name != _ROOT_TAG:
                return
            if self_closing:
                self.malformed = True
                return
            self._root_start = start
            self._stack.append(name)
            return
        depth = len(self._stack) + 1
        if depth == 2:
            self._children += 1
        if self._section_depth is None and depth >= 2:
            leading_container = name in _SECTION_CONTAINERS and not self_closing
            if not leading_container or depth >= _MAX_SECTION_DEPTH:
                self._section_depth = min(depth, _MAX_SECTION_DEPTH)
        if self_closing:
            self._maybe_boundary(depth, end)
        else:
            self._stack.append(name)

    def _close(self, name: str, end: int) -> None:
        if not self._stack or self._stack[-1] != name:
            self.malformed = True
            return
        depth = len(self._stack)
        self._stack.pop()
        if depth == 1:
            self.closed = True
            self._mark(end)
            return
        if self._section_depth is None:
            self._section_depth = min(depth, _MAX_SECTION_DEPTH)
        self._maybe_boundary(depth, end)

    def _maybe_boundary(self, depth: int, end: int) -> None:
        if self._section_depth is not None and 2 <= depth <= self._section_depth:
            self._mark(end)

    def _mark(self, end: int) -> None:
        self._boundary = end
        self._boundary_stack = list(self._stack)
        self._boundary_children = self._children
        self._pending = True
        self.sections += 1


def _is_action(node: AuthoringNode) -> bool:
    if node.tag == "ui-button":
        return True
    return (
        node.tag == "ui-row"
        and bool(node.children)
        and all(child.tag == "ui-button" for child in node.children)
    )


def strip_pending_actions(
    document: AuthoringDocument, section_depth: int
) -> AuthoringDocument | None:
    """Drop section-level buttons, their leading divider and any trailing divider from a partial.

    Returns None when nothing renderable is left yet. Emitted partials therefore only ever
    grow: nothing shown by one snapshot disappears in the next.
    """
    ancestors: list[AuthoringNode] = []
    container = document.root
    for _ in range(2, section_depth):
        if not container.children:
            break
        ancestors.append(container)
        container = container.children[0]
    kept: list[AuthoringNode] = []
    for child in container.children:
        if _is_action(child):
            if kept and kept[-1].tag == "ui-divider":
                kept.pop()
            continue
        kept.append(child)
    while kept and kept[-1].tag == "ui-divider":
        kept.pop()  # a divider with nothing after it yet says nothing
    if not kept:
        return None
    if len(kept) == len(container.children):
        return document
    rebuilt = AuthoringNode(tag=container.tag, attributes=container.attributes, children=kept)
    for ancestor in reversed(ancestors):
        rebuilt = AuthoringNode(
            tag=ancestor.tag, attributes=ancestor.attributes, children=[rebuilt]
        )
    return AuthoringDocument(format=document.format, root=rebuilt)


def iter_snapshots(chunks: list[str]) -> list[str]:
    """Convenience for tests: every snapshot a chunked document produces, in order."""
    stream = LpmlSectionStream()
    snapshots: list[str] = []
    for chunk in chunks:
        if stream.push(chunk):
            snapshot = stream.snapshot()
            if snapshot is not None:
                snapshots.append(snapshot)
    return snapshots


__all__ = ["LpmlSectionStream", "iter_snapshots", "strip_pending_actions"]
