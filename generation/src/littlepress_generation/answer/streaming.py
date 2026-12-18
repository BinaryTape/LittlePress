"""Stream a Markdown or LP-MDX answer into A2UI updates as text arrives.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
import base64
import copy
import json
import time
from typing import Any, cast

from littlepress_contracts.contracts import AnswerAction, AnswerEntity, AnswerSource

from ._core import (
    clean_text,
    dump_core_json,
    highlight_callback,
    make_script_callback,
    may_have_script,
    parse_core_error,
    rust_core,
    serialize_lpmdx_options,
    validate_payload_callback,
)
from .checks import AnswerCompileError, check_messages
from .markdown import STACK, Compiled, compiled_from_core_json
from .mdx import append_math_typeset, data_writes
from .scripts import CheckSession, ScriptChecker
from .typeset import MathTypesetter, default_typesetter


def _make_typeset_callback(typesetter: MathTypesetter | None) -> Callable[[str, bool], str]:
    resolved = typesetter if typesetter is not None else default_typesetter()

    def typeset(tex: str, display: bool) -> str:
        result = resolved.typeset(tex, display)
        return dump_core_json(
            {
                "status": result.status,
                "code": result.code,
                "width": result.width,
                "height": result.height,
                "depth": result.depth,
                "paths": result.paths,
                "glyphs": [[name, outline] for name, outline in result.glyphs],
            },
            sanitize=False,
        )

    return typeset

ROOT_ID = "root"
ANSWER_STATE_PATH = "/runtimeState/answerState"
MIN_INTERVAL_SECONDS = 0.05
#: The options payload with nothing set, so an untouched Host never pays for serializing it.
#: ``defer_typeset=False`` matches ``serialize_stream_options``, which typesets in the core.
_EMPTY_STREAM_OPTIONS = serialize_lpmdx_options(final=False, defer_typeset=False)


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
    return cast(str, rust_core.hold_unclosed_marks(clean_text(block)))


def open_tail(text: str, *, lpmdx: bool = False) -> str:
    return cast(str, rust_core.open_tail(clean_text(text), lpmdx))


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
) -> Compiled:
    text = clean_text(text)
    script_cb = None
    if format == "lp-mdx" and may_have_script(text):
        session = CheckSession(scripts)
        programs = rust_core.extract_script_programs(text, final)
        if programs:
            session.prefetch(programs)
        script_cb = make_script_callback(session)
    opts_json = serialize_lpmdx_options(
        final=final, actions=actions, data=data, sources=sources, entities=entities, exports=exports,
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
    if (
        format == "lp-mdx"
        and "$" in text
        and (compiled.math_overflow or '"LPMath_Default"' in raw or '"math":' in raw)
    ):
        return append_math_typeset(compiled, typesetter)
    return compiled


def _key(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


_ACTION_PROP_KEYS = frozenset({"action", "tapAction", "submitAction", "itemAction"})


def _clone_json(value: Any) -> Any:
    t = type(value)
    if t is str or t is int or t is float or t is bool or value is None:
        return value
    if t is dict:
        return {k: _clone_json(v) for k, v in value.items()}
    if t is list:
        return [_clone_json(item) for item in value]
    return copy.deepcopy(value)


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
        self.actions = actions
        self.data = data
        self.exports = exports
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
        self._sent_components: dict[str, dict[str, Any]] = {}
        self.data_paths: set[str] = set()
        self.last_emit: float | None = None
        self.created = False
        self._rust_stream: Any | None = None
        self._rust_options_json: str | None = None
        self._typeset_cb: Callable[[str, bool], str] | None = None
        self._pending_high_surrogate: str = ""

    def _options_json(self) -> str:
        """The Host options as the core reads them; compared to spot mid-stream changes.

        A fingerprint of `id()`/`len()` would miss an edit that keeps both, such as
        ``stream.sources[0].title = "x"`` or ``stream.data["k"] = v``. Serializing is a few
        microseconds when anything is set, and skipped when nothing is.
        """
        if not (self.actions or self.data or self.exports or self._sources or self._entities):
            return _EMPTY_STREAM_OPTIONS
        return self._serialize_stream_options()

    def _serialize_stream_options(self) -> str:
        return serialize_lpmdx_options(
            final=False,
            actions=self.actions,
            data=self.data,
            sources=self._sources,
            entities=self._entities,
            exports=self.exports,
            defer_typeset=False,
        )

    def _prepare_delta(self, delta: str) -> tuple[bool, str]:
        """Sanitize one streaming delta while rejoining UTF-16 surrogate pairs split across chunks."""
        if not delta:
            return False, ""
        need_pop = False
        combined = delta
        if self._pending_high_surrogate:
            if 0xDC00 <= ord(delta[0]) <= 0xDFFF:
                need_pop = True
                combined = self._pending_high_surrogate + delta
            self._pending_high_surrogate = ""
        if 0xD800 <= ord(combined[-1]) <= 0xDBFF:
            self._pending_high_surrogate = combined[-1]
        return need_pop, clean_text(combined)

    def _ensure_rust_stream(self, prior_text: str = "") -> Any:
        opts_json = self._options_json()
        if self._rust_stream is None:
            stream = rust_core.AnswerStream(
                self.surface_id,
                self.catalog_id,
                self.min_interval,
                self.format,
                opts_json,
            )
            if prior_text:
                if 0xD800 <= ord(prior_text[-1]) <= 0xDBFF:
                    self._pending_high_surrogate = prior_text[-1]
                stream.append_text_only(clean_text(prior_text))
            self._rust_stream = stream
            self._rust_options_json = opts_json
        elif opts_json != self._rust_options_json:
            self._rust_stream.set_options(opts_json)
            self._rust_options_json = opts_json
        return self._rust_stream

    def _rust_callbacks(
        self, *, final: bool
    ) -> tuple[Callable[[str, bool], str] | None, Callable[[str], str] | None]:
        typeset_cb: Callable[[str, bool], str] | None = None
        if self.format == "lp-mdx" and "$" in self.text:
            if self._typeset_cb is None:
                self._typeset_cb = _make_typeset_callback(self.typesetter)
            typeset_cb = self._typeset_cb
        script_cb: Callable[[str], str] | None = None
        if self.format == "lp-mdx" and may_have_script(self.text):
            session = CheckSession(self.script_checker)
            programs = rust_core.extract_script_programs(clean_text(self.text), final)
            if programs:
                session.prefetch(programs)
            script_cb = make_script_callback(session)
        return typeset_cb, script_cb

    def _sync_rust_scripts(self, rust_stream: Any) -> None:
        if self.format == "lp-mdx" and may_have_script(self.text):
            raw_scripts: dict[str, str] = json.loads(rust_stream.scripts_base64())
            self.scripts = {k: base64.b64decode(v) for k, v in raw_scripts.items()}
        elif self.scripts:
            self.scripts = {}

    @property
    def sources(self) -> list[AnswerSource] | None:
        return self._sources

    @sources.setter
    def sources(self, value: Sequence[AnswerSource] | None) -> None:
        self._sources = list(value) if value is not None else None

    @property
    def entities(self) -> list[AnswerEntity] | None:
        return self._entities

    @entities.setter
    def entities(self, value: Sequence[AnswerEntity] | None) -> None:
        self._entities = list(value) if value is not None else None

    def _create(self) -> dict[str, Any]:
        root = root_component([])
        if self.transform is None:
            self._sent_components[ROOT_ID] = _clone_json(root)
        else:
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
        prior_text = self.text
        self.text += delta
        if self.transform is None:
            rust_stream = self._ensure_rust_stream(prior_text)
            need_pop, cleaned_delta = self._prepare_delta(delta)
            if need_pop:
                rust_stream.pop_trailing_replacement()
            try:
                now = self.clock()
                typeset_cb, script_cb = self._rust_callbacks(final=False)
            except Exception:
                rust_stream.append_text_only(cleaned_delta)
                raise
            try:
                raw = rust_stream.feed(
                    cleaned_delta,
                    now,
                    highlight_callback,
                    typeset_cb,
                    script_cb,
                    validate_payload_callback,
                )
            except ValueError as exc:
                if isinstance(exc, AnswerCompileError):
                    raise
                err = parse_core_error(exc)
                raise AnswerCompileError(err["message"]) from None
            self.created = True
            self._sync_rust_scripts(rust_stream)
            messages: list[dict[str, Any]] = json.loads(raw)
            check_messages(messages)
            return messages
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
        if self.transform is None:
            rust_stream = self._ensure_rust_stream(self.text)
            typeset_cb, script_cb = self._rust_callbacks(final=True)
            try:
                raw = rust_stream.finish(
                    highlight_callback,
                    typeset_cb,
                    script_cb,
                    validate_payload_callback,
                )
            except ValueError as exc:
                if isinstance(exc, AnswerCompileError):
                    raise
                err = parse_core_error(exc)
                raise AnswerCompileError(err["message"]) from None
            self.created = True
            self._sync_rust_scripts(rust_stream)
            messages: list[dict[str, Any]] = json.loads(raw)
            check_messages(messages)
            return messages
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
        compiled = compile_partial(
            self.text,
            final=final,
            format=self.format,
            scripts=self.script_checker,
            typesetter=self.typesetter,
            actions=self.actions, data=self.data, exports=self.exports,
            sources=self.sources, entities=self.entities,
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
        if self.transform is None:
            sent_components = self._sent_components
            for component in components:
                cid = component["id"]
                if not _ACTION_PROP_KEYS.isdisjoint(component):
                    key = _key(component)
                    if self.sent.get(cid) != key:
                        self.sent[cid] = key
                        sent_components.pop(cid, None)
                        changed.append(component)
                else:
                    previous = sent_components.get(cid)
                    if previous is None or previous != component:
                        sent_components[cid] = _clone_json(component)
                        self.sent.pop(cid, None)
                        changed.append(component)
        else:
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
