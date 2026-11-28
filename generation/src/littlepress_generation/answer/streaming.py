"""Turn a growing Markdown answer into A2UI messages that replace blocks in place.

The answer is compiled again from the start each time, so what is shown always equals what
the whole text so far compiles to. Every top-level block except the last is complete,
because a newer block has begun after it. The last one is marked ``streaming`` until the
stream ends, and so is every container on its path. Only components that changed since the
last message are sent, so a finished block is never sent again.

While a block is open, a mark the model has opened but not closed is held back: for
``**¥800`` the reader sees ``¥800``, and the bold appears once ``**`` closes. If the block
ends with the mark still open, the final compile shows it as written.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
import copy
import json
import re
import time
from typing import Any

from littlepress_foundation.contracts import AnswerAction, AnswerEntity, AnswerSource

from .checks import check_messages
from .markdown import _MD, _MDX, CODE_BLOCK, RICH_TEXT, STACK, TABLE, Compiled, compile_markdown, top_level_ranges
from .mdx import compile_lpmdx, data_writes
from .scripts import ScriptChecker
from .typeset import MathTypesetter

ROOT_ID = "root"
#: Where the whole answer says whether it is still being written: "streaming" from
#: createSurface until the last message, then "done". While it is "streaming", a renderer
#: treats a new bundle with the same surfaceId as the same answer.
ANSWER_STATE_PATH = "/runtimeState/answerState"
#: The shortest gap between two replacement messages; one place, so every renderer sees the same rhythm.
MIN_INTERVAL_SECONDS = 0.05
_CONTAINER_KEYS = ("children",)


def root_component(children: list[str]) -> dict[str, Any]:
    return {"id": ROOT_ID, "component": STACK, "axis": "vertical", "gap": "md", "align": "stretch",
            "justify": "start", "wrap": False, "children": children}


def hold_unclosed_marks(block: str) -> str:
    """Drop an opener that has not closed yet from the end of an open block's source.

    Marks do not cross lines in an answer often enough to matter, so only the last line is
    examined, after its list or quote marker; that keeps a ``* item`` bullet from counting
    as an emphasis opener.
    """

    if _inside_fence(block):
        return block
    head, newline, last = block.rpartition("\n")
    prefix_match = re.match(r"^(\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?)", last)
    prefix = prefix_match.group(1) if prefix_match else ""
    line = last[len(prefix):]
    # An incomplete link: show its words, not the half-written target.
    line = re.sub(r"\[([^\]]*)\]\([^)]*$", r"\1", line)
    line = re.sub(r"\[([^\]]*)$", r"\1", line)
    for marker in ("**", "__", "~~"):
        if line.count(marker) % 2 == 1:
            index = line.rfind(marker)
            line = line[:index] + line[index + len(marker):]
    if len(re.findall(r"(?<!`)`(?!`)", line)) % 2 == 1:
        index = line.rfind("`")
        line = line[:index] + line[index + 1:]
    for marker in ("*", "_"):
        escaped = re.escape(marker)
        singles = re.findall(rf"(?<!{escaped}){escaped}(?!{escaped})", line)
        if len(singles) % 2 == 1:
            openers = [m.start() for m in re.finditer(rf"(?:^|(?<=\s)){escaped}(?=\w)", line)]
            if openers:
                index = openers[-1]
                line = line[:index] + line[index + 1:]
    return head + newline + prefix + line


def _inside_fence(text: str) -> bool:
    return len(re.findall(r"^\s{0,3}(```|~~~)", text, flags=re.MULTILINE)) % 2 == 1


def open_tail(text: str, *, lpmdx: bool = False) -> str:
    """The Markdown so far, with its last top-level block prepared to be shown while open."""

    lines = text.split("\n")
    ranges = top_level_ranges(text, parser=_MDX if lpmdx else _MD)
    if ranges:
        start = ranges[-1][0]
        head = "\n".join(lines[:start])
        tail_lines = lines[start:]
        # A table row is sent only once its line has ended: `| Plan A | 12` may still become 1200.
        if len(tail_lines) > 1 and tail_lines[-1].lstrip().startswith("|") and tail_lines[0].lstrip().startswith("|"):
            tail_lines = tail_lines[:-1]
        tail = "\n".join(tail_lines)
        text = (head + "\n" if head else "") + hold_unclosed_marks(tail)
    return text


def compile_partial(text: str, *, final: bool, format: str = "markdown",
                    actions: list[AnswerAction] | None = None, data: dict[str, Any] | None = None,
                    sources: Sequence[AnswerSource] | None = None,
                    entities: Sequence[AnswerEntity] | None = None,
                    scripts: ScriptChecker | None = None, typesetter: MathTypesetter | None = None,
                    exports: list[str] | None = None) -> Compiled:
    """Compile the answer so far; the last top-level block is open unless ``final``.

    ``format`` is ``markdown`` or ``lp-mdx``; ``actions`` are the Host actions an LP-MDX
    answer's buttons may name, ``data`` the Host's JSON for bound values, ``sources`` and
    ``entities`` the Host-supplied grounding records, ``scripts`` the checker for its script
    blocks and ``typesetter`` the one for its formulas (each the process default when ``None``),
    ``exports`` the ``/data/`` paths its downloads may save.
    """

    if format == "lp-mdx":
        compiled = compile_lpmdx(text, final=final, actions=actions or [], data=data,
                                 sources=sources or (), entities=entities or (),
                                 open_tail=lambda source: open_tail(source, lpmdx=True), scripts=scripts,
                                 typesetter=typesetter, exports=exports or ())
        if not final and compiled.top and compiled.open_last:
            target = compiled.top[-2] if compiled.top[-1] == "sources" and len(compiled.top) >= 2 else compiled.top[-1]
            _mark_streaming(compiled, target)
        return compiled
    if final or not text.strip():
        return compile_markdown(text)
    compiled = compile_markdown(open_tail(text))
    if compiled.top:
        _mark_streaming(compiled, compiled.top[-1])
    return compiled


#: Only these say `streaming`: their own links wait for it and a code block's tokens follow it.
#: A list or quote that is still growing only gains children, and nothing reads a flag there.
_STREAMING_COMPONENTS = frozenset({RICH_TEXT, TABLE, CODE_BLOCK})


def _mark_streaming(compiled: Compiled, block_id: str) -> None:
    """Mark the open leaf block (text, table or code) at the end of the last block as streaming."""

    component = compiled.components.get(block_id)
    while component is not None:
        if component["component"] in _STREAMING_COMPONENTS:
            component["streaming"] = True
        if component["component"] == CODE_BLOCK:
            component.pop("tokens", None)
        children = component.get("children")
        if not isinstance(children, list) or not children:
            break
        component = compiled.components.get(children[-1])


class AnswerStream:
    """Feed Markdown as it arrives; get the A2UI messages to send."""

    def __init__(self, surface_id: str, catalog_id: str, *, clock: Callable[[], float] = time.monotonic,
                 min_interval: float = MIN_INTERVAL_SECONDS,
                 transform: Callable[[list[dict[str, Any]]], list[dict[str, Any]]] | None = None,
                 format: str = "markdown", actions: list[AnswerAction] | None = None,
                 data: dict[str, Any] | None = None,
                 sources: Sequence[AnswerSource] | None = None,
                 entities: Sequence[AnswerEntity] | None = None,
                 scripts: ScriptChecker | None = None,
                 typesetter: MathTypesetter | None = None,
                 exports: list[str] | None = None) -> None:
        self.surface_id = surface_id
        self.catalog_id = catalog_id
        self.format = format
        self.actions = actions
        self.data = data
        self.exports = exports
        self.sources = list(sources) if sources is not None else None
        self.entities = list(entities) if entities is not None else None
        self.script_checker = scripts
        self.typesetter = typesetter
        #: The compiled programs of the script blocks drawn so far, by asset key: what the Host
        #: keeps with the answer and serves to the renderer.
        self.scripts: dict[str, bytes] = {}
        self.text = ""
        self.clock = clock
        self.min_interval = min_interval
        self.transform = transform
        self.sent: dict[str, str] = {}
        #: The data-model paths written so far, so one no longer written can be removed.
        self.data_paths: set[str] = set()
        self.last_emit: float | None = None
        self.created = False

    def _create(self) -> dict[str, Any]:
        root = root_component([])
        self.sent[ROOT_ID] = _key(root)
        self.created = True
        return {"version": "v1.0", "createSurface": {
            "surfaceId": self.surface_id, "catalogId": self.catalog_id, "components": [root],
            "dataModel": {"runtimeState": {"answerState": "streaming"}}}}

    def feed(self, delta: str) -> list[dict[str, Any]]:
        self.text += delta
        messages = [] if self.created else [self._create()]
        now = self.clock()
        if self.last_emit is not None and now - self.last_emit < self.min_interval:
            return messages
        update = self._update(final=False)
        if update:
            self.last_emit = now
            messages.extend(update)
        return messages

    def finish(self) -> list[dict[str, Any]]:
        messages = [] if self.created else [self._create()]
        messages.extend(self._update(final=True))
        messages.append({"version": "v1.0", "updateDataModel": {
            "surfaceId": self.surface_id, "path": ANSWER_STATE_PATH, "value": "done"}})
        return messages

    def _update(self, *, final: bool) -> list[dict[str, Any]]:
        compiled = compile_partial(self.text, final=final, format=self.format, actions=self.actions, data=self.data,
                                   sources=self.sources, entities=self.entities,
                                   scripts=self.script_checker, typesetter=self.typesetter,
                                   exports=self.exports)
        self.scripts = dict(compiled.scripts)
        # What an LP-MDX component reads (an image address, its options, the Host's data) is
        # written before the component that reads it, and again only when it changes.
        messages = []
        writes = data_writes(compiled.data)
        for path, entry in writes:
            key = _key(entry)
            if self.sent.get(path) != key:
                self.sent[path] = key
                messages.append({"version": "v1.0", "updateDataModel": {
                    "surfaceId": self.surface_id, "path": path, "value": copy.deepcopy(entry)}})
        # A value written earlier that no component reads any more is removed (a null deletes),
        # and with it every parent left empty, so the model matches a one-shot compile.
        current = {path for path, _ in writes}
        gone = sorted(path for path in self.data_paths if path not in current)
        deletes: list[str] = []
        for path in gone:
            self.data_paths.discard(path)
            self.sent.pop(path, None)
            while True:
                parent = path.rsplit("/", 1)[0]
                if not parent or any(other.startswith(parent + "/") for other in current):
                    break
                path = parent
            if not any(path == other or path.startswith(other + "/") for other in deletes):
                deletes.append(path)
        for path in deletes:
            messages.append({"version": "v1.0", "updateDataModel": {
                "surfaceId": self.surface_id, "path": path, "value": None}})
        self.data_paths |= current
        components = [root_component(list(compiled.top)), *compiled.ordered()]
        if self.transform is not None:
            components = self.transform(components)
        changed = []
        for component in components:
            key = _key(component)
            if self.sent.get(component["id"]) != key:
                self.sent[component["id"]] = key
                changed.append(copy.deepcopy(component))
        if changed:
            # Children before parents, so a renderer never meets a reference it cannot resolve yet.
            changed.sort(key=lambda component: component["id"] == ROOT_ID)
            messages.append({"version": "v1.0", "updateComponents": {"surfaceId": self.surface_id, "components": changed}})
        check_messages(messages)
        return messages


def _key(component: dict[str, Any]) -> str:
    return json.dumps(component, ensure_ascii=False, sort_keys=True)
