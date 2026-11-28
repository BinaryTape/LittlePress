"""Boundary regressions for private input reads and the shallow Widget wire."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_generation.lpml import (
    MISSING,
    FoundationCompileError,
    WidgetLpmlFrontend,
    canonical_pointer,
    project_widget_data,
    read_source,
    refresh_widget_data,
)
from littlepress_foundation.contracts import AuthoringNode, GenerateRequest, HostActions
from lpml_test_helpers import compile_authoring_document


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"


def request(data: Any, **materials: Any) -> GenerateRequest:
    payload = json.loads(
        (FOUNDATION_ROOT / "contracts/fixtures/valid/generate-request-prepared-data.json").read_text()
    )
    payload.update(data=data, **materials)
    return GenerateRequest.model_validate(payload)


def actions() -> HostActions:
    return HostActions.model_validate(
        {
            "allowed": [
                {
                    "name": "item.open",
                    "label": "Open",
                    "risk": "low",
                    "loading_behavior": "component",
                    "invokes_model": False,
                    "payload_schema": {
                        "type": "object",
                        "properties": {
                            "item_id": {"type": "string"},
                            "context": {"type": "number"},
                        },
                        "required": ["item_id", "context"],
                        "additionalProperties": False,
                    },
                    "payload_bindings": {
                        "item_id": {"source": "item", "path": "/id"},
                        "context": {"source": "data", "path": "/context/result/value"},
                    },
                }
            ],
            "required": ["item.open"],
        }
    )


def list_components() -> list[dict[str, Any]]:
    return [
        {
            "id": "root",
            "component": "LPStack_Default",
            "children": {"componentId": "row", "path": "/data/items/result/rows"},
        },
        {
            "id": "row",
            "component": "LPListRow_Default",
            "itemId": {"path": "id"},
            "title": {"path": "title"},
            "tapAction": {
                "event": {
                    "name": "item.open",
                    "context": {
                        "item_id": {"path": "id"},
                        "context": {"path": "/data/context/result/value"},
                    },
                }
            },
        },
    ]


def test_tool_reordering_new_rows_and_leaf_privacy_share_one_frozen_plan() -> None:
    data: list[dict[str, Any]] = [
        {"tool": "items", "result": {"rows": [{"id": "a", "title": "A", "secret": "PRIVATE"}]}},
        {"tool": "context", "result": {"value": 7, "secret": "PRIVATE"}},
    ]
    projection = project_widget_data(data, list_components(), actions())
    assert "PRIVATE" not in json.dumps(projection.data)
    assert "secret" not in json.dumps(projection.components)
    assert projection.data == {"v0": [{"id": "a", "title": "A"}], "v1": 7}
    restored = json.loads(json.dumps(projection.plan))
    updated = [
        {"tool": "context", "result": {"value": 8}},
        {
            "tool": "items",
            "result": {
                "rows": [{"id": "b", "title": "B", "secret": "PRIVATE"}, {"id": "a", "title": "A2"}]
            },
        },
    ]
    assert refresh_widget_data(updated, restored) == {
        "v0": [{"id": "b", "title": "B"}, {"id": "a", "title": "A2"}],
        "v1": 8,
    }
    assert projection.components[0]["children"]["path"] == "/data/v0"
    assert projection.actions.allowed[0].payload_bindings["context"].path == "/v1"
    assert (
        projection.plan["source_actions"]["allowed"][0]["payload_bindings"]["context"]["path"]
        == "/context/result/value"
    )


@pytest.mark.parametrize(
    "fault,code",
    [
        ("duplicate_tool", "invalid_tool_source"),
        ("missing_tool", "invalid_tool_source"),
        ("duplicate_id", "invalid_item_id"),
        ("wrong_type", "invalid_binding_type"),
        ("missing_action", "missing_binding"),
    ],
)
def test_refresh_refuses_invalid_sources_without_mutating_previous_projection(
    fault: str, code: str
) -> None:
    data: list[dict[str, Any]] = [
        {"tool": "items", "result": {"rows": [{"id": "a", "title": "A"}]}},
        {"tool": "context", "result": {"value": 7}},
    ]
    projection = project_widget_data(data, list_components(), actions())
    if fault == "duplicate_tool":
        data.append(data[0])
    elif fault == "missing_tool":
        data.pop(0)
    elif fault == "duplicate_id":
        data[0]["result"]["rows"].append({"id": "a", "title": "A2"})
    elif fault == "wrong_type":
        data[0]["result"]["rows"][0]["title"] = None
    else:
        data[1]["result"] = {"secret": "PRIVATE"}
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(data, projection.plan)
    assert caught.value.code == code
    if fault == "wrong_type":
        assert caught.value.path == "/items/result/rows/0/title"
        assert "string" in str(caught.value)
    elif fault == "duplicate_id":
        assert caught.value.path == "/items/result/rows/1/id"
    assert "PRIVATE" not in str(caught.value)
    assert projection.data == {"v0": [{"id": "a", "title": "A"}], "v1": 7}


def test_named_sources_are_strict_but_business_and_report_positions_remain_valid() -> None:
    tools = [{"tool": "sales", "result": 3}, {"tool": "sales", "result": 4}]
    assert canonical_pointer(tools, "/0/result") == ("/0/result", None)
    assert canonical_pointer(tools, "/sales/result")[1] is not None
    assert canonical_pointer(tools, "/0/result", strict_tools=True)[1] is not None
    for value in [tools, [{"tool": "123", "result": 3}], [{"tool": "", "result": 3}]]:
        with pytest.raises(FoundationCompileError):
            project_widget_data(
                value,
                [{"id": "root", "component": "lp.text", "text": {"path": "/data/0/result"}}],
                HostActions(allowed=[], required=[]),
            )
    ordinary = [{"value": 4}, {"tool": "sales", "result": 3}]
    assert canonical_pointer(ordinary, "/0/value", strict_tools=True) == ("/0/value", None)


def test_large_and_deep_source_only_delivers_one_shallow_leaf() -> None:
    nested: Any = {"value": 4, "secret": "PRIVATE"}
    for _ in range(80):
        nested = {"child": nested}
    data = {"deep": nested, "unused": "x" * 90_000}
    source = "/deep" + "/child" * 80 + "/value"
    req = request(data)
    ir = compile_authoring_document(
        WidgetLpmlFrontend().parse(
            '<ui-surface><ui-stat value="{$' + source + '}" label="Revenue" /></ui-surface>'
        ),
        req,
    )
    assert ir.data_model["data"] == {"v0": 4}
    assert ir.components[-1]["value"] == {"path": "/data/v0"}
    assert "PRIVATE" not in ir.model_dump_json()


@pytest.mark.parametrize("value", [0, False])
def test_primitive_material_can_be_read_at_the_root(value: Any) -> None:
    req = request(value)
    ir = compile_authoring_document(
        WidgetLpmlFrontend().parse('<ui-surface><ui-text value="{$/}" /></ui-surface>'), req
    )
    assert ir.data_model["data"] == {"v0": value}


@pytest.mark.parametrize("value", [None, {}, [], "  "])
def test_empty_material_and_old_request_fields_are_refused(value: Any) -> None:
    with pytest.raises(ValidationError, match="missing_material"):
        request(value, answer="  ")
    assert request(value, answer="Existing analysis.").answer == "Existing analysis."
    with pytest.raises(ValidationError):
        request({"value": 1}, intent="old")


def test_chart_projection_uses_declared_fields_on_new_rows_and_has_a_runtime_budget() -> None:
    components = [
        {
            "id": "root",
            "component": "InsightChart_Line",
            "items": {"path": "/data/rows"},
            "labelField": "month",
            "seriesFields": ["sales"],
        }
    ]
    projection = project_widget_data({"rows": []}, components, HostActions(allowed=[], required=[]))
    assert refresh_widget_data(
        {"rows": [{"month": "Oct", "sales": 3, "secret": "PRIVATE"}]}, projection.plan
    ) == {"v0": [{"month": "Oct", "sales": 3}]}
    with pytest.raises(FoundationCompileError, match="type"):
        refresh_widget_data({"rows": [{"month": "Oct", "sales": "3"}]}, projection.plan)
    with pytest.raises(FoundationCompileError) as caught:
        project_widget_data(
            {"text": "x" * 70_000},
            [{"id": "root", "component": "lp.text", "text": {"path": "/data/text"}}],
            HostActions(allowed=[], required=[]),
        )
    assert caught.value.code == "runtime_data_size"


def test_comparison_nested_cells_only_select_the_documented_display_values() -> None:
    data = {
        "rows": [
            {
                "label": "Search",
                "secret": "PRIVATE",
                "cells": [{"value": 3, "previous": 2, "tone": "positive", "secret": "PRIVATE"}],
            }
        ],
        "columns": [{"label": "Revenue", "unit": "USD", "secret": "PRIVATE"}],
    }
    components = [
        {
            "id": "root",
            "component": "ComparisonTable_Default",
            "items": {"path": "/data/rows"},
            "columns": {"path": "/data/columns"},
        }
    ]
    projection = project_widget_data(data, components, HostActions(allowed=[], required=[]))
    assert projection.data == {
        "v0": [{"label": "Search", "cells": [{"value": 3, "previous": 2, "tone": "positive"}]}],
        "v1": [{"label": "Revenue", "unit": "USD"}],
    }
    assert "PRIVATE" not in json.dumps(projection.data)


def test_form_draft_initial_values_keep_the_submit_schema_and_stable_paths() -> None:
    req = GenerateRequest.model_validate(
        json.loads((Path(__file__).parent / "fixtures/lpml/requests/form-controls.json").read_text())
    )
    document = WidgetLpmlFrontend().parse(
        (Path(__file__).parent / "fixtures/lpml/model-output/form-controls.lpml").read_text()
    )
    ir = compile_authoring_document(document, req)
    field = next(component for component in ir.components if component.get("fieldId") == "accepted")
    assert field["valuePath"].startswith("/data/v")
    form = next(component for component in ir.components if component["component"] == "lp.form")
    assert form["submitAction"]["event"]["context"]["accepted"]["path"] == field["valuePath"]


def test_input_budget_is_distinct_from_the_runtime_budget() -> None:
    with pytest.raises(ValidationError, match="input_size"):
        request({"unused": "x" * 1_048_576})
    nested: Any = 1
    for _ in range(201):
        nested = {"x": nested}
    with pytest.raises(ValidationError, match="input_depth"):
        request(nested)
    with pytest.raises(ValidationError, match="finite"):
        request({"unused": float("inf")})


def test_deep_item_action_leaf_paths_are_projected_to_stable_shallow_fields() -> None:
    nested: Any = {"amount": 3, "secret": "PRIVATE"}
    for _ in range(60):
        nested = {"child": nested}
    path = "/nested" + "/child" * 60 + "/amount"
    registered = actions().model_dump(mode="json")
    action = registered["allowed"][0]
    action["payload_schema"]["properties"]["target"] = {"type": "number"}
    action["payload_schema"]["required"].append("target")
    action["payload_bindings"]["target"] = {"source": "item", "path": path}
    components = list_components()
    components[1]["tapAction"]["event"]["context"]["target"] = {"path": path.lstrip("/")}
    data = [
        {"tool": "items", "result": {"rows": [{"id": "a", "title": "A", "nested": nested}]}},
        {"tool": "context", "result": {"value": 7}},
    ]
    projection = project_widget_data(data, components, HostActions.model_validate(registered))
    runtime_field = projection.components[1]["tapAction"]["event"]["context"]["target"]["path"]
    assert "/" not in runtime_field
    assert projection.data["v0"][0][runtime_field] == 3
    assert projection.actions.allowed[0].payload_bindings["target"].path == "/" + runtime_field
    assert "PRIVATE" not in json.dumps(projection.data)
    assert (
        refresh_widget_data(list(reversed(data)), json.loads(json.dumps(projection.plan)))
        == projection.data
    )


def test_full_lite_runtime_budget_includes_the_runtime_state() -> None:
    req = request({"text": "x" * 65_505})
    document = WidgetLpmlFrontend().parse('<ui-surface><ui-text value="{$/text}" /></ui-surface>')
    with pytest.raises(Exception) as caught:
        compile_authoring_document(document, req)
    assert getattr(caught.value, "code", None) == "runtime_data_size"


@pytest.mark.parametrize("rule", ["enum", "pattern"])
def test_action_schema_failure_keeps_parameter_path_and_rule_without_the_value(rule: str) -> None:
    action_definitions = actions()
    field = "context" if rule == "enum" else "item_id"
    properties: dict[str, Any] = action_definitions.allowed[0].payload_schema["properties"]
    properties[field][rule] = [7] if rule == "enum" else "^a$"
    data: list[dict[str, Any]] = [
        {"tool": "items", "result": {"rows": [{"id": "a", "title": "A"}]}},
        {"tool": "context", "result": {"value": 7}},
    ]
    projection = project_widget_data(data, list_components(), action_definitions)
    if rule == "enum":
        data[1]["result"]["value"] = 812345
    else:
        data[0]["result"]["rows"][0]["id"] = "PRIVATE"
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(data, projection.plan)
    assert caught.value.code == "invalid_action_payload"
    assert caught.value.path == "/actions/item.open/payload/" + field
    assert (
        "allowed values" in str(caught.value) if rule == "enum" else "pattern" in str(caught.value)
    )
    assert "PRIVATE" not in str(caught.value)
    assert "812345" not in str(caught.value)


def test_failed_tool_envelopes_never_switch_to_positional_refresh() -> None:
    data = [{"tool": "sales", "result": {"total": 120}}, {"tool": "ads", "error": "timeout"}]
    assert canonical_pointer(data, "/0/result/total", strict_tools=True)[1]
    projection = project_widget_data(
        data,
        [{"id": "root", "component": "lp.text", "text": {"path": "/data/sales/result/total"}}],
        HostActions(allowed=[], required=[]),
    )
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(
            [{"tool": "ads", "result": {"total": 999}}, {"tool": "sales", "error": "timeout"}],
            projection.plan,
        )
    assert caught.value.code == "missing_binding"
    assert caught.value.path == "/sales/result/total"
    assert projection.data == {"v0": 120}
    for entry in [{"tool": "ads"}, {"tool": "ads", "error": "timeout"}]:
        assert canonical_pointer([data[0], entry], "/0/result/total", strict_tools=True)[1]


@pytest.mark.parametrize("before,after", [(4, "n/a"), (None, True), (False, 4)])
def test_declared_text_types_allow_legal_refreshes(before: Any, after: Any) -> None:
    projection = project_widget_data(
        {"value": before},
        [{"id": "root", "component": "lp.text", "text": {"path": "/data/value"}}],
        HostActions(allowed=[], required=[]),
    )
    assert refresh_widget_data({"value": after}, projection.plan) == {"v0": after}


def test_optional_fields_and_declared_metric_timeline_types_survive_new_rows() -> None:
    empty = HostActions(allowed=[], required=[])
    data = {"rows": [{"id": "a", "title": "A", "meta": "old"}]}
    components = list_components()
    components[0]["children"]["path"] = "/data/rows"
    components[1]["subtitle"] = {"path": "meta"}
    components[1].pop("tapAction")
    projection = project_widget_data(data, components, empty)
    assert refresh_widget_data(
        {"rows": [{"id": "a", "title": "A2"}, {"id": "b", "title": "B"}]}, projection.plan
    ) == {"v0": [{"id": "a", "title": "A2"}, {"id": "b", "title": "B"}]}
    projection = project_widget_data(
        {"rows": [{"label": "A", "value": 12, "icon": "clock"}]},
        [{"id": "root", "component": "MetricStrip_MetricRow", "items": {"path": "/data/rows"}}],
        empty,
    )
    assert refresh_widget_data({"rows": [{"label": "B", "value": "12%"}]}, projection.plan) == {
        "v0": [{"label": "B", "value": "12%"}]
    }
    projection = project_widget_data(
        {"rows": [{"title": "A", "detail": "old", "state": "done"}]},
        [{"id": "root", "component": "BenefitList_StepFlow", "items": {"path": "/data/rows"}}],
        empty,
    )
    assert refresh_widget_data(
        {"rows": [{"title": "B", "detail": None, "state": None}]}, projection.plan
    ) == {"v0": [{"title": "B", "detail": None, "state": None}]}


@pytest.mark.parametrize("value", [{"region": "EU"}, [{"region": "EU"}]])
def test_registered_action_whole_json_parameters_project_only_the_selected_subtree(
    value: Any,
) -> None:
    definitions = actions().model_dump(mode="json")
    action = definitions["allowed"][0]
    action["payload_bindings"] = {"filters": {"source": "data", "path": "/filters"}}
    action["payload_schema"] = {
        "type": "object",
        "properties": {"filters": {"type": "object" if isinstance(value, dict) else "array"}},
        "required": ["filters"],
        "additionalProperties": False,
    }
    component = {
        "id": "root",
        "component": "lp.button",
        "label": "Apply",
        "tapAction": {
            "event": {"name": "item.open", "context": {"filters": {"path": "/data/filters"}}}
        },
    }
    projection = project_widget_data(
        {"filters": value, "unused": "PRIVATE"},
        [component],
        HostActions.model_validate(definitions),
    )
    assert projection.data == {"v0": value}
    assert "PRIVATE" not in json.dumps(projection.data)
    assert (
        refresh_widget_data({"filters": value, "unused": "OTHER_PRIVATE"}, projection.plan)
        == projection.data
    )
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data({"filters": 0}, projection.plan)
    assert caught.value.code == "invalid_action_payload"


def test_overlapping_item_array_reads_keep_runtime_paths_and_never_throw_typeerror() -> None:
    definitions = actions().model_dump(mode="json")
    action = definitions["allowed"][0]
    action["payload_bindings"] = {
        "tags": {"source": "item", "path": "/tags"},
        "first": {"source": "item", "path": "/tags/0"},
    }
    action["payload_schema"] = {
        "type": "object",
        "properties": {
            "tags": {"type": "array", "items": {"type": "string"}},
            "first": {"type": "string"},
        },
        "required": ["tags", "first"],
        "additionalProperties": False,
    }
    components = list_components()
    components[0]["children"]["path"] = "/data/rows"
    components[1]["tapAction"]["event"]["context"] = {
        "tags": {"path": "tags"},
        "first": {"path": "tags/0"},
    }
    projection = project_widget_data(
        {"rows": [{"id": "a", "title": "A", "tags": ["x", "y"], "unused": "PRIVATE"}]},
        components,
        HostActions.model_validate(definitions),
    )
    assert "PRIVATE" not in json.dumps(projection.data)
    assert projection.actions.allowed[0].payload_bindings["first"].path == "/tags/0"
    assert refresh_widget_data(
        {"rows": [{"id": "b", "title": "B", "tags": ["z"]}]}, projection.plan
    )["v0"][0]["tags"] == ["z"]


def test_request_refusals_and_projection_depth_keep_structured_codes() -> None:
    materials: list[Any] = [None, {}, [], "\ufeff"]
    for material in materials:
        with pytest.raises(ValidationError) as caught:
            request(material)
        assert caught.value.errors()[0]["type"] == "missing_material"
    assert request("\u001c").data == "\u001c"
    with pytest.raises(ValidationError) as caught:
        request(0, question="\ufeff")
    assert caught.value.errors()[0]["type"] == "missing_question"
    data: Any = 0
    for _ in range(201):
        data = {"child": data}
    with pytest.raises(FoundationCompileError) as failure:
        project_widget_data(
            data,
            [{"id": "root", "component": "lp.text", "text": {"path": "/data"}}],
            HostActions(allowed=[], required=[]),
        )
    assert failure.value.code == "input_depth"


@pytest.mark.parametrize("title", [2024, 0, True, False, "2024"])
def test_result_titles_are_nonempty_display_scalars(title: Any) -> None:
    components = [
        {
            "id": "root",
            "component": "lp.stack",
            "children": {"componentId": "row", "path": "/data/rows"},
        },
        {
            "id": "row",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "year"},
        },
    ]
    projection = project_widget_data(
        {"rows": [{"id": "a", "year": title}]}, components, HostActions(allowed=[], required=[])
    )
    assert refresh_widget_data({"rows": [{"id": "a", "year": title}]}, projection.plan) == {
        "v0": [{"id": "a", "year": title}]
    }
    invalid: Any
    for invalid in [None, "", " ", {}, []]:
        with pytest.raises(FoundationCompileError):
            refresh_widget_data({"rows": [{"id": "a", "year": invalid}]}, projection.plan)


@pytest.mark.parametrize(
    "parent,child,value",
    [
        ("/profile", "/profile/name", {"name": "Ada", "age": 30}),
        ("/picked", "/picked/0", ["core"]),
        ("/a", "/a/~0x~1y", {"~x/y": "Ada"}),
    ],
)
def test_ancestor_and_descendant_reads_share_storage_without_losing_validation(
    parent: str, child: str, value: Any
) -> None:
    data = {parent[1:]: value, "ab": "sibling", "private": "UNUSED"}
    action = {
        "name": "save",
        "label": "Save",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"parent": {}, "child": {}},
            "additionalProperties": False,
        },
        "payload_bindings": {
            "parent": {"source": "data", "path": parent},
            "child": {"source": "data", "path": child},
        },
    }
    projection = project_widget_data(
        data,
        [
            {
                "id": "form",
                "component": "lp.form",
                "children": ["field"],
                "submitAction": {
                    "event": {
                        "name": "save",
                        "context": {
                            "parent": {"path": "/data" + parent},
                            "child": {"path": "/data" + child},
                        },
                    }
                },
            },
            {
                "id": "field",
                "component": "lp.input-field",
                "fieldId": "name",
                "valuePath": "/data" + child,
            },
            {"id": "other", "component": "lp.text", "text": {"path": "/data/ab"}},
        ],
        HostActions.model_validate({"allowed": [action], "required": ["save"]}),
    )
    assert (
        projection.components[1]["valuePath"]
        == projection.components[0]["submitAction"]["event"]["context"]["child"]["path"]
    )
    assert projection.components[1]["valuePath"].startswith(
        projection.components[0]["submitAction"]["event"]["context"]["parent"]["path"] + "/"
    )
    assert list(projection.data.values()) == [value, "sibling"]
    assert "UNUSED" not in json.dumps(projection.data)
    changed = json.loads(json.dumps(data))
    if isinstance(value, list):
        changed[parent[1:]][0] = {}
    else:
        changed[parent[1:]][next(iter(value))] = {}
    with pytest.raises(FoundationCompileError):
        refresh_widget_data(changed, projection.plan)


def test_tool_usage_rows_remain_positional_but_mixed_call_envelopes_remain_named() -> None:
    ordinary = [{"tool": "web_search", "calls": 120}, {"tool": "web_search", "calls": 50}]
    assert canonical_pointer(ordinary, "/0/calls", strict_tools=True) == ("/0/calls", None)
    for tail in [{"tool": "ads"}, {"tool": "ads", "error": "timeout", "latency": 5}]:
        calls = [{"tool": "sales", "result": {"total": 120}, "vendor": "meta"}, tail]
        assert canonical_pointer(calls, "/0/result/total", strict_tools=True)[1]
        assert canonical_pointer(calls[::-1], "/sales/result/total", strict_tools=True) == (
            "/1/result/total",
            None,
        )
    assert canonical_pointer(
        [{"tool": "ads", "arguments": {}}, {"tool": "ads", "error": "timeout"}],
        "/ads/error",
        strict_tools=True,
    )[1]


def test_atlas_heading_uses_display_rules_and_failed_bare_pointer_is_a_widget_binding() -> None:
    from littlepress_generation.lpml.slips import read_bare_pointer

    projection = project_widget_data(
        {"h": 2024},
        [{"id": "root", "component": "MetricStrip_MetricRow", "heading": {"path": "/data/h"}}],
        HostActions(allowed=[], required=[]),
    )
    assert refresh_widget_data({"h": "Q3 2024"}, projection.plan) == {"v0": "Q3 2024"}
    failed = [{"tool": "ads", "error": "timeout"}]
    assert (
        read_bare_pointer("ui-text", "value", "$/ads/error", failed, strict_tools=True)
        == "{$/ads/error}"
    )
    assert read_bare_pointer("ui-text", "value", "$/ads/error", failed) == "$/ads/error"


@pytest.mark.parametrize(
    "source",
    [
        '<ui-image source="{$/img}" alt="{$/t}"/>',
        '<ui-icon name="activity" label="{$/t}"/>',
        '<ui-chart source="{$/rows}" title="{$/t}"/>',
    ],
)
def test_reused_accessible_bindings_are_rewritten_from_original_values(source: str) -> None:
    data = {
        "img": "https://example.com/photo.png",
        "t": "A helpful label",
        "rows": [{"label": "A", "value": 4}],
    }
    ir = compile_authoring_document(
        WidgetLpmlFrontend().parse("<ui-surface>" + source + "</ui-surface>"),
        request(data, actions={"allowed": [], "required": []}),
    )
    assert "A helpful label" in json.dumps(ir.data_model)
    same = {"path": "/data/t"}
    original = [
        {"id": "root", "component": "lp.text", "text": same, "accessibility": {"label": same}}
    ]
    projection = project_widget_data(data, original, HostActions(allowed=[], required=[]))
    assert same == {"path": "/data/t"}
    assert projection.components[0]["text"] == projection.components[0]["accessibility"]["label"]


def test_named_series_labels_share_the_normal_binding_reader() -> None:
    data = [
        {"tool": "trend", "result": {"rows": [{"label": "A", "value": 4}], "names": ["Revenue"]}}
    ]
    source = '<ui-surface><ui-chart source="{$/trend/result/rows}" label-path="label" series-paths="value" series-labels="{$/trend/result/names}" summary="Chart"/></ui-surface>'
    ir = compile_authoring_document(
        WidgetLpmlFrontend().parse(source), request(data, actions={"allowed": [], "required": []})
    )
    # Lite renders the row fallback; its compiler validates names without emitting them.
    assert ir.data_model["data"] == {"v0": [{"label": "A", "value": 4}]}
    broken = [{"tool": "trend", "result": {"rows": [{"label": "A", "value": 4}]}}]
    from littlepress_generation.lpml import AuthoringCompileError

    with pytest.raises(AuthoringCompileError) as caught:
        compile_authoring_document(
            WidgetLpmlFrontend().parse(source),
            request(broken, actions={"allowed": [], "required": []}),
        )
    assert caught.value.code == "missing_binding"


def test_previous_or_damaged_projection_plans_ask_for_regeneration() -> None:
    projection = project_widget_data(
        {"v": 1},
        [{"id": "root", "component": "lp.text", "text": {"path": "/data/v"}}],
        HostActions(allowed=[], required=[]),
    )
    assert projection.plan["version"] == 1
    entry = projection.plan["entries"][0]
    damaged: list[Any] = [
        {**projection.plan, "version": 0},
        {**projection.plan, "version": 2},
        {**projection.plan, "version": "1"},
        {key: value for key, value in projection.plan.items() if key != "version"},
        {key: value for key, value in projection.plan.items() if key != "entries"},
        {key: value for key, value in projection.plan.items() if key != "reads"},
        {**projection.plan, "entries": [{"source": "/v"}]},
        {**projection.plan, "entries": [{**entry, "rules": [None]}]},
        {**projection.plan, "entries": ["v0"]},
        {**projection.plan, "reads": [{"source": "/v"}]},
        [],
    ]
    for plan in damaged:
        with pytest.raises(FoundationCompileError) as caught:
            refresh_widget_data({"v": 2}, plan)
        assert caught.value.code == "unsupported_projection"
        assert "generate the surface again" in str(caught.value)
    assert refresh_widget_data({"v": 2}, projection.plan) == {"v0": 2}


@pytest.mark.parametrize(
    "damage",
    [
        lambda schema: schema.update(type="x"),
        lambda schema: schema["properties"]["item_id"].update(pattern="("),
        lambda schema: schema.update(required=5),
        lambda schema: schema.clear() or schema.update(type=["x"]),
        lambda schema: schema["properties"].update(item_id={"$ref": "#/$defs/missing"}),
        lambda schema: schema["properties"].update(
            item_id={"anyOf": [{"$ref": "https://schemas.example.invalid/id.json"}]}
        ),
        lambda schema: schema["properties"].update(item_id={"$dynamicRef": "#id"}),
    ],
)
def test_a_stored_action_schema_that_is_not_json_schema_asks_for_regeneration(damage: Any) -> None:
    """A damaged stored schema is the plan's fault, never an uncaught jsonschema or regex error."""
    data: list[dict[str, Any]] = [
        {"tool": "items", "result": {"rows": [{"id": "a", "title": "A"}]}},
        {"tool": "context", "result": {"value": 7}},
    ]
    plan = json.loads(json.dumps(project_widget_data(data, list_components(), actions()).plan))
    damage(plan["actions"][0]["payload_schema"])
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data(data, plan)
    assert (caught.value.code, caught.value.path) == ("unsupported_projection", "")
    assert "generate the surface again" in str(caught.value)
    plan["actions"][0]["payload_schema"] = "x"
    with pytest.raises(FoundationCompileError, match="generate the surface again"):
        refresh_widget_data(data, plan)


