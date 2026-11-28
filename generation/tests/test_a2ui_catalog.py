from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest
from littlepress_foundation.catalog import base_catalog_manifest, calculation_functions_spec
from littlepress_foundation.contracts.a2ui import (
    a2ui_schema_integrity_errors,
    load_a2ui_schemas,
)

from littlepress_atlas import (
    catalog_schema,
    COMMON_TYPES_URI,
    LITTLEPRESS_CATALOG_ID,
    atlas_export,
    build_catalog_schema,
    catalog_uax31_violations,
    semantic_component_names,
)
from littlepress_generation.surface.validation import layout_container_names
from littlepress_generation.a2ui import schema as a2ui_schema
from littlepress_generation.a2ui.schema import (
    catalog_data_shape_validator,
    catalog_structure_errors,
    validate_catalog_messages,
    validate_envelope_messages,
)
from littlepress_generation.a2ui.messages import structural_errors


def _metadata(definition: dict[str, Any]) -> dict[str, Any]:
    return cast(dict[str, Any], definition["metadata"]["extensions"]["littlepress"])


def test_catalog_layers_foundation_contracts_and_private_atlas_components() -> None:
    catalog = build_catalog_schema()
    atlas_entries = atlas_export()["components"]
    expected_private = {
        str(entry["a2uiComponent"])
        for entry in atlas_entries
        if entry.get("roleKey") != "foundation"
    }
    expected_foundation = {component.wire_name for component in base_catalog_manifest().components}

    assert set(semantic_component_names()) == expected_private
    assert len(semantic_component_names()) == 29
    assert atlas_export()["stats"]["componentCount"] == 69
    assert set(catalog["components"]) == expected_private | expected_foundation
    assert set(layout_container_names()) <= expected_foundation
    assert catalog["catalogId"] == LITTLEPRESS_CATALOG_ID


def test_foundation_component_wire_schemas_come_from_one_contract_source() -> None:
    catalog = build_catalog_schema()

    for component in base_catalog_manifest().components:
        definition = catalog["components"][component.wire_name]
        properties = dict(definition["properties"])
        properties.pop("component")
        source_properties = component.props_schema["properties"]
        for property_name, property_schema in source_properties.items():
            if property_name in {"name", "leadingIcon", "trailingIcon"} and (
                component.name == "lp.icon" or property_name != "name"
            ):
                assert properties[property_name]["oneOf"][0]["enum"]
                continue
            expected = json.loads(
                json.dumps(property_schema).replace(
                    '"#/$defs/functionCall"',
                    f'"{COMMON_TYPES_URI}#/$defs/FunctionCall"',
                )
            )
            assert properties[property_name] == expected
        assert set(properties) == set(source_properties) | {"fallback"}
        assert definition["required"] == [
            "component",
            *component.props_schema.get("required", []),
        ]
        assert _metadata(definition)["contractOwner"] == "ui-foundation"


def test_calculation_functions_are_composed_from_the_foundation_spec() -> None:
    catalog = build_catalog_schema()
    spec = calculation_functions_spec()
    for function in spec["functions"]:
        rendered = catalog["functions"][function["name"]]
        assert rendered["properties"]["call"] == {"const": function["name"]}
        assert rendered["properties"]["args"]["required"] == list(function["arguments"])
        assert rendered["properties"]["args"]["additionalProperties"] is False
    assert set(function["name"] for function in spec["functions"]) <= set(catalog["functions"])


def test_fixed_semantic_components_use_multiple_explicit_footprints() -> None:
    fixed = [
        entry
        for entry in atlas_export()["components"]
        # Flow-only semantic components export printSize as null, not as a missing key.
        if entry.get("layer") == "semantic"
        and (entry.get("printSize") or {}).get("mode") == "fixed"
    ]

    assert len(fixed) == 12
    for entry in fixed:
        print_size = entry["printSize"]
        assert "modules" not in print_size, entry["a2uiComponent"]
        assert len(print_size.get("footprints", [])) >= 2, entry["a2uiComponent"]
        ids = {footprint["id"] for footprint in print_size["footprints"]}
        assert len(ids) == len(print_size["footprints"]), entry["a2uiComponent"]


