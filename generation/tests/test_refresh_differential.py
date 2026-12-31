r"""A data refresh never accepts what generating the same card again would refuse.

A Widget card is generated once and then refreshed with new data while its layout stays
frozen. Each case here is generated once through the real Widget path, with a stub model that
returns fixed markup, and every fixed mutation of its data is then sent two ways:

- refresh: `compile_data_update` with the stored plan and the stored surface;
- regeneration: the same markup compiled again with the new data.

The checks:

1. Refresh accepts nothing regeneration's value rules refuse, apart from the frozen-layout
   cases: every drawn block emptied (`empty_surface`; the card keeps its layout and draws the
   renderer's empty state), and a chart whose series were settled from the first rows
   (regeneration reads the new rows again and may no longer settle them).
2. Refresh refuses nothing regeneration accepts, apart from two documented stricter cases.
   A chart that settled its series from the first rows keeps them, so a row that loses one
   of those numbers is refused, while regeneration settles the series again. A text in a
   list row that every item could fill keeps needing its field, so an item that loses it is
   refused, while regeneration draws a dash there. No mutation here writes a list or a raw time
   where the card read a plain text: refresh still reads it as it is, so it refuses the list and
   shows the time as written, while regeneration fills both into the text.
3. When both accept, the card shows the same thing: every component, value and Action
   parameter the regenerated card shows, the refreshed card shows identically, and refresh
   delivers no value regeneration leaves out. The documented differences are those of the
   frozen layout: a list emptied by the new data keeps its component (and that component's
   own texts), which regeneration leaves out; a slot whose field no row carries any more
   stays in the frozen template, drawing nothing; and a chart that settled its series from
   the first rows keeps them.
4. Every refresh refusal has a `path` into the submitted data, apart from a tool name that
   is missing or repeated (`invalid_tool_source`), whose message names the selected source.
5. No refusal message carries markup binding syntax (`{$...}`), a value from an input field
   the card does not use, or a string value the mutation wrote.

The inputs are the hand-written markup and data below: charts, a timeline, a comparison
table, a result list, a form, scalar blocks, omitted blocks and tool-call arrays. No model is called and nothing is random. Every mutation runs. Run
this module whenever a change touches refresh or projection:
`littlepress_generation/widget/data_updates.py`, the Widget compiler or the Foundation
projection (`compiler/projection.py`, `contracts/src/projection.ts`).
"""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_contracts.contracts import GenerateRequest
from littlepress_generation import DataUpdateRejected, compile_data_update
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.foundation_adapter import (
    artifact_from_widget_output,
    create_widget_artifact_result,
    widget_request_from_generate_request,
)
from littlepress_generation.widget.compiler import parse_widget_lpml
from littlepress_generation.widget.models import WidgetCompileRequest
from littlepress_generation.widget.workflow import compile_widget_surface