def _overlap_components() -> tuple[list[dict[str, Any]], HostActions]:
    """A form field edits a value that a list row also sends with its Action."""
    components: list[dict[str, Any]] = [
        {"id": "root", "component": "lp.stack", "children": ["field", "list"]},
        {"id": "field", "component": "lp.input-field", "fieldId": "qty", "valuePath": "/data/items/0/qty"},
        {"id": "list", "component": "lp.stack", "children": {"componentId": "row", "path": "/data/items"}},
        {
            "id": "row",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "title"},
            "tapAction": {"event": {"name": "order", "context": {"qty": {"path": "qty"}}}},
        },
    ]
    action = {
        "name": "order",
        "label": "Order",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"qty": {"type": "number"}},
            "required": ["qty"],
            "additionalProperties": False,
        },
        "payload_bindings": {"qty": {"source": "item", "path": "/qty"}},
    }
    return components, HostActions.model_validate({"allowed": [action], "required": ["order"]})


OVERLAP_DATA = {
    "items": [{"id": "a", "title": "A", "qty": 1, "unused": "PRIVATE"}, {"id": "b", "title": "B", "qty": 2}]
}


@pytest.mark.parametrize("skipped", ["/items/0/qty", "/items"])
def test_projection_self_check_refuses_a_read_left_with_its_own_copy(
    monkeypatch: pytest.MonkeyPatch, skipped: str
) -> None:
    from littlepress_generation.lpml import projection as module

    components, actions = _overlap_components()
    if skipped == "/items":
        components.append(
            {"id": "chart", "component": "lp.chart-elements", "values": {"path": "/data/items"}}
        )
    origins = {
        "chart": AuthoringNode(
            tag="ui-chart",
            attributes={"source": "{$/items}", "label-path": "title", "series-paths": "qty"},
            children=[],
        )
    }
    healthy = project_widget_data(OVERLAP_DATA, components, actions, component_origins=origins)
    assert len(healthy.data) == 1 and "PRIVATE" not in json.dumps(healthy.data)
    share = module._share_reads

    def skip_one(entries: list[dict[str, Any]], *rest: Any) -> None:
        # Leave the last reader of this source out of sharing, as a forgotten case would.
        hidden = [entry for entry in entries if entry["source"] == skipped][-1]
        share([entry for entry in entries if entry is not hidden], *rest)

    monkeypatch.setattr(module, "_share_reads", skip_one)
    with pytest.raises(FoundationCompileError) as caught:
        project_widget_data(OVERLAP_DATA, components, actions, component_origins=origins)
    assert caught.value.code == "unsupported_projection"
    assert caught.value.path.startswith("/items")