def test_layout_containers_are_tagged_and_excluded_from_the_semantic_budget() -> None:
    catalog = build_catalog_schema()

    for name in layout_container_names():
        definition = catalog["components"][name]
        assert _metadata(definition)["role"] == "layout_container"
        assert _metadata(definition)["source"] == "littlepress_foundation.catalog"
        assert name not in semantic_component_names()


def test_body_prose_is_pinned_to_the_atlas_binding_shape() -> None:
    catalog = build_catalog_schema()
    definition = catalog["components"]["BodySection_BodyProse"]
    properties = definition["properties"]

    assert "paragraphs" in properties
    assert "crosshead" in properties
    # The competing `title` + `body` reading is gone, so the catalog pass rejects
    # it instead of letting three renderers guess.
    assert "body" not in properties
    assert "title" not in properties
    assert definition["required"] == ["component", "paragraphs"]


def test_lptext_uses_the_foundation_text_roles() -> None:
    definition = build_catalog_schema()["components"]["LPText_Default"]
    properties = definition["properties"]

    assert properties["role"]["enum"] == ["display", "title", "heading", "body", "caption"]
    assert definition["required"] == ["component", "role", "text"]


def test_progress_atom_has_one_typed_runtime_shape() -> None:
    definition = build_catalog_schema()["components"]["LPProgress_Default"]
    properties = definition["properties"]

    assert {"value", "total", "label", "variant"} <= set(properties)
    assert properties["variant"]["enum"] == ["bar", "compact"]
    assert definition["required"] == ["component", "value", "total", "variant"]
    assert "index" not in properties
    assert "items" not in properties
    assert "primaryAction" not in properties


def test_catalog_entity_names_satisfy_uax31_so_family_dot_variant_never_ships() -> None:
    catalog = build_catalog_schema()

    assert catalog_uax31_violations(catalog) == []
    for name in catalog["components"]:
        assert "." not in name
        assert name.isidentifier()


def test_catalog_passes_the_official_catalog_structure_schema() -> None:
    catalog = build_catalog_schema()

    assert catalog_structure_errors(catalog) == []
    # Current v1 locks $defs down to two keys; custom helper fragments are illegal,
    # which is exactly why the catalog has to be machine generated.
    assert catalog["protocolVersion"] == "1.0"
    assert set(catalog["$defs"]) == {"anyComponent", "anyFunction"}


def test_catalog_carries_atlas_telemetry_semantics_outside_the_envelope() -> None:
    catalog = build_catalog_schema()

    text_atom = _metadata(catalog["components"]["LPText_Default"])["telemetry"]
    assert text_atom["channel"] == "littlepress_sdk"
    assert {"event": "visible_50", "kind": "passive"} in text_atom["events"]
    assert {"event": "dwell", "kind": "passive"} in text_atom["events"]

    chapter_rows = _metadata(catalog["components"]["LPListRow_ChapterTimeline"])["telemetry"]
    assert {"event": "tap", "kind": "interactive", "context": "chapter"} in chapter_rows["events"]

    # Passive exposure telemetry never becomes an instance property: it must not
    # leak into the A2UI message envelope.
    for definition in catalog["components"].values():
        properties = definition["properties"]
        assert "telemetry" not in properties
        assert "events" not in properties


def test_catalog_declares_data_shapes_for_whole_block_dynamic_value_bindings() -> None:
    catalog = build_catalog_schema()

    hero = _metadata(catalog["components"]["PageHero_ArticleHeader"])["dataShapes"]
    chapters = _metadata(catalog["components"]["LPListRow_ChapterTimeline"])["dataShapes"]

    assert hero["media"]["required"] == ["alt"]
    assert chapters["items"]["items"]["required"] == ["title"]


def test_catalog_data_shapes_resolve_refs_from_the_pinned_local_suite() -> None:
    validator = catalog_data_shape_validator({"$ref": f"{COMMON_TYPES_URI}#/$defs/DataBinding"})

    validator.validate({"path": "/data/icon"})