SETTINGS = InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash')
UNUSED = "ZZQX-unused-input"  # Planted in a field no card reads.
WRITTEN = "ZZQX-written-value"  # Written by the mutations into string leaves.
CHROME = {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"}
TARGET = {"protocol": "a2ui", "protocol_version": "1.0", "capabilities": [],
          "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}}


def _request(request_id: str, question: str, data: Any, actions: list[dict[str, Any]],
             required: list[str], **materials: Any) -> GenerateRequest:
    allowed = [{
        "risk": "low", "loading_behavior": "component", "invokes_model": False,
        **{key: action[key] for key in ("name", "label", "risk", "loading_behavior", "invokes_model") if key in action},
        "payload_schema": action.get("payload_schema") or {"type": "object", "properties": {}, "additionalProperties": False},
        "payload_bindings": action.get("payload_bindings") or {},
    } for action in actions]
    return GenerateRequest.model_validate({
        "contract_version": "1.0", "request_id": request_id, "question": question[:1000], "locale": materials.get("locale", "en"),
        "answer": materials.get("answer"), "data": data, "instructions": materials.get("instructions"),
        "actions": {"allowed": allowed, "required": required}, "footprint": materials.get("footprint", "medium"),
        "state": materials.get("state", "success"), "chrome": materials.get("chrome", CHROME), "render_target": TARGET})


def _plant_unused(data: Any) -> Any:
    """The same data with one field no markup reads, holding the unused-input canary."""
    planted = deepcopy(data)
    if isinstance(planted, dict):
        planted["zz_unused"] = UNUSED
    elif isinstance(planted, list) and planted and isinstance(planted[-1], dict):
        result = planted[-1].get("result")
        target: dict[str, Any] = result if isinstance(result, dict) else planted[-1]
        target["zz_unused"] = UNUSED
    return planted


_ITEM_ACTION = {"name": "ch.open", "label": "Open", "payload_schema": {"type": "object", "properties": {"id": {"type": "string"}},
                "required": ["id"], "additionalProperties": False}, "payload_bindings": {"id": {"source": "item", "path": "/id"}}}
_FORM_ACTION = {"name": "f.save", "label": "Save", "payload_schema": {"type": "object", "properties": {
    "plan": {"type": "string"}, "seats": {"type": "number"}, "tags": {"type": "array", "items": {"type": "string"}},
    "ok": {"type": "boolean"}, "note": {"type": "string"}}, "required": ["plan"], "additionalProperties": False},
    "payload_bindings": {name: {"source": "data", "path": f"/form/{name}"} for name in ("plan", "seats", "tags", "ok", "note")}}
_TOOL_FORM_ACTION = {"name": "prefs.save", "label": "Save", "payload_schema": {"type": "object", "properties": {"choice": {"type": "string"}},
                     "required": ["choice"], "additionalProperties": False},
                     "payload_bindings": {"choice": {"source": "data", "path": "/prefs/result/choice"}}}
_ORDER_ACTION = {"name": "order.open", "label": "Open order", "payload_schema": {"type": "object", "properties": {"id": {"type": "string"}},
                 "required": ["id"], "additionalProperties": False}, "payload_bindings": {"id": {"source": "data", "path": "/order/id"}}}
_REGION_ACTION = {"name": "region.open", "label": "Open region", "payload_schema": {"type": "object", "properties": {"region": {"type": "string"}},
                  "required": ["region"], "additionalProperties": False},
                  "payload_bindings": {"region": {"source": "data", "path": "/geo/result/region"}}}

HAND: list[tuple[str, Any, str, list[dict[str, Any]]]] = [
    ("bar-without-series", {"rows": [{"label": "A", "a": 1, "b": 2}, {"label": "B", "a": 3, "b": 4}]},
     '<ui-chart source="{$/rows}" kind="bar" label-path="label" />', []),
    ("pie-without-series", {"rows": [{"label": "A", "v": 1}, {"label": "B", "v": 2}]},
     '<ui-chart source="{$/rows}" kind="pie" label-path="label" />', []),
    ("radar", {"rows": [{"label": f"L{i}", "s": 0.5} for i in range(5)]},
     '<ui-chart source="{$/rows}" kind="radar" label-path="label" series-paths="s" />', []),
    ("area-stacked", {"rows": [{"label": f"2026-0{i}", "a": i, "b": i} for i in range(1, 4)]},
     '<ui-chart source="{$/rows}" kind="area" variant="stacked" label-path="label" series-paths="a,b" />', []),
    ("timeline", {"report": {"steps": [{"title": "A", "detail": "d", "state": "done"}, {"title": "B", "state": "current"}]}},
     '<ui-timeline source="{$/report/steps}" />', []),
    ("comparison", {"columns": [{"label": "Now", "unit": "%"}], "rows": [{"label": "A", "cells": [{"value": 1, "previous": 0}]},
                                                                       {"label": "B", "cells": [{"value": "ok", "tone": "positive"}]}]},
     '<ui-comparison columns="{$/columns}" rows="{$/rows}" />', []),
    ("result-list-with-icons", {"items": [{"id": "a", "name": "A", "meta": "m", "icon": "search"}, {"id": "b", "name": "B", "meta": "n", "icon": "search"}]},
     '<ui-result-list source="{$/items}" id-path="id" title-path="name" meta-path="meta" icon-path="icon" action="ch.open" />', [_ITEM_ACTION]),
    ("form", {"form": {"plan": "a", "seats": 4, "tags": ["x"], "ok": True, "note": "hi",
                       "opts": [{"value": "a", "label": "A"}, {"value": "b", "label": "B", "disabled": True}],
                       "topts": [{"value": "x", "label": "X"}, {"value": "y", "label": "Y"}]}},
     '<ui-form action="f.save" submit-label="Save"><ui-select field-id="plan" value="{$/form/plan}" label="Plan" options="{$/form/opts}" />'
     '<ui-slider field-id="seats" value="{$/form/seats}" label="Seats" min="0" max="10" step="2" />'
     '<ui-checkbox-group field-id="tags" value="{$/form/tags}" label="Tags" options="{$/form/topts}" />'
     '<ui-checkbox field-id="ok" value="{$/form/ok}" label="OK" />'
     '<ui-textarea field-id="note" value="{$/form/note}" label="Note" /></ui-form>', [_FORM_ACTION]),
    ("scalars", {"title": "T", "summary": "S", "n": 3, "status": "Open", "tone": "positive", "progress": 40, "url": "https://example.test/a.png"},
     '<ui-title value="{$/title}" role="title" /><ui-text value="{$/summary}" /><ui-stat label="N" value="{$/n}" />'
     '<ui-chip label="{$/status}" tone="{$/tone}" /><ui-progress value="{$/progress}" label="Done" />'
     '<ui-image source="{$/url}" alt="Pic" caption="Cap" ratio="wide" />', []),
    ("omitted-blocks", {"n": 1, "steps": [], "rows": []},
     '<ui-stat label="N" value="{$/n}" /><ui-timeline source="{$/steps}" /><ui-chart source="{$/rows}" kind="bar" label-path="label" />', []),
    ("tool-array", [{"tool": "geo", "result": {"region": "EU"}},
                    {"tool": "kpi", "arguments": {"d": 1}, "result": {"n": 3, "rows": [{"label": "A", "v": 1}, {"label": "B", "v": 2}]}}],
     '<ui-stat label="N" value="{$/kpi/result/n}" /><ui-chart source="{$/kpi/result/rows}" kind="bar" label-path="label" />'
     '<ui-button label="Open region" action="region.open" />', [_REGION_ACTION]),
    ("tool-array-form", [{"tool": "other", "result": {"x": 1}},
                         {"tool": "prefs", "result": {"choice": "x", "opts": [{"value": "x", "label": "X"}, {"value": "y", "label": "Y"}]}}],
     '<ui-stat label="X" value="{$/other/result/x}" /><ui-form action="prefs.save" submit-label="Send">'
     '<ui-select field-id="choice" value="{$/prefs/result/choice}" label="Pick" options="{$/prefs/result/opts}" /></ui-form>',
     [_TOOL_FORM_ACTION]),
    ("tool-array-omitted", [{"tool": "kpi", "result": {"n": 1}}, {"tool": "trend", "result": {"rows": []}}],
     '<ui-stat label="N" value="{$/kpi/result/n}" /><ui-chart source="{$/trend/result/rows}" kind="bar" label-path="label" series-paths="v" />', []),
    ("list-rows", {"team": {"players": [{"name": "Kim", "role": "Keeper", "goals": 0}, {"name": "Lee", "role": "Wing", "goals": 4}]}},
     '<ui-list source="{$/team/players}"><ui-row><ui-text value="{$./name}" /><ui-stat label="Goals" value="{$./goals}" />'
     '<ui-chip label="{$./role}" /></ui-row></ui-list>', []),
    ("filled-words", {"order": {"id": "A-7", "date": "2026-05-02T09:30:00Z", "count": 3, "place": "Oslo", "paid": True}},
     '<ui-title value="Order {$/order/id}" role="title" /><ui-meta value="{$/order/date}" />'
     '<ui-caption value="Due {$/order/date} · {$/order/count} items · {$/order/place} · Paid: {$/order/paid}" />'
     '<ui-button label="Open order" action="order.open" />', [_ORDER_ACTION]),
    ("filled-time-and-list", {"at": "2026-05-02T09:30:00Z", "tags": ["new", "paid"], "n": 2},
     '<ui-text value="{$/at}" /><ui-text value="{$/tags}" /><ui-stat label="Next" value="{$/at}" /><ui-stat label="N" value="{$/n}" />', []),
    ("filled-rows", {"goals": [{"player": "Kim", "minute": 12, "at": "2026-05-02T09:30:00Z"},
                               {"player": "Lee", "minute": 80, "at": "2026-05-02T10:44:00Z"}]},
     '<ui-list source="{$/goals}"><ui-row><ui-text value="{$./player}" /><ui-meta value="{$./minute} min · {$./at}" />'
     '<ui-caption value="{$./at}" /></ui-row></ui-list>', []),
    ("filled-rows-optional", {"goals": [{"player": "Kim", "note": "Header"}, {"player": "Lee"}], "team": "Red"},
     '<ui-list source="{$/goals}"><ui-column><ui-text value="{$./player} for {$/team}" /><ui-caption value="Note: {$./note}" /></ui-column></ui-list>', []),
    ("filled-row-gaps", {"runs": [{"km": 5, "note": "Hot"}, {"km": None}, {"km": 12.5, "note": None}]},
     '<ui-list source="{$/runs}"><ui-row><ui-stat label="km" value="{$./km}" /><ui-caption value="{$./note}" /></ui-row></ui-list>', []),
    ("filled-row-names", {"slots": [{"id": "a", "n": 2, "at": "2026-05-02T09:30:00Z", "tags": ["x", "y"], "pic": "https://example.test/a.png"},
                                    {"id": "b", "n": 5, "at": "2026-05-02T10:44:00Z", "tags": ["z"], "pic": "https://example.test/b.png"}]},
     '<ui-list source="{$/slots}"><ui-column><ui-caption value="{$./at}" /><ui-image source="{$./pic}" alt="{$./tags}" />'
     '<ui-stat label="{$./at}" value="{$./n}" /><ui-button label="{$./at}" action="ch.open" /></ui-column></ui-list>', [_ITEM_ACTION]),
    ("filled-tool-array", [{"tool": "geo", "result": {"region": "EU", "at": "2026-05-02T00:00:00Z"}},
                           {"tool": "kpi", "result": {"n": 3, "rows": [{"label": "A", "v": 1}, {"label": "B", "v": 2}]}}],
     '<ui-title value="Region {$/geo/result/region}" role="title" /><ui-caption value="{$/kpi/result/n} orders since {$/geo/result/at}" />'
     '<ui-list source="{$/kpi/result/rows}"><ui-row><ui-text value="{$./label}: {$./v}" /></ui-row></ui-list>', []),
    ("filled-slips", {"order": {"date": "2026-05-02", "items": [{"name": "Tea"}]}},
     '<ui-text value="{$/data/order/date}" /><ui-caption value="On {$/order.date}, {$/order.items[0].name}" />'
     '<ui-list source="{$/order/items}"><ui-row><ui-text value="{$/name}" /></ui-row></ui-list>', []),
]


def _corpus() -> list[tuple[str, GenerateRequest, str]]:
    cases: list[tuple[str, GenerateRequest, str]] = []
    for name, data, markup, actions in HAND:
        cases.append((f"hand:{name}", _request(f"diff.hand.{name}", "Show it", _plant_unused(data), actions,
                                               [action["name"] for action in actions]), f"<ui-surface>{markup}</ui-surface>"))
    return cases


# ---- mutations: the same fixed operators the round-4 review harness used --------------------

_DELETE = object()


def _walk(value: Any, path: str = "") -> list[tuple[str, Any]]:
    found = [(path, value)]
    if isinstance(value, dict):
        for key, child in value.items():
            found += _walk(child, path + "/" + key.replace("~", "~0").replace("/", "~1"))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            found += _walk(child, f"{path}/{index}")
    return found


def _set(document: Any, path: str, change: Any) -> Any:
    document = deepcopy(document)
    if not path:
        return change(document)
    tokens = [token.replace("~1", "/").replace("~0", "~") for token in path.lstrip("/").split("/")]
    parent = document
    for token in tokens[:-1]:
        parent = parent[int(token)] if isinstance(parent, list) else parent[token]
    key: Any = int(tokens[-1]) if isinstance(parent, list) else tokens[-1]
    result = change(parent[key])
    if result is _DELETE:
        del parent[key]
    else:
        parent[key] = result
    return document


def _flip(value: Any) -> Any:
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return 1
    return value


def _append_row(rows: list[Any]) -> list[Any]:
    row = deepcopy(rows[-1])
    for key, value in row.items():
        if key in ("id", "value") and isinstance(value, str):
            row[key] = value + "_n"
        elif key in ("label", "title", "name") and isinstance(value, str):
            row[key] = value + " new"
    return rows + [row]


def _mutations(original: Any) -> list[tuple[str, Any]]:
    found: list[tuple[str, Any]] = []
    nodes = _walk(original)
    for path, value in nodes:
        if isinstance(value, list) and value and all(isinstance(row, dict) for row in value):
            found += [
                (f"empty {path}", _set(original, path, lambda rows: [])),
                (f"reverse {path}", _set(original, path, lambda rows: list(reversed(rows)))),
                (f"append-row {path}", _set(original, path, _append_row)),
                (f"repeat-row {path}", _set(original, path, lambda rows: rows + [deepcopy(rows[0])])),
                (f"add-number-field {path}", _set(original, path, lambda rows: [{**row, "zz_extra": 7} for row in rows])),
                (f"add-text-field {path}", _set(original, path, lambda rows: [{**row, "zz_note": UNUSED} for row in rows])),
            ]
            for key in list(value[0])[:6]:
                found += [
                    (f"drop-field {path}/*/{key}", _set(original, path, lambda rows, k=key: [{f: v for f, v in row.items() if f != k} for row in rows])),
                    (f"null-field {path}/0/{key}", _set(original, path, lambda rows, k=key: [{**rows[0], k: None}] + rows[1:])),
                    (f"flip-field {path}/0/{key}", _set(original, path, lambda rows, k=key: [{**rows[0], k: _flip(rows[0].get(k))}] + rows[1:])),
                    (f"write-field {path}/0/{key}", _set(original, path, lambda rows, k=key: [{**rows[0], k: WRITTEN}] + rows[1:])),
                    (f"whitespace-field {path}/0/{key}", _set(original, path, lambda rows, k=key: [{**rows[0], k: " \t "}] + rows[1:])),
                    (f"zero-width-field {path}/0/{key}", _set(original, path, lambda rows, k=key: [{**rows[0], k: "\u200b"}] + rows[1:])),
                ]
        elif value == [] and path:
            # A block left out at generation because its source was empty.
            found += [(f"null-empty {path}", _set(original, path, lambda rows: None)),
                      (f"object-for-empty {path}", _set(original, path, lambda rows: {})),
                      (f"delete-empty {path}", _set(original, path, lambda rows: _DELETE))]
        elif not isinstance(value, (dict, list)) and path:
            if any(path.startswith(parent + "/") and isinstance(rows, list) for parent, rows in nodes if parent != path):
                continue  # Row fields are covered by the row operators above.
            found += [
                (f"null {path}", _set(original, path, lambda leaf: None)),
                (f"flip {path}", _set(original, path, _flip)),
                (f"delete {path}", _set(original, path, lambda leaf: _DELETE)),
            ]
            if isinstance(value, str):
                found += [(f"blank {path}", _set(original, path, lambda leaf: "")),
                          (f"write {path}", _set(original, path, lambda leaf: WRITTEN)),
                          (f"whitespace {path}", _set(original, path, lambda leaf: " \t ")),
                          (f"zero-width {path}", _set(original, path, lambda leaf: "\u200b"))]
    if isinstance(original, list) and all(isinstance(entry, dict) and "tool" in entry for entry in original):
        failed = deepcopy(original)
        failed[0] = {"tool": failed[0]["tool"], "error": {"message": "timeout"}}
        found += [("tools reversed", list(reversed(deepcopy(original)))), ("first tool failed", failed),
                  ("extra tool", deepcopy(original) + [{"tool": "zz_extra", "result": {"x": 1}}]),
                  ("repeated first tool name", deepcopy(original) + [deepcopy(original[0])]),
                  ("repeated last tool name", deepcopy(original) + [deepcopy(original[-1])])]
    return found


# ---- the two paths -----------------------------------------------------------------------------

def _generate(request: GenerateRequest, markup: str) -> Any:
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            return ProviderTextResult(text=markup, run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
        return create_widget_artifact_result(request, SETTINGS)


def _refresh(request: GenerateRequest, generated: Any, data: Any) -> DataUpdateRejected | Any:
    """The refusal, or the runtime data the refresh delivers."""
    artifact = generated.artifact
    try:
        update = compile_data_update(request, data, projection_plan=deepcopy(generated.projection_plan),
                                     surface_messages=artifact.messages, surface_id=artifact.surface_id,
                                     run_id=artifact.run_id, update_id="update.diff", revision=1, source=artifact.source,
                                     catalog_id=artifact.catalog.id, catalog_version=artifact.catalog.version)
    except DataUpdateRejected as refusal:
        return refusal
    return update.messages[0]["updateDataModel"]["value"]


def _regenerate(request: GenerateRequest, data: Any, markup: str, icons: Any) -> tuple[str, str] | list[Any]:
    """Regeneration's refusal (code, message), or the messages of the card it publishes."""
    try:
        changed = GenerateRequest.model_validate({**request.model_dump(mode="json"), "data": data})
    except ValueError:
        return ("request_invalid", "")
    try:
        output = compile_widget_surface(
            WidgetCompileRequest(request=widget_request_from_generate_request(changed), widget_lpml=markup),
            SETTINGS, allowed_icon_names=icons)
        return artifact_from_widget_output(changed, output, run_id="run.regenerated").messages
    except ValueError as refusal:
        return (str(getattr(refusal, "code", type(refusal).__name__)), str(refusal))


# ---- what a card shows ------------------------------------------------------------------------

_ABSENT = "<absent>"


def _resolve(document: Any, pointer: str) -> Any:
    for raw in pointer.lstrip("/").split("/") if pointer else []:
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(document, dict) and token in document:
            document = document[token]
        elif isinstance(document, list) and token.isdigit() and int(token) < len(document):
            document = document[int(token)]
        else:
            return _ABSENT
    return document


def _shown(messages: list[Any], data: Any | None = None) -> Any:
    """The card as a reader sees it: every binding replaced by the value it reads.

    A property that reads nothing is left out, as a renderer draws nothing for it.
    """
    create = messages[0]["createSurface"]
    by_id = {component["id"]: component for component in create["components"]}
    model = deepcopy(create["dataModel"])
    if data is not None:
        model["data"] = data

    def value(item: Any, row: Any) -> Any:
        if isinstance(item, dict):
            if set(item) == {"path"} and isinstance(item["path"], str):
                pointer = item["path"]
                return {"=": _resolve(model, pointer) if pointer.startswith("/") else _resolve(row, "/" + pointer)}
            return {key: value(child, row) for key, child in sorted(item.items())
                    if key != "id" and value(child, row) != {"=": _ABSENT}}
        if isinstance(item, list):
            return [value(child, row) for child in item]
        return item

    def node(component_id: str, row: Any = None) -> Any:
        shown: dict[str, Any] = {}
        for key, item in sorted(by_id[component_id].items()):
            if key == "id":
                continue
            if key == "children" and isinstance(item, list):
                shown[key] = [node(child, row) for child in item]
            elif key == "children" and isinstance(item, dict) and "componentId" in item:
                rows = _resolve(model, item["path"])
                shown[key] = [node(item["componentId"], each) for each in (rows if isinstance(rows, list) else [])]
            elif key == "valuePath" and isinstance(item, str):
                shown[key] = {"=": _resolve(model, item)}
            elif value(item, row) != {"=": _ABSENT}:
                shown[key] = value(item, row)
        return shown

    return node("root")


def _shows_no_rows(shown: Any) -> bool:
    """A component an emptied list leaves on the card: its rows, or all its children, are gone."""
    if not isinstance(shown, dict):
        return False
    children = shown.get("children")
    if isinstance(children, list):
        return not children or all(_shows_no_rows(child) for child in children)
    return any(item == {"=": []} for item in shown.values())


def _within(regenerated: Any, refreshed: Any, *, emptied: bool) -> bool:
    """Whether the refreshed card shows everything the regenerated one shows, identically.

    With ``emptied`` the refreshed card may also keep components that show no rows.
    """
    if isinstance(regenerated, dict) and isinstance(refreshed, dict):
        return regenerated.keys() == refreshed.keys() and all(
            _within(regenerated[key], refreshed[key], emptied=emptied) for key in regenerated)
    if isinstance(regenerated, list) and isinstance(refreshed, list):
        if not emptied:
            return len(regenerated) == len(refreshed) and all(
                _within(a, b, emptied=False) for a, b in zip(regenerated, refreshed))
        position = 0
        for item in refreshed:
            if position < len(regenerated) and _within(regenerated[position], item, emptied=True):
                position += 1
            elif not _shows_no_rows(item):
                return False
        return position == len(regenerated)
    return type(regenerated) is type(refreshed) and regenerated == refreshed


def _leaves(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set().union(*(_leaves(item) for item in value.values())) if value else set()
    if isinstance(value, list):
        return set().union(*(_leaves(item) for item in value)) if value else set()
    return {json.dumps(value)}


def _settles_series(markup: str) -> bool:
    """Whether a chart in this markup leaves its series to be read from the first rows."""
    root = parse_widget_lpml(markup)
    return any("series-paths" not in node.attributes for node in _walk_nodes(root) if node.tag == "ui-chart")


def _walk_nodes(node: Any) -> list[Any]:
    return [node, *(found for child in node.children for found in _walk_nodes(child))]


def _frozen_layout(regenerated: tuple[str, str]) -> bool:
    code, message = regenerated
    return code == "empty_surface" or (code == "component_value_invalid" and "has no series-paths" in message)


@dataclass
class Findings:
    runs: int = 0
    refusals: int = 0
    both_accept: int = 0
    looser: list[str] = field(default_factory=list)
    stricter: list[str] = field(default_factory=list)
    shown_differently: list[str] = field(default_factory=list)
    unlocated: list[str] = field(default_factory=list)
    leaking: list[str] = field(default_factory=list)


@pytest.fixture(scope="module")
def findings() -> Findings:
    """Send every mutation both ways once; the tests below read different parts of the result."""
    found = Findings()
    for name, request, markup in _corpus():
        generated = _generate(request, markup)
        icons = generated.projection_plan["validation"]["allowed_icon_names"]
        settles = _settles_series(markup)
        for label, data in _mutations(request.data):
            found.runs += 1
            where = f"{name} | {label}"
            refreshed = _refresh(request, generated, data)
            regenerated = _regenerate(request, data, markup, icons)
            if isinstance(refreshed, DataUpdateRejected):
                found.refusals += 1
                message = str(refreshed)
                # A chart that settled its series from the first rows keeps them, so a row that
                # loses one of those numbers is refused; regeneration settles them again.
                lost_by_one_item = refreshed.code == "missing_binding" and label == f"null-field {refreshed.path}"
                if isinstance(regenerated, list) and not lost_by_one_item and not (
                        settles and refreshed.code in {"missing_binding", "invalid_binding_type"}):
                    found.stricter.append(f"{where}: refresh refuses with {refreshed.code} {refreshed.path}")
                if not refreshed.path and not (refreshed.code == "invalid_tool_source"
                                               and "Selected source declaration: /" in message):
                    found.unlocated.append(f"{where}: {refreshed.code} {message[:120]}")
                if "{$" in message or UNUSED in message or WRITTEN in message or UNUSED in refreshed.path:
                    found.leaking.append(f"{where}: {json.dumps(message[:160])}")
                continue
            if isinstance(regenerated, tuple):
                if not _frozen_layout(regenerated):
                    found.looser.append(f"{where}: regeneration refuses with {regenerated[0]}")
                continue
            found.both_accept += 1
            emptied = label.startswith("empty ")
            # Regeneration may take a new number field into series it settles again.
            reseries = settles and label.startswith("add-number-field")
            shown, expected = _shown(generated.artifact.messages, refreshed), _shown(regenerated)
            delivered = _leaves(refreshed) - _leaves(regenerated[0]["createSurface"]["dataModel"]["data"])
            if not (_within(expected, shown, emptied=emptied) or reseries) or (delivered and not emptied):
                found.shown_differently.append(f"{where}: {sorted(delivered)[:3]}")
    assert found.runs > 450 and found.refusals > 200 and found.both_accept > 200
    return found


def test_refresh_accepts_nothing_regeneration_refuses_outside_the_frozen_layout(findings: Findings) -> None:
    assert not findings.looser, "\n".join(findings.looser[:20])


def test_refresh_refuses_nothing_regeneration_accepts_outside_the_frozen_series(findings: Findings) -> None:
    assert not findings.stricter, "\n".join(findings.stricter[:20])


def test_when_both_accept_the_refreshed_card_shows_what_regeneration_shows(findings: Findings) -> None:
    assert not findings.shown_differently, "\n".join(findings.shown_differently[:20])


def test_every_refresh_refusal_names_its_place_in_the_submitted_data(findings: Findings) -> None:
    assert not findings.unlocated, "\n".join(findings.unlocated[:20])


def test_refresh_refusals_carry_no_binding_syntax_or_submitted_values(findings: Findings) -> None:
    assert not findings.leaking, "\n".join(findings.leaking[:20])