def test_projection_self_check_runs_on_every_refresh() -> None:
    components, actions = _overlap_components()
    projection = project_widget_data(OVERLAP_DATA, components, actions)
    assert refresh_widget_data(OVERLAP_DATA, projection.plan) == projection.data
    leaf = next(entry for entry in projection.plan["entries"] if entry["source"] == "/items/0/qty")
    rows = next(entry for entry in projection.plan["entries"] if entry.get("copy_fields"))

    unshared = json.loads(json.dumps(projection.plan))
    del next(entry for entry in unshared["entries"] if entry == leaf)["shared_runtime"]
    moved = json.loads(json.dumps(projection.plan))
    owner = next(entry for entry in moved["entries"] if entry["runtime"] == rows["runtime"])
    for rule in owner["copy_fields"]:
        if rule["path"] == "/title":
            rule["runtime_path"] = "/name"
    for plan in [unshared, moved]:
        with pytest.raises(FoundationCompileError) as caught:
            refresh_widget_data(OVERLAP_DATA, plan)
        assert caught.value.code == "unsupported_projection"


@pytest.mark.parametrize("child", ["children", "child"])
def test_repeated_template_children_read_their_own_row(child: str) -> None:
    components: list[dict[str, Any]] = [
        {"id": "list", "component": "LPStack_Default", "children": {"componentId": "row", "path": "/data/series"}},
        {"id": "row", "component": "LPStack_Default", "children": ["label", "box"]},
        {"id": "label", "component": "LPText_Default", "role": "heading", "text": {"path": "label"}},
        {"id": "box", "component": "LPCard_Default", child: ["value"] if child == "children" else "value"},
        {"id": "value", "component": "LPText_Default", "text": {"path": "chat"}},
    ]
    data = {"series": [{"label": "W33", "chat": 610, "unused": "PRIVATE"}, {"label": "W34", "chat": 690}]}
    projection = project_widget_data(data, components, HostActions(allowed=[], required=[]))
    rows = [{"label": "W33", "chat": 610}, {"label": "W34", "chat": 690}]
    assert list(projection.data.values()) == [rows]
    changed = {"series": [{"label": "W35", "chat": "n/a", "unused": "PRIVATE"}]}
    assert list(refresh_widget_data(changed, projection.plan).values()) == [
        [{"label": "W35", "chat": "n/a"}]
    ]