def test_catalog_pins_formal_report_components_to_the_renderer_wire_shape() -> None:
    catalog = build_catalog_schema()

    insight = catalog["components"]["InsightCard_Default"]
    insight_properties = insight["properties"]
    assert insight_properties["variant"]["enum"] == [
        "finding",
        "tension",
        "takeaway",
        "opportunity",
        "warning",
    ]
    assert insight["required"] == ["component", "heading"]

    radar = catalog["components"]["InsightChart_RadarInsightChart"]
    radar_properties = radar["properties"]
    assert "series" not in radar_properties
    # The record + field-name shape joined it on 2026-09-20. Since 2026-09-24 every chart
    # that names its series requires seriesFields, because JSON key order cannot be trusted
    # to pick them, and the older axes + values (+ compare) form is gone from the contract.
    assert not {"axes", "values", "compare"} & set(radar_properties)
    assert {"items", "labelField", "seriesFields", "seriesLabels"} <= set(radar_properties)
    assert radar["required"] == ["component", "seriesFields"]
    shapes = _metadata(radar)["dataShapes"]
    assert not {"axes", "values", "compare"} & set(shapes)
    assert shapes["items"] == {
        "type": "array",
        "minItems": 5,
        "maxItems": 6,
        "items": {"type": "object"},
    }
    assert shapes["seriesFields"]["maxItems"] == 2

    # The quadrant map gained the same shape, with the scatter's wider point limit.
    quadrant = catalog["components"]["InsightChart_QuadrantMap"]
    assert quadrant["required"] == ["component", "seriesFields"]
    # `value` only served the plain x/y point form, removed on 2026-09-24. `series` stays: it is
    # the older name for `items` that every chart's record reader still accepts.
    assert "value" not in quadrant["properties"]
    assert "series" in quadrant["properties"]
    assert quadrant["properties"]["variant"]["enum"] == ["scatter", "quadrant"]
    quadrant_shapes = _metadata(quadrant)["dataShapes"]
    assert quadrant_shapes["items"]["maxItems"] == 24
    assert quadrant_shapes["seriesFields"] == {
        "type": "array",
        "minItems": 2,
        "maxItems": 3,
        "items": {"type": "string", "minLength": 1},
    }


def test_every_chart_that_names_its_series_requires_series_fields() -> None:
    # A missing seriesFields used to make each renderer work the series out from the
    # row keys, and JSON key order differs between platforms and storage (2026-09-24).
    catalog = build_catalog_schema()
    named = sorted(
        name
        for name, definition in catalog["components"].items()
        if "seriesFields" in definition["properties"]
    )
    assert named == [
        "InsightChart_AreaChart",
        "InsightChart_BarChart",
        "InsightChart_LineChart",
        "InsightChart_PieChart",
        "InsightChart_QuadrantMap",
        "InsightChart_RadarInsightChart",
        "InsightChart_RadialBarChart",
        "InsightChart_ScatterChart",
    ]
    for name in named:
        assert "seriesFields" in catalog["components"][name]["required"], name


def test_checked_in_catalog_matches_a_fresh_generation() -> None:
    on_disk_path = (
        Path(__file__).resolve().parents[2]
        / "ui-foundation/surface/contracts/catalog/generated/littlepress-atlas-catalog.json"
    )
    on_disk = json.loads(on_disk_path.read_text())

    assert on_disk == build_catalog_schema()


def test_inference_uses_the_foundation_a2ui_schema_suite() -> None:
    schemas = load_a2ui_schemas()
    for filename in ("agent_to_renderer.json", "agent_to_renderer_list.json", "common_types.json"):
        payload = schemas[filename]
        assert payload["$id"].startswith("https://a2ui.org/specification/v1_0/")
    assert a2ui_schema_integrity_errors() == []


def test_envelope_pass_rejects_a_message_from_another_protocol_version() -> None:
    messages = [{"version": "v0.9", "createSurface": {"surfaceId": "s", "catalogId": "c"}}]

    assert validate_envelope_messages(messages)


