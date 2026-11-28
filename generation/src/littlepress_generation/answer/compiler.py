"""Compile a whole answer, optionally followed by this turn's Widget, into one Surface.

The Host's answer is compiled without a model, so it costs nothing to generate. It is
Markdown, or LP-MDX (Markdown with component tags, see ``mdx.py``). A Widget from the
existing Widget API is placed after the answer as its last block.
"""

from __future__ import annotations

from collections.abc import Sequence
import copy
from typing import Any

from littlepress_foundation.contracts import AnswerAction, AnswerEntity, AnswerSource

from .checks import AnswerCompileError, check_messages
from .scripts import ScriptChecker
from .streaming import ROOT_ID, compile_partial, root_component
from .typeset import MathTypesetter

WIDGET_PREFIX = "w."
_REFERENCE_KEYS = ("children",)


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
    """Return ``{"messages": [createSurface]}`` for the answer so far.

    With ``done`` the answer is finished: every block is complete and ``answerState`` is
    ``done`` (history replay uses this). Without it, the last block is still open, exactly as
    the stream would show it, and ``answerState`` is ``streaming``. An ``lp-mdx`` answer also
    returns ``diagnostics``, where its tags fell back to text, and ``scripts``, the compiled
    program of each drawn script block by asset key (``scripts`` checks them, ``typesetter``
    typesets its formulas; each the process default when ``None``).
    """

    compiled = compile_partial(markdown, final=done, format=format, actions=actions, data=data,
                               sources=sources, entities=entities, scripts=scripts,
                               typesetter=typesetter, exports=exports)
    components = [root_component(list(compiled.top)), *compiled.ordered()]
    data_model: dict[str, Any] = {"runtimeState": {"answerState": "done" if done else "streaming"}}
    data_model.update(copy.deepcopy(compiled.data))
    if widget_messages:
        components, data_model = append_widget(components, data_model, widget_messages)
    bundle: dict[str, Any] = {"messages": check_messages([{"version": "v1.0", "createSurface": {
        "surfaceId": surface_id, "catalogId": catalog_id, "components": components, "dataModel": data_model}}])}
    if format == "lp-mdx":
        bundle["diagnostics"] = compiled.diagnostics
        bundle["scripts"] = dict(compiled.scripts)
    return bundle