def test_a_relative_binding_outside_a_repeated_template_is_refused() -> None:
    with pytest.raises(FoundationCompileError) as caught:
        project_widget_data(
            {"label": "A"},
            [{"id": "root", "component": "lp.text", "text": {"path": "label"}}],
            HostActions(allowed=[], required=[]),
        )
    assert caught.value.code == "unsupported_projection"


def test_read_source_selects_tools_by_name_and_keeps_report_positions() -> None:
    tools = [{"tool": "sales", "result": {"total": 4}}, {"tool": "ads", "error": "timeout"}]
    assert read_source(tools, "/sales/result/total") == 4
    assert read_source(tools, "/ads/result") is MISSING
    for pointer in ["/0/result/total", "/missing/result", "/ /result"]:
        with pytest.raises(FoundationCompileError) as caught:
            read_source(tools, pointer)
        assert caught.value.code == "invalid_tool_source"
    assert read_source(tools, "/0/result/total", strict_tools=False) == 4
    assert read_source([{"value": 4}, {"tool": "sales"}], "/0/value") == 4
    with pytest.raises(ValueError):
        read_source({"a": 1}, "/a~2")


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("whole", [None, "/items", ""])
def test_nested_row_read_union_has_one_edit_location_and_retains_only_selected_fields(
    reverse: bool, whole: str | None
) -> None:
    from littlepress_generation.lpml.pointers import resolve_json_pointer

    data = {
        "items": [
            {
                "id": "a",
                "title": "A",
                "children": [{"id": "c", "title": "C", "qty": 1, "unused": "PRIVATE_C"}],
            },
            {
                "id": "b",
                "title": "B",
                "children": [{"id": "d", "title": "D", "unit": "day", "unused": "PRIVATE_D"}],
            },
        ],
        "unused": "PRIVATE_ROOT",
    }
    definitions: list[dict[str, Any]] = []

    def action(name: str, bindings: dict[str, Any]) -> dict[str, Any]:
        result = {
            "name": name,
            "label": name,
            "risk": "low",
            "loading_behavior": "component",
            "invokes_model": False,
            "payload_schema": {
                "type": "object",
                "properties": {key: {} for key in bindings},
                "additionalProperties": False,
            },
            "payload_bindings": bindings,
        }
        definitions.append(result)
        return {
            "event": {
                "name": name,
                "context": {
                    key: {
                        "path": "/data" + value["path"]
                        if value["source"] == "data"
                        else value["path"].lstrip("/")
                    }
                    for key, value in bindings.items()
                },
            }
        }

    components: list[dict[str, Any]] = [
        {"id": "root", "component": "lp.stack", "children": ["field", "outer", "innerC", "innerD"]},
        {
            "id": "field",
            "component": "lp.input-field",
            "fieldId": "qty",
            "valuePath": "/data/items/0/children/0/qty",
        },
        {
            "id": "outer",
            "component": "lp.stack",
            "children": {"componentId": "parent", "path": "/data/items"},
        },
        {
            "id": "parent",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "title"},
        },
        {
            "id": "innerC",
            "component": "lp.stack",
            "children": {"componentId": "rowC", "path": "/data/items/0/children"},
        },
        {
            "id": "rowC",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "title"},
            "tapAction": action("qty.read", {"qty": {"source": "item", "path": "/qty"}}),
        },
        {
            "id": "innerD",
            "component": "lp.stack",
            "children": {"componentId": "rowD", "path": "/data/items/1/children"},
        },
        {
            "id": "rowD",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "title"},
            "tapAction": action("unit.read", {"unit": {"source": "item", "path": "/unit"}}),
        },
    ]
    if whole is not None:
        components.append(
            {
                "id": "whole",
                "component": "lp.button",
                "tapAction": action("all.read", {"all": {"source": "data", "path": whole}}),
            }
        )
    if reverse:
        components.reverse()
    projection = project_widget_data(
        data,
        components,
        HostActions.model_validate(
            {"allowed": definitions, "required": [definition["name"] for definition in definitions]}
        ),
    )
    by_id = {component["id"]: component for component in projection.components}
    field = by_id["field"]["valuePath"][6:]
    tokens = [token.replace("~1", "/").replace("~0", "~") for token in field.split("/")]
    current: Any = projection.data
    for token in tokens[:-1]:
        current = current[int(token)] if isinstance(current, list) else current[token]
    if isinstance(current, list):
        current[int(tokens[-1])] = 5
    else:
        current[tokens[-1]] = 5
    rows_c = resolve_json_pointer({"data": projection.data}, by_id["innerC"]["children"]["path"])
    pointer = "/" + by_id["rowC"]["tapAction"]["event"]["context"]["qty"]["path"]
    assert resolve_json_pointer(rows_c[0], pointer) == 5
    assert len(projection.data) == 1
    if whole is None:
        assert "PRIVATE" not in json.dumps(projection.data)
    elif whole == "/items":
        assert "PRIVATE_ROOT" not in json.dumps(projection.data)
    refreshed = refresh_widget_data(data, json.loads(json.dumps(projection.plan)))
    assert resolve_json_pointer({"data": refreshed}, by_id["field"]["valuePath"]) == 1