def test_catalog_pass_rejects_components_and_properties_outside_the_catalog() -> None:
    def surface(components: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [
            {
                "version": "v1.0",
                "createSurface": {
                    "surfaceId": "surface_demo",
                    "catalogId": LITTLEPRESS_CATALOG_ID,
                    "metadata": {"extensions": {"littlepress": {"surfaceType": "media_article"}}},
                    "components": components,
                    "dataModel": {"data": {}, "runtimeState": {}},
                },
            }
        ]

    good = surface(
        [
            {
                "id": "root",
                "component": "LPStack_Default",
                "axis": "vertical",
                "gap": "md",
                "align": "stretch",
                "justify": "start",
                "wrap": False,
                "children": [],
            }
        ]
    )
    unknown = surface([{"id": "root", "component": "NotInCatalog", "children": []}])
    stray = surface(
        [{"id": "root", "component": "LPStack_Default", "children": [], "bogusProp": 1}]
    )

    assert validate_envelope_messages(unknown) == []
    assert validate_catalog_messages(good) == []
    assert validate_catalog_messages(unknown)
    assert validate_catalog_messages(stray)


def test_current_v1_accepts_create_then_streamed_components() -> None:
    messages = [
        {
            "version": "v1.0",
            "createSurface": {
                "surfaceId": "surface_streaming",
                "catalogId": LITTLEPRESS_CATALOG_ID,
                "metadata": {"extensions": {"littlepress": {"surfaceType": "media_article"}}},
                "dataModel": {"data": {"title": "Streaming"}, "runtimeState": {}},
            },
        },
        {
            "version": "v1.0",
            "updateComponents": {
                "surfaceId": "surface_streaming",
                "components": [
                    {
                        "id": "root",
                        "component": "LPStack_Default",
                        "axis": "vertical",
                        "gap": "md",
                        "align": "stretch",
                        "justify": "start",
                        "wrap": False,
                        "children": ["title"],
                    },
                    {
                        "id": "title",
                        "component": "LPText_Default",
                        "role": "title",
                        "text": {"path": "/data/title"},
                    },
                ],
            },
        },
    ]

    assert validate_envelope_messages(messages) == []
    assert validate_catalog_messages(messages) == []
    assert structural_errors(messages) == []


def test_current_v1_requires_update_value_and_uses_null_for_deletion() -> None:
    valid = [
        {
            "version": "v1.0",
            "updateDataModel": {"surfaceId": "surface_demo", "path": "/data/ad", "value": None},
        }
    ]
    missing_value = [
        {"version": "v1.0", "updateDataModel": {"surfaceId": "surface_demo", "path": "/data/ad"}}
    ]

    assert validate_envelope_messages(valid) == []
    assert validate_envelope_messages(missing_value)


def test_structural_gate_keeps_running_for_an_empty_surface() -> None:
    messages = [
        {"version": "v1.0", "createSurface": {"surfaceId": "surface_empty"}},
        {"version": "v1.0", "createSurface": {"surfaceId": "surface_empty"}},
        {
            "version": "v1.0",
            "callRendererFunction": {
                "functionCallId": "call-1",
                "callFunction": {
                    "call": "formatDuration",
                    "catalogId": LITTLEPRESS_CATALOG_ID,
                    "args": {"seconds": 61},
                },
            },
        },
    ]

    errors = structural_errors(messages)
    assert any("not globally unique" in error.message for error in errors)
    assert any("not callable by the agent" in error.message for error in errors)


# --- The quick verdicts: one catalog entry per component, one pass per message ------------
#
# Each pass first asks a cheaper question with the same answer and runs the full check only
# for what it refuses, so these pin three things: a clean body never takes the full check,
# the quick verdict is the full check's verdict, and a broken body reports exactly what the
# full check reports.


@pytest.fixture(scope="module")
def compiled_bodies() -> list[list[dict[str, Any]]]:
    """Message lists the compilers produce: every offline Widget scenario and the report sample."""
    from littlepress_generation.config import InferenceSettings
    from littlepress_generation.report.models import ReportOutput
    from littlepress_generation.report.offline import offline_sample_request
    from littlepress_generation.report.workflow import create_report
    from widget_scenarios import list_widget_scenarios
    from littlepress_generation.widget.workflow import create_widget_surface

    settings = InferenceSettings(_env_file=None)  # type: ignore[call-arg]
    bodies: list[list[dict[str, Any]]] = [
        create_widget_surface(scenario.request, settings).a2ui["messages"]
        for scenario in list_widget_scenarios()
    ]
    report = create_report(offline_sample_request("marketing-profit-conflict"), settings)
    assert isinstance(report, ReportOutput)
    bodies.append(report.document.body.messages)
    return bodies


def _never() -> Any:
    raise AssertionError("the full check ran for messages the quick check passed")


def _refs(node: Any, base: str, path: tuple[Any, ...] = ()) -> Any:
    """Every ``$ref`` under ``node`` as (where it is, the absolute URI it names)."""
    from urllib.parse import urljoin

    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref" and isinstance(value, str):
                yield path, urljoin(base, value)
            else:
                yield from _refs(value, base, (*path, key))
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from _refs(value, base, (*path, index))


def _uses(node: Any, keywords: set[str]) -> bool:
    if isinstance(node, dict):
        return bool(keywords & set(node)) or any(_uses(value, keywords) for value in node.values())
    if isinstance(node, list):
        return any(_uses(value, keywords) for value in node)
    return False


def test_the_quick_checks_apply_to_the_pinned_schemas_and_catalog() -> None:
    """The shape the quick checks' reasoning relies on. A Foundation pin or an Atlas catalog
    of another shape fails here, and CI runs this whenever either changes."""
    from littlepress_atlas import A2UI_CATALOG_ALIAS_URI, catalog_schema
    from littlepress_foundation.contracts.a2ui import load_a2ui_schemas

    schemas = load_a2ui_schemas()
    envelope = schemas["agent_to_renderer.json"]
    uri = a2ui_schema.AGENT_TO_RENDERER_URI
    annotations = {"title", "description", "$comment", "discriminator"}
    # The list schema is only ``items`` over the message schema.
    listed = schemas["agent_to_renderer_list.json"]
    assert not set(listed) - {"$schema", "$id", "type", "items"} - annotations
    assert listed["type"] == "array" and listed["items"] == {"$ref": uri}
    # ``Component`` is anyComponent plus unevaluatedProperties, and the permissive
    # anyComponent evaluates every property.
    component = envelope["$defs"]["Component"]
    assert not set(component) - {"allOf", "unevaluatedProperties"} - annotations
    assert component["unevaluatedProperties"] is False
    assert {"$ref": "catalog.json#/$defs/anyComponent"} in component["allOf"]
    assert a2ui_schema.PERMISSIVE_CATALOG["$defs"]["anyComponent"]["additionalProperties"] is True
    # ``Component`` is applied only to the items of the two component lists, and refers to
    # anyComponent once, with no dynamic references or scopes to move its references.
    documents = [(name, schema, str(schema.get("$id") or "")) for name, schema in schemas.items()]
    documents.append(("catalog.json", catalog_schema(), A2UI_CATALOG_ALIAS_URI))
    watched = [
        f"{uri}#/$defs/{name}"
        for name in (
            "Component",
            "ComponentsList",
            "CreateSurfaceMessage",
            "UpdateComponentsMessage",
        )
    ]
    found: dict[str, set[tuple[Any, ...]]] = {}
    for name, schema, base in documents:
        assert not _uses(schema, {"$dynamicRef", "$recursiveRef"}), name
        for path, target in _refs(schema, base):
            known = next(
                (item for item in watched if target == item or target.startswith(item + "/")), None
            )
            if known is not None:
                found.setdefault(target, set()).add((name, *path))
    envelope_name = "agent_to_renderer.json"
    assert found == {
        f"{uri}#/$defs/Component": {(envelope_name, "$defs", "ComponentsList", "items")},
        f"{uri}#/$defs/ComponentsList": {
            (
                envelope_name,
                "$defs",
                "CreateSurfaceMessage",
                "properties",
                "createSurface",
                "properties",
                "components",
            ),
            (
                envelope_name,
                "$defs",
                "UpdateComponentsMessage",
                "properties",
                "updateComponents",
                "properties",
                "components",
            ),
        },
        f"{uri}#/$defs/CreateSurfaceMessage": {(envelope_name, "oneOf", 0)},
        f"{uri}#/$defs/UpdateComponentsMessage": {(envelope_name, "oneOf", 1)},
    }
    assert not _uses(
        component,
        {"$id", "$anchor", "$dynamicAnchor", "$recursiveAnchor", "$dynamicRef", "$recursiveRef"},
    )
    assert [target for _path, target in _refs(component, uri)].count(
        f"{A2UI_CATALOG_ALIAS_URI}#/$defs/anyComponent"
    ) == 1
    # The catalog's anyComponent is a oneOf of plain references, each entry fixing
    # ``component`` to its own name, every name once.
    catalog = catalog_schema()
    any_component = catalog["$defs"]["anyComponent"]
    assert not set(any_component) - {"oneOf"} - annotations
    names = [branch["$ref"].removeprefix("#/components/") for branch in any_component["oneOf"]]
    assert all(set(branch) == {"$ref"} for branch in any_component["oneOf"])
    assert len(set(names)) == len(names) and set(names) == set(catalog["components"])
    for name in names:
        assert name.isidentifier()
        assert catalog["components"][name]["properties"]["component"] == {"const": name}
    any_function = catalog["$defs"]["anyFunction"]
    assert not set(any_function) - {"oneOf"} - annotations
    function_names = [
        branch["$ref"].removeprefix("#/functions/") for branch in any_function["oneOf"]
    ]
    assert all(set(branch) == {"$ref"} for branch in any_function["oneOf"])
    assert len(set(function_names)) == len(function_names)
    assert set(function_names) == set(catalog["functions"])
    for name in function_names:
        assert catalog["functions"][name]["properties"]["call"] == {"const": name}


def test_named_function_quick_check_validates_each_nested_call() -> None:
    valid: dict[str, Any] = {
        "call": "formatMoney",
        "args": {
            "minor": {
                "call": "add",
                "args": {"left": 1, "right": 2},
            },
            "currency": "CNY",
        },
    }
    assert a2ui_schema._named_functions_are_valid(valid)
    assert not a2ui_schema._named_functions_are_valid(
        {**valid, "args": {**valid["args"], "minor": {"call": "future", "args": {}}}}
    )
    assert not a2ui_schema._named_functions_are_valid(
        {
            **valid,
            "args": {
                **valid["args"],
                "minor": {"call": "add", "args": {"left": 1}},
            },
        }
    )


def test_a_clean_body_is_checked_on_one_catalog_entry_per_component(
    compiled_bodies: list[list[dict[str, Any]]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Never against all 75 entries of ``anyComponent``, and never twice (list and message)."""
    for name in ("catalog_list_validator", "catalog_message_validator"):
        monkeypatch.setattr(a2ui_schema, name, _never)
    for messages in compiled_bodies:
        assert validate_catalog_messages(messages) == []


def test_a_clean_message_list_takes_one_quick_envelope_pass(
    compiled_bodies: list[list[dict[str, Any]]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each message once, without the ``unevaluatedProperties`` walk that cannot fail."""
    for name in ("envelope_list_validator", "envelope_message_validator"):
        monkeypatch.setattr(a2ui_schema, name, _never)
    for messages in compiled_bodies:
        assert validate_envelope_messages(messages) == []


def _variants(component: dict[str, Any]) -> list[Any]:
    """The component, and the ways a model or a compiler bug could break it."""
    keys = [key for key in component if key not in {"id", "component"}]
    other = (
        "LPStack_Default" if component.get("component") != "LPStack_Default" else "LPText_Default"
    )
    variants: list[Any] = [
        component,
        {**component, "bogusProp": 1},
        {**component, "component": other},
        {**component, "component": "Surface"},
        {key: value for key, value in component.items() if key != "id"},
    ]
    variants += [
        {key: value for key, value in component.items() if key != dropped} for dropped in keys
    ]
    if keys:
        variants.append({**component, keys[0]: {"unexpected": True}})
    return variants


def test_one_catalog_entry_gives_the_full_check_s_verdict(
    compiled_bodies: list[list[dict[str, Any]]],
) -> None:
    """For every kind of component the compilers emit, whole or broken."""
    from jsonschema import Draft202012Validator

    full = Draft202012Validator(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$ref": f"{a2ui_schema.AGENT_TO_RENDERER_URI}#/$defs/Component",
        },
        registry=a2ui_schema._littlepress_registry(),
    )
    first_of_each: dict[str, dict[str, Any]] = {}
    for messages in compiled_bodies:
        for component in messages[0]["createSurface"]["components"]:
            first_of_each.setdefault(component["component"], component)
    assert len(first_of_each) >= 15
    checked = 0
    for component in first_of_each.values():
        for variant in _variants(component):
            name = variant.get("component")
            if name not in catalog_schema()["components"]:
                continue
            narrowed = a2ui_schema._entry_validator(name)
            assert narrowed.is_valid(variant) == full.is_valid(variant), variant
            checked += 1
    assert checked > 100


def test_a_broken_body_reports_exactly_what_the_full_passes_report(
    compiled_bodies: list[list[dict[str, Any]]],
) -> None:
    def full(validator_list: Any, validator_message: Any, messages: Any) -> list[Any]:
        errors = a2ui_schema._collect(validator_list, messages, "/a2ui/messages")
        for index, message in enumerate(messages):
            errors.extend(
                a2ui_schema._collect(validator_message, message, f"/a2ui/messages/{index}")
            )
        return errors

    smallest = min(
        compiled_bodies, key=lambda messages: len(messages[0]["createSurface"]["components"])
    )

    def broken(change: Any) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = json.loads(json.dumps(smallest))
        change(messages[0]["createSurface"]["components"][-1])
        return messages

    for messages in (
        broken(lambda component: component.__setitem__("component", "NotInCatalog")),
        broken(lambda component: component.__setitem__("bogusProp", 1)),
        broken(lambda component: component.pop("component")),
        broken(lambda component: component.__setitem__("accessibility", {"live": "loud"})),
    ):
        catalog = validate_catalog_messages(messages)
        envelope = validate_envelope_messages(messages)
        assert catalog or envelope
        assert catalog == full(
            a2ui_schema.catalog_list_validator(), a2ui_schema.catalog_message_validator(), messages
        )
        assert envelope == full(
            a2ui_schema.envelope_list_validator(),
            a2ui_schema.envelope_message_validator(),
            messages,
        )


def test_the_component_graph_checks_ids_without_scanning_the_list() -> None:
    count = 40_000
    comparisons = 0

    class CountedId(str):
        __hash__ = str.__hash__

        def __eq__(self, other: object) -> bool:
            nonlocal comparisons
            comparisons += 1
            assert comparisons <= 4 * count, "ID checks must stay proportional to component count"
            return super().__eq__(other)

    components: list[dict[str, Any]] = [
        {
            "id": "root",
            "component": "LPStack_Default",
            "children": [CountedId(f"text_{n}") for n in range(count)],
        }
    ]
    # Separate but equal strings make the comparison counter observe child lookups.
    components += [{"id": CountedId(f"text_{n}"), "component": "LPRichText_Default"} for n in range(count)]
    components.append({"id": CountedId("text_7"), "component": "LPRichText_Default"})
    messages = [
        {
            "version": "v1.0",
            "createSurface": {
                "surfaceId": "s",
                "catalogId": LITTLEPRESS_CATALOG_ID,
                "components": components,
            },
        },
    ]
    errors = structural_errors(messages)
    assert comparisons >= count
    assert [error.message for error in errors] == ["Duplicate component id 'text_7' in one surface."]


def test_checkbox_line_through_and_slider_marks_validate_in_catalog() -> None:
    def surface(component: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            {
                "version": "v1.0",
                "createSurface": {
                    "surfaceId": "surface_controls",
                    "catalogId": LITTLEPRESS_CATALOG_ID,
                    "components": [
                        {
                            "id": "root",
                            "component": "LPStack_Default",
                            "axis": "vertical",
                            "gap": "sm",
                            "align": "stretch",
                            "justify": "start",
                            "wrap": False,
                            "children": [component["id"]],
                        },
                        component,
                    ],
                    "dataModel": {"data": {"done": True, "seats": 50}, "runtimeState": {}},
                },
            }
        ]

    valid_checkbox = {
        "id": "chk",
        "component": "LPCheckbox_Default",
        "fieldId": "done",
        "valuePath": "/data/done",
        "label": "Complete",
        "required": False,
        "disabled": False,
        "lineThrough": True,
    }
    valid_slider = {
        "id": "sld",
        "component": "LPSlider_Default",
        "fieldId": "seats",
        "valuePath": "/data/seats",
        "label": "Seats",
        "min": 1,
        "max": 100,
        "step": 1,
        "disabled": False,
        "marks": [
            {"value": 1, "label": "1"},
            {"value": 50, "label": "50"},
            {"value": 100},
        ],
    }
    assert validate_catalog_messages(surface(valid_checkbox)) == []
    assert validate_catalog_messages(surface(valid_slider)) == []

    # Invalid types and excess props must be rejected by the catalog schema.
    assert validate_catalog_messages(surface({**valid_checkbox, "lineThrough": "yes"}))
    assert validate_catalog_messages(
        surface({**valid_slider, "marks": [{"label": "Missing value"}]})
    )
    assert validate_catalog_messages(
        surface({**valid_slider, "marks": [{"value": 1, "extra": True}]})
    )
    assert validate_catalog_messages(
        surface({**valid_slider, "marks": [{"value": n} for n in range(21)]})
    )
