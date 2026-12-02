"""Stream a Markdown or LP-MDX answer into A2UI updates as text arrives.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
import copy
import json
import time
from typing import Any, cast

from littlepress_contracts.contracts import AnswerAction, AnswerEntity, AnswerSource

from ._core import (
    dump_models,
    highlight_callback,
    make_script_callback,
    may_have_script,
    parse_core_error,
    rust_core,
    serialize_lpmdx_options,
    serialize_lpmdx_options_predumped,
    validate_payload_callback,
)
from .checks import AnswerCompileError, check_messages
from .markdown import STACK, Compiled, compiled_from_core_json
from .mdx import append_math_typeset, data_writes
from .scripts import CheckSession, ScriptChecker
from .typeset import MathTypesetter

ROOT_ID = "root"
ANSWER_STATE_PATH = "/runtimeState/answerState"
MIN_INTERVAL_SECONDS = 0.05


def root_component(children: list[str]) -> dict[str, Any]:
    return {
        "id": ROOT_ID,
        "component": STACK,
        "axis": "vertical",
        "gap": "md",
        "align": "stretch",
        "justify": "start",
        "wrap": False,
        "children": children,
    }


def hold_unclosed_marks(block: str) -> str:
    return cast(str, rust_core.hold_unclosed_marks(block))


def open_tail(text: str, *, lpmdx: bool = False) -> str:
    return cast(str, rust_core.open_tail(text, lpmdx))


def compile_partial(
    text: str,
    *,
    final: bool,
    format: str = "markdown",
    actions: list[AnswerAction] | None = None,
    data: dict[str, Any] | None = None,
    sources: Sequence[AnswerSource] | None = None,
    entities: Sequence[AnswerEntity] | None = None,
    scripts: ScriptChecker | None = None,
    typesetter: MathTypesetter | None = None,
    exports: list[str] | None = None,
    _opts_json: str | None = None,
) -> Compiled:
    script_cb = None
    if format == "lp-mdx" and may_have_script(text):
        session = CheckSession(scripts)
        programs = rust_core.extract_script_programs(text, final)
        if programs:
            session.prefetch(programs)
        script_cb = make_script_callback(session)
    opts_json = (
        _opts_json
        if _opts_json is not None
        else serialize_lpmdx_options(
            final=final,
            actions=actions,
            data=data,
            sources=sources,
            entities=entities,
            exports=exports,
            defer_typeset=True,
        )
    )
    try:
        raw = rust_core.compile_partial(
            text,
            format,
            opts_json,
            highlight_callback,
            None,
            script_cb,
            validate_payload_callback,
        )
    except ValueError as exc:
        if isinstance(exc, AnswerCompileError):
            raise
        err = parse_core_error(exc)
        raise AnswerCompileError(err["message"]) from None
    compiled = compiled_from_core_json(raw)
    if format == "lp-mdx" and "$" in text:
        return append_math_typeset(compiled, typesetter)
    return compiled


def _key(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


class AnswerStream:
    """Feed Markdown or LP-MDX as it arrives; get the A2UI messages to send."""

    def __init__(
        self,
        surface_id: str,
        catalog_id: str,
        *,
        clock: Callable[[], float] = time.monotonic,
        min_interval: float = MIN_INTERVAL_SECONDS,
        transform: Callable[[list[dict[str, Any]]], list[dict[str, Any]]] | None = None,
        format: str = "markdown",
        actions: list[AnswerAction] | None = None,
        data: dict[str, Any] | None = None,
        sources: Sequence[AnswerSource] | None = None,
        entities: Sequence[AnswerEntity] | None = None,
        scripts: ScriptChecker | None = None,
        typesetter: MathTypesetter | None = None,
        exports: list[str] | None = None,
    ) -> None:
        self.surface_id = surface_id
        self.catalog_id = catalog_id
        self.format = format
        self._actions = actions
        self.data = data
        self._exports = exports
        self._sources = list(sources) if sources is not None else None
        self._entities = list(entities) if entities is not None else None
        self.script_checker = scripts
        self.typesetter = typesetter
        self.scripts: dict[str, bytes] = {}
        self.text = ""
        self.clock = clock
        self.min_interval = min_interval
        self.transform = transform
        self.sent: dict[str, str] = {}
        self.data_paths: set[str] = set()
        self.last_emit: float | None = None
        self.created = False
        self._refresh_dumped()

    # `actions`, `sources`, `entities` and `exports` are serialized once and reused on every
    # frame. Reassigning a property refreshes that snapshot; mutate-in-place is not tracked, so
    # callers must assign a new value rather than append to the existing one.
    @property
    def actions(self) -> list[AnswerAction] | None:
        return self._actions

    @actions.setter
    def actions(self, value: list[AnswerAction] | None) -> None:
        self._actions = value
        self._refresh_dumped()

    @property
    def sources(self) -> list[AnswerSource] | None:
        return self._sources

    @sources.setter
    def sources(self, value: Sequence[AnswerSource] | None) -> None:
        self._sources = list(value) if value is not None else None
        self._refresh_dumped()

    @property
    def entities(self) -> list[AnswerEntity] | None:
        return self._entities

    @entities.setter
    def entities(self, value: Sequence[AnswerEntity] | None) -> None:
        self._entities = list(value) if value is not None else None
        self._refresh_dumped()

    @property
    def exports(self) -> list[str] | None:
        return self._exports

    @exports.setter
    def exports(self, value: list[str] | None) -> None:
        self._exports = value
        self._refresh_dumped()

    def _refresh_dumped(self) -> None:
        self._dumped_actions = dump_models(self._actions)
        self._dumped_sources = dump_models(self._sources)
        self._dumped_entities = dump_models(self._entities)
        self._dumped_exports = list(self._exports) if self._exports else []

    def _create(self) -> dict[str, Any]:
        root = root_component([])
        self.sent[ROOT_ID] = _key(root)
        self.created = True
        return {
            "version": "v1.0",
            "createSurface": {
                "surfaceId": self.surface_id,
                "catalogId": self.catalog_id,
                "components": [root],
                "dataModel": {"runtimeState": {"answerState": "streaming"}},
            },
        }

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
        messages.append({
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": self.surface_id,
                "path": ANSWER_STATE_PATH,
                "value": "done",
            },
        })
        return messages

    def _update(self, *, final: bool) -> list[dict[str, Any]]:
        opts_json = serialize_lpmdx_options_predumped(
            final=final,
            actions=self._dumped_actions,
            data=self.data,
            sources=self._dumped_sources,
            entities=self._dumped_entities,
            exports=self._dumped_exports,
            defer_typeset=True,
        )
        compiled = compile_partial(
            self.text,
            final=final,
            format=self.format,
            scripts=self.script_checker,
            typesetter=self.typesetter,
            _opts_json=opts_json,
        )
        self.scripts = dict(compiled.scripts)
        messages: list[dict[str, Any]] = []
        writes = data_writes(compiled.data)
        for path, entry in writes:
            key = _key(entry)
            if self.sent.get(path) != key:
                self.sent[path] = key
                messages.append({
                    "version": "v1.0",
                    "updateDataModel": {
                        "surfaceId": self.surface_id,
                        "path": path,
                        "value": copy.deepcopy(entry),
                    },
                })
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
            messages.append({
                "version": "v1.0",
                "updateDataModel": {
                    "surfaceId": self.surface_id,
                    "path": path,
                    "value": None,
                },
            })
        self.data_paths.update(current)

        components = [root_component(list(compiled.top)), *compiled.ordered()]
        if self.transform is not None:
            components = self.transform(components)
        changed = []
        for component in components:
            key = _key(component)
            if self.sent.get(component["id"]) != key:
                self.sent[component["id"]] = key
                changed.append(component)
        if changed:
            changed.sort(key=lambda component: component["id"] == ROOT_ID)
            messages.append({
                "version": "v1.0",
                "updateComponents": {
                    "surfaceId": self.surface_id,
                    "components": changed,
                },
            })
        # Every frame is validated against the catalog before it reaches a renderer, as the
        # pure-Python stream did; the cutover had dropped this check.
        check_messages(messages)
        return messages


__all__ = [
    "ANSWER_STATE_PATH",
    "MIN_INTERVAL_SECONDS",
    "ROOT_ID",
    "AnswerStream",
    "compile_partial",
    "hold_unclosed_marks",
    "open_tail",
    "root_component",
]