@pytest.mark.parametrize("reverse", [False, True])
def test_comparison_sanitization_and_registered_cell_json_reads_form_an_explicit_union(
    reverse: bool,
) -> None:
    cells = [{"value": 12, "action_only": "AUTHORIZED_CELL"}]
    data = {"rows": [{"id": "a", "label": "A", "cells": cells, "unused": "PRIVATE_ROW"}]}
    definition = {
        "name": "cells.read",
        "label": "Read",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"cells": {"type": "array"}},
            "additionalProperties": False,
        },
        "payload_bindings": {"cells": {"source": "item", "path": "/cells"}},
    }
    components: list[dict[str, Any]] = [
        {"id": "table", "component": "ComparisonTable_Default", "items": {"path": "/data/rows"}},
        {
            "id": "list",
            "component": "lp.stack",
            "children": {"componentId": "row", "path": "/data/rows"},
        },
        {
            "id": "row",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "label"},
            "tapAction": {"event": {"name": "cells.read", "context": {"cells": {"path": "cells"}}}},
        },
    ]
    if reverse:
        components.reverse()
    projection = project_widget_data(
        data,
        components,
        HostActions.model_validate({"allowed": [definition], "required": ["cells.read"]}),
    )
    assert next(iter(projection.data.values()))[0]["cells"] == cells
    assert "PRIVATE_ROW" not in json.dumps(projection.data)
    alone = project_widget_data(
        data, [components[-1] if reverse else components[0]], HostActions(allowed=[], required=[])
    )
    assert next(iter(alone.data.values()))[0]["cells"] == [{"value": 12}]


