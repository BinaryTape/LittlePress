"""Compile a whole answer, optionally followed by this turn's Widget, into one Surface.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from collections.abc import Sequence
import copy
import json
from typing import Any

from littlepress_contracts.contracts import AnswerAction, AnswerEntity, AnswerSource

from ._core import parse_core_error, rust_core, sanitize_json
from .checks import AnswerCompileError, check_messages
from .scripts import ScriptChecker
from .streaming import compile_partial, root_component
from .typeset import MathTypesetter

WIDGET_PREFIX = "w."


def compile_answer(
    markdown: str,
    *,
    surface_id: str,
    catalog_id: str,
    widget_messages: list[dict[str, Any]] | None = None,
    done: bool = True,
    format: str = "markdown",
    actions: list[AnswerAction] | None = None,
    data: dict[str, Any] | None = None,
    exports: list[str] | None = None,
    sources: Sequence[AnswerSource] | None = None,
    entities: Sequence[AnswerEntity] | None = None,
    scripts: ScriptChecker | None = None,
    typesetter: MathTypesetter | None = None,
) -> dict[str, Any]:
    compiled = compile_partial(
        markdown,
        final=done,
        format=format,
        actions=actions,
        data=data,
        sources=sources,
        entities=entities,
        scripts=scripts,
        typesetter=typesetter,
        exports=exports,
    )
    components = [root_component(list(compiled.top)), *compiled.ordered()]
    data_model: dict[str, Any] = {"runtimeState": {"answerState": "done" if done else "streaming"}}
    data_model.update(copy.deepcopy(compiled.data))
    if widget_messages:
        components, data_model = append_widget(components, data_model, widget_messages)
    bundle: dict[str, Any] = {
        "messages": check_messages([{
            "version": "v1.0",
            "createSurface": {
                "surfaceId": surface_id,
                "catalogId": catalog_id,
                "components": components,
                "dataModel": data_model,
            },
        }])
    }
    if format == "lp-mdx":
        bundle["diagnostics"] = compiled.diagnostics
        bundle["scripts"] = dict(compiled.scripts)
    return bundle


def append_widget(
    components: list[dict[str, Any]],
    data_model: dict[str, Any],
    widget_messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    try:
        raw = rust_core.append_widget(
            json.dumps(sanitize_json(components), allow_nan=False),
            json.dumps(sanitize_json(data_model), allow_nan=False),
            json.dumps(sanitize_json(widget_messages), allow_nan=False),
        )
    except ValueError as exc:
        err = parse_core_error(exc)
        raise AnswerCompileError(err["message"]) from None
    out_components, out_data = json.loads(raw)
    return out_components, out_data


def fold_messages(messages: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    try:
        raw = rust_core.fold_messages(json.dumps(sanitize_json(messages), allow_nan=False))
    except ValueError as exc:
        err = parse_core_error(exc)
        raise AnswerCompileError(err["message"]) from None
    components, data = json.loads(raw)
    return components, data


def _set_pointer(document: Any, pointer: str, value: Any) -> Any:
    try:
        raw = rust_core.set_pointer(
            json.dumps(sanitize_json(document), allow_nan=False),
            pointer,
            json.dumps(sanitize_json(value), allow_nan=False),
        )
    except ValueError as exc:
        err = parse_core_error(exc)
        raise AnswerCompileError(err["message"]) from None
    return json.loads(raw)


__all__ = ["WIDGET_PREFIX", "_set_pointer", "append_widget", "compile_answer", "fold_messages"]