def append_widget(
    components: list[dict[str, Any]],
    data_model: dict[str, Any],
    widget_messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Put a compiled Widget after the answer as its last block.

    The Widget's component ids move under ``w.`` (and so do its ``children`` lists and list
    templates' ``componentId``), but its data stays where it was: the Widget's data model is
    merged into the answer's at the root. Every binding, an input's ``valuePath`` and an
    action's context therefore keep reading and writing the same place, inside the
    ``/data`` boundary the renderers allow writes to. A Markdown answer only uses
    ``/runtimeState``; an LP-MDX answer may also use ``/answer`` (image addresses and options)
    and ``/data`` (what its components read of the Host's data, and their local state). The two
    ``runtimeState`` objects are merged, so are the two ``data`` objects as long as no key is in
    both, and any other name both use is refused.
    """

    final_components, widget_data = fold_messages(widget_messages)
    widget_components = []
    for component in final_components:
        moved = _move({name: item for name, item in component.items() if name != "id"})
        widget_components.append({"id": WIDGET_PREFIX + str(component["id"]), **moved})
    ids = [str(component["id"]) for component in final_components]
    widget_root = (WIDGET_PREFIX + ("root" if "root" in ids else ids[0])) if ids else None
    root = next(component for component in components if component["id"] == ROOT_ID)
    if widget_root is not None:
        root["children"] = [*root["children"], widget_root]
    data = copy.deepcopy(data_model)
    for name, value in widget_data.items():
        if name == "runtimeState" and isinstance(value, dict) and isinstance(data.get(name, {}), dict):
            data[name] = {**value, **data.get(name, {})}
        elif name == "data" and isinstance(value, dict) and isinstance(data.get(name, {}), dict):
            shared = sorted(set(value) & set(data.get(name, {})))
            if shared:
                raise AnswerCompileError(f"the Widget's data `/data/{shared[0]}` would replace the answer's")
            data[name] = {**data.get(name, {}), **value}
        elif name in data:
            raise AnswerCompileError(f"the Widget's data `/{name}` would replace the answer's")
        else:
            data[name] = value
    return [*components, *widget_components], data


def fold_messages(messages: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """The components and data a renderer would hold after every message, in order.

    A Widget's messages may refresh its title, prices or state after it was created; the
    answer takes the Widget as it finally is, never its first frame.
    """

    components: dict[str, dict[str, Any]] = {}
    data: Any = {}
    for message in messages:
        if "createSurface" in message:
            create = message["createSurface"]
            components = {str(c["id"]): copy.deepcopy(c) for c in create.get("components", [])}
            data = copy.deepcopy(create.get("dataModel") or {})
        elif "updateComponents" in message:
            for component in message["updateComponents"].get("components", []):
                components[str(component["id"])] = copy.deepcopy(component)
        elif "updateDataModel" in message:
            update = message["updateDataModel"]
            data = _set_pointer(data, str(update.get("path", "")), copy.deepcopy(update.get("value")))
        elif "deleteSurface" in message:
            raise AnswerCompileError("the Widget's messages delete its surface")
    if not isinstance(data, dict):
        raise AnswerCompileError("the Widget's data model is not an object")
    return list(components.values()), data


def _segments(pointer: str) -> list[str] | None:
    """RFC 6901 segments: ``""`` is the whole model, ``"/"`` the key named ``""``."""

    if pointer == "":
        return []
    if not pointer.startswith("/"):
        return None
    return [part.replace("~1", "/").replace("~0", "~") for part in pointer[1:].split("/")]


def _read(container: Any, segment: str) -> Any:
    if isinstance(container, list):
        return container[int(segment)] if segment.isdigit() and int(segment) < len(container) else None
    return container.get(segment) if isinstance(container, dict) else None


def _clone(container: Any, next_segment: str | None) -> Any:
    if isinstance(container, list):
        return list(container)
    if isinstance(container, dict):
        return dict(container)
    # A missing container on the way: a numeric next segment makes it a list.
    return [] if next_segment is not None and next_segment.isdigit() else {}


def _assign(container: Any, segment: str, value: Any) -> None:
    if isinstance(container, list):
        index = len(container) if segment == "-" else int(segment) if segment.isdigit() else None
        if index is None:
            return
        while len(container) < index:
            container.append(None)
        if index == len(container):
            container.append(value)
        else:
            container[index] = value
        return
    container[segment] = value


def _remove(container: Any, segment: str) -> None:
    if isinstance(container, list):
        if segment.isdigit() and int(segment) < len(container):
            del container[int(segment)]
    elif isinstance(container, dict):
        container.pop(segment, None)


def _set_pointer(document: Any, pointer: str, value: Any) -> Any:
    """Apply one ``updateDataModel`` the way the renderers do (``renderer-web/src/core/pointer.ts``).

    Missing containers are created (a list when the next segment is a number), ``-`` and the
    next index append to a list, and a ``null`` value deletes the field.
    """

    segments = _segments(pointer)
    if segments is None:
        raise AnswerCompileError(f"the Widget's data update path {pointer!r} is not a JSON Pointer")
    delete = value is None
    if not segments:
        return {} if delete else value
    root = _clone(document, segments[0])
    cursor = root
    for index, segment in enumerate(segments[:-1]):
        child = _clone(_read(cursor, segment), segments[index + 1])
        _assign(cursor, segment, child)
        cursor = child
    if delete:
        _remove(cursor, segments[-1])
    else:
        _assign(cursor, segments[-1], value)
    return root


def _move(value: Any) -> Any:
    """Move component references under ``w.``; data paths stay as they are."""

    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for name, item in value.items():
            if name in _REFERENCE_KEYS and isinstance(item, list) and all(isinstance(child, str) for child in item):
                out[name] = [WIDGET_PREFIX + child for child in item]
            elif name in _REFERENCE_KEYS and isinstance(item, dict) and isinstance(item.get("componentId"), str):
                out[name] = {**item, "componentId": WIDGET_PREFIX + item["componentId"]}
            else:
                out[name] = _move(item) if name not in ("context", "args") else item
        return out
    if isinstance(value, list):
        return [_move(item) for item in value]
    return value