@pytest.mark.parametrize("reverse", [False, True])
def test_shared_row_reads_preserve_all_declaration_rules(reverse: bool) -> None:
    components: list[dict[str, Any]] = [
        {
            "id": "titles",
            "component": "lp.stack",
            "children": {"componentId": "title", "path": "/data/rows"},
        },
        {
            "id": "title",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "title": {"path": "value"},
        },
        {
            "id": "icons",
            "component": "lp.stack",
            "children": {"componentId": "icon", "path": "/data/rows"},
        },
        {
            "id": "icon",
            "component": "lp.list-row",
            "itemId": {"path": "id"},
            "leadingIcon": {"path": "value"},
        },
    ]
    if reverse:
        components.reverse()
    projection = project_widget_data(
        {"rows": [{"id": "a", "value": "A", "unused": "PRIVATE"}]},
        components,
        HostActions(allowed=[], required=[]),
    )
    assert len(projection.data) == 1
    assert "PRIVATE" not in json.dumps(projection.data)
    for value in [None, 4, ""]:
        with pytest.raises(FoundationCompileError):
            refresh_widget_data({"rows": [{"id": "a", "value": value}]}, projection.plan)


@pytest.mark.parametrize("reverse", [False, True])
def test_same_action_in_separate_lists_uses_each_shallow_item_alias(reverse: bool) -> None:
    from littlepress_generation.lpml.pointers import resolve_json_pointer

    deep = "/nested" + "/child" * 60 + "/amount"
    value: Any = {"amount": 3, "unused": "PRIVATE"}
    for _ in range(60):
        value = {"child": value}
    definition = {
        "name": "read",
        "label": "Read",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"amount": {"type": "number"}},
            "additionalProperties": False,
        },
        "payload_bindings": {"amount": {"source": "item", "path": deep}},
    }
    components: list[dict[str, Any]] = []
    for name, title in [("first", "__lp0"), ("second", "title")]:
        components.extend(
            [
                {
                    "id": name,
                    "component": "lp.stack",
                    "children": {"componentId": name + "Row", "path": "/data/" + name},
                },
                {
                    "id": name + "Row",
                    "component": "lp.list-row",
                    "itemId": {"path": "id"},
                    "title": {"path": title},
                    "tapAction": {
                        "event": {"name": "read", "context": {"amount": {"path": deep[1:]}}}
                    },
                },
            ]
        )
    if reverse:
        components.reverse()
    data = {
        "first": [{"id": "a", "__lp0": "A", "nested": value}],
        "second": [{"id": "b", "title": "B", "nested": value}],
    }
    projection = project_widget_data(
        data,
        components,
        HostActions.model_validate({"allowed": [definition], "required": ["read"]}),
    )
    by_id = {component["id"]: component for component in projection.components}
    paths = []
    for name in ["first", "second"]:
        row = resolve_json_pointer({"data": projection.data}, by_id[name]["children"]["path"])[0]
        path = by_id[name + "Row"]["tapAction"]["event"]["context"]["amount"]["path"]
        assert resolve_json_pointer(row, "/" + path) == 3
        paths.append(path)
    assert paths[0] != paths[1]
    assert "PRIVATE" not in json.dumps(projection.data)
    assert refresh_widget_data(data, json.loads(json.dumps(projection.plan))) == projection.data


@pytest.mark.parametrize("reverse", [False, True])
def test_input_value_and_value_path_share_the_declared_scalar_rule(reverse: bool) -> None:
    components: list[dict[str, Any]] = [
        {
            "id": "field",
            "component": "lp.input-field",
            "fieldId": "name",
            "value": {"path": "/data/name"},
            "valuePath": "/data/name",
        }
    ]
    if reverse:
        components[0] = dict(reversed(list(components[0].items())))
    projection = project_widget_data(
        {"name": "Ada"}, components, HostActions(allowed=[], required=[])
    )
    for name in [0, 4, "Grace"]:
        assert refresh_widget_data({"name": name}, projection.plan) == {"v0": name}
    with pytest.raises(FoundationCompileError):
        refresh_widget_data({"name": True}, projection.plan)
