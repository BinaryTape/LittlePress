"""Checks for the low-level compiler used by catalog adapters."""

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import (
    AuthoringNode,
    GenerateRequest,
    HostAction,
    HostActions,
)
from littlepress_generation.lpml import (
    AuthoringCompileError,
    FoundationCompileError,
    LayoutAdjustment,
    WidgetLpmlFrontend,
    compile_widget_components,
)
from lpml_test_helpers import compile_authoring_document

FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
LPML_FIXTURES = Path(__file__).parent / "fixtures/lpml"
VALUE_LOCATIONS = json.loads(
    (LPML_FIXTURES / "value-locations.json").read_text(encoding="utf-8")
)["cases"]


def test_shared_corpus_matches_surface_ir_and_layout_adjustments() -> None:
    corpus_root = LPML_FIXTURES
    manifest = json.loads((corpus_root / "manifest.json").read_text(encoding="utf-8"))
    for case in manifest["cases"]:
        request = GenerateRequest.model_validate_json(
            (corpus_root / case["request"]).read_text(encoding="utf-8")
        )
        source = (corpus_root / case["model_output"]).read_text(encoding="utf-8")
        expected_ir = json.loads(
            (corpus_root / case["expected_surface_ir"]).read_text(encoding="utf-8")
        )
        document = WidgetLpmlFrontend().parse(source)
        adjustments: list[LayoutAdjustment] = []
        ir = compile_authoring_document(document, request, adjustments=adjustments)
        assert ir.model_dump(mode="json") == expected_ir, case["id"]
        assert [adjustment.__dict__ for adjustment in adjustments] == case.get(
            "expected_adjustments", []
        ), case["id"]


def test_origins_cover_containers_and_generated_row_templates() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-row><ui-text value="Heading" /></ui-row>'
        '<ui-result-list source="{$/items}" /></ui-surface>'
    )
    origins: dict[str, AuthoringNode] = {"stale": document.root}
    components = compile_widget_components(
        document,
        data={"items": [{"id": "one", "title": "First"}]},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
        component_origins=origins,
    )
    assert set(origins) == {component["id"] for component in components}
    assert origins["root"] is document.root
    assert origins[components[2]["id"]] is document.root.children[0].children[0]
    row_template = next(
        component for component in components if component["component"] == "lp.list-row"
    )
    assert origins[row_template["id"]] is document.root.children[1]
    assert all("component_origins" not in component for component in components)


def test_result_list_compiles_any_row_count_into_one_data_bound_template() -> None:
    document = WidgetLpmlFrontend().parse('<ui-surface><ui-result-list source="{$/items}" /></ui-surface>')
    items = [{"id": f"doc_{index}", "title": f"Document {index}"} for index in range(40)]
    components = compile_widget_components(
        document,
        data={"items": items},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )
    templates = [component for component in components if component["component"] == "lp.list-row"]
    assert len(templates) == 1
    list_component = next(
        component
        for component in components
        if isinstance(component.get("children"), dict)
        and component["children"]["componentId"] == templates[0]["id"]
    )
    assert list_component["children"]["path"] == "/data/items"
    # No row carries a meta field, so the optional second slot is left unbound rather
    # than pointing at a field that can never resolve. Matches the TypeScript twin.
    assert "subtitle" not in templates[0]


def test_result_list_binds_a_subtitle_any_row_really_carries() -> None:
    document = WidgetLpmlFrontend().parse('<ui-surface><ui-result-list source="{$/items}" /></ui-surface>')
    components = compile_widget_components(
        document,
        data={"items": [{"id": "a", "title": "First", "meta": "PDF"}, {"id": "b", "title": "Second"}]},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )
    template = next(component for component in components if component["component"] == "lp.list-row")
    assert template["subtitle"] == {"path": "meta"}


@pytest.mark.parametrize("risk", ["low", "high"])
def test_adapter_path_validates_repeated_action_payload_at_both_risk_levels(risk: str) -> None:
    action = HostAction.model_validate(
        {
            "name": "select.item",
            "label": "Select",
            "risk": risk,
            "loading_behavior": "component",
            "invokes_model": False,
            "payload_schema": {
                "type": "object",
                "properties": {"itemId": {"type": "string"}},
                "required": ["itemId"],
                "additionalProperties": False,
            },
            "payload_bindings": {"itemId": {"source": "item", "path": "/key"}},
        }
    )
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-result-list source="{$/items}" action="select.item" /></ui-surface>'
    )

    def compile_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return compile_widget_components(
            document,
            data={"items": rows},
            actions=HostActions(allowed=[action], required=[action.name]),
            icon_names=frozenset(),
        )

    components = compile_rows([{"id": "one", "key": "item-1", "title": "First"}])
    assert components[1]["tapAction"]["event"]["context"] == {"itemId": {"path": "key"}}
    with pytest.raises(AuthoringCompileError) as caught:
        compile_rows([{"id": "one", "key": 123, "title": "First"}])
    assert caught.value.code == "invalid_action_payload"


@pytest.mark.parametrize("case", VALUE_LOCATIONS, ids=[case["label"] for case in VALUE_LOCATIONS])
def test_a_refused_bound_value_names_its_place_in_request_data(case: dict[str, Any]) -> None:
    """The shared cases in ``fixtures/lpml/value-locations.json``.

    The path is the source as written (a tool array by tool name), then the row and field;
    only a problem in the markup itself stays at its node. The message is pinned so both
    languages word it the same; it names the rule and never repeats the value (each refused
    value holds ZZQX where it can).
    """
    base = json.loads(
        (FOUNDATION_ROOT / "contracts/fixtures/valid/generate-request-prepared-data.json").read_text()
    )
    request = GenerateRequest.model_validate(base | {"data": case["data"]})
    document = WidgetLpmlFrontend().parse(f"<ui-surface>{case['lpml']}</ui-surface>")
    if case["error"] is None:
        compile_authoring_document(document, request)
        return
    with pytest.raises((AuthoringCompileError, FoundationCompileError)) as caught:
        compile_authoring_document(document, request)
    refused = caught.value
    assert isinstance(refused, (AuthoringCompileError, FoundationCompileError))
    refusal = {"code": refused.code, "path": refused.path, "message": str(refused)}
    assert refusal == case["error"]
    assert "{$" not in str(caught.value) and "ZZQX" not in str(caught.value)


def test_invalid_row_icon_produces_a_compile_error() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-result-list source="{$/items}" icon-path="icon" /></ui-surface>'
    )
    with pytest.raises(AuthoringCompileError) as caught:
        compile_widget_components(
            document,
            data={"items": [{"id": "one", "title": "First", "icon": {"bad": True}}]},
            actions=HostActions(allowed=[], required=[]),
            icon_names=frozenset(),
        )
    assert (caught.value.code, caught.value.path) == ("component_value_invalid", "/items/0/icon")


@pytest.mark.parametrize("source, data", [
    ('<ui-checkbox field-id="value" value="{$/value}" label="Accept"/>', {"value": "false"}),
    ('<ui-slider field-id="value" value="{$/value}" label="Level" min="0" max="10" step="3"/>', {"value": 5}),
    ('<ui-slider field-id="value" value="{$/value}" label="Level" min="10" max="0"/>', {"value": 5}),
    ('<ui-select field-id="value" value="{$/value}" label="Choice" options="{$/options}"/>', {"value": "a", "options": [{"value": "a", "label": "A"}, {"value": "a", "label": "Again"}]}),
    ('<ui-checkbox-group field-id="value" value="{$/value}" label="Choices" options="{$/options}"/>', {"value": ["a", "a"], "options": [{"value": "a", "label": "A"}]}),
    ('<ui-textarea field-id="value" value="{$/value}" label="Note" rows="13"/>', {"value": ""}),
    ('<ui-input field-id="value" value="{$/value}" label="Date" input="date" min="2026-02-30"/>', {"value": "2026-02-28"}),
    ('<ui-input field-id="value" value="{$/value}" label="Time" input="time" min="24:00"/>', {"value": "14:30"}),
    ('<ui-input field-id="value" value="{$/value}" label="Meeting" input="datetime-local" min="2026-09-11 14:30"/>', {"value": "2026-09-11T14:30"}),
    ('<ui-input field-id="value" value="{$/value}" label="Time" input="time" min="14:30:01" max="14:30"/>', {"value": "14:30"}),
    ('<ui-tabs initial-index="2"><ui-tab label="One"><ui-text value="Content"/></ui-tab></ui-tabs>', {}),
])
def test_new_controls_reject_invalid_bound_values(source: str, data: dict[str, Any]) -> None:
    document = WidgetLpmlFrontend().parse(f"<ui-surface>{source}</ui-surface>")
    with pytest.raises(AuthoringCompileError):
        compile_widget_components(document, data=data, actions=HostActions(allowed=[], required=[]), icon_names=frozenset())


@pytest.mark.parametrize("body", [
    '<ui-tab label="Loose"/>',
    '<ui-tabs><ui-text value="Not a tab"/></ui-tabs>',
    '<ui-tabs/>',
    '<ui-checkbox field-id="x" value="{$/x}" label="X"><ui-text value="Hidden"/></ui-checkbox>',
    '<ui-form action="save" submit-label="Save"><ui-column><ui-form action="save" submit-label="Save"/></ui-column></ui-form>',
])
def test_control_containers_reject_invalid_children(body: str) -> None:
    from littlepress_generation.lpml import AuthoringParseError
    with pytest.raises(AuthoringParseError):
        WidgetLpmlFrontend().parse(f"<ui-surface>{body}</ui-surface>")


def test_numeric_input_remains_compatible() -> None:
    document = WidgetLpmlFrontend().parse('<ui-surface><ui-input field-id="number" value="{$/value}" label="Number" input="number"/></ui-surface>')
    components = compile_widget_components(document, data={"value": 4}, actions=HostActions(allowed=[], required=[]), icon_names=frozenset())
    assert components[1]["inputType"] == "number"


def test_time_bounds_accept_equivalent_minute_and_second_precision() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-input field-id="time" value="{$/value}" label="Time" '
        'input="time" min="14:30" max="14:30:00.000"/></ui-surface>'
    )
    components = compile_widget_components(
        document,
        data={"value": "14:30"},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )
    assert components[1]["min"] == "14:30"
    assert components[1]["max"] == "14:30:00.000"


def _compile_timeline(attributes: str, steps: list[Any]) -> list[dict[str, Any]]:
    document = WidgetLpmlFrontend().parse(
        f'<ui-surface><ui-timeline source="{{$/steps}}" {attributes} /></ui-surface>'
    )
    return compile_widget_components(
        document,
        data={"steps": steps},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )


def test_timeline_reads_renamed_step_fields() -> None:
    steps = [
        {"event": "Outage reported", "at": "20:41", "phase": "done"},
        {"event": "Escalated", "at": "10:15", "phase": "current"},
    ]
    components = _compile_timeline('title-path="event" detail-path="at" state-path="phase"', steps)
    assert components[-1]["values"] == {"path": "/data/steps"}


@pytest.mark.parametrize(
    ("attributes", "steps", "code"),
    [
        ("", [{"title": "Only one"}], "item_limit"),
        ("", [{"title": f"Step {index}"} for index in range(11)], "item_limit"),
        ("", [{"at": "20:41"}, {"at": "10:15"}], "invalid_items"),
        ('title-path="event"', [{"event": "Opened"}, {"event": ""}], "invalid_items"),
        ('title-path="event" state-path="phase"', [{"event": "A", "phase": "resolved"}, {"event": "B"}], "invalid_items"),
        ('title-path="event" detail-path="at"', [{"event": "A", "at": 2041}, {"event": "B"}], "invalid_items"),
    ],
)
def test_timeline_rejects_steps_outside_its_contract(
    attributes: str, steps: list[Any], code: str
) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_timeline(attributes, steps)
    assert caught.value.code == code


def test_timeline_accepts_ten_steps() -> None:
    steps = [{"title": f"Step {index}"} for index in range(10)]
    assert _compile_timeline("", steps)[-1]["component"] == "lp.chart-elements"


_TRAFFIC = [
    {"month": "2026-04", "web": 1820, "app": 910},
    {"month": "2026-05", "web": 2010, "app": 1180},
    {"month": "2026-06", "web": 1970, "app": 1440},
]


def _compile_chart(attributes: str, rows: list[Any]) -> list[dict[str, Any]]:
    document = WidgetLpmlFrontend().parse(
        f'<ui-surface><ui-chart source="{{$/rows}}" {attributes} /></ui-surface>'
    )
    return compile_widget_components(
        document,
        data={"rows": rows},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )


def test_chart_reads_named_series_fields_without_changing_its_component() -> None:
    components = _compile_chart(
        'kind="bar" variant="grouped" orientation="horizontal" unit="SGD" '
        'label-path="month" series-paths="web,app" series-labels="Web,App"',
        _TRAFFIC,
    )
    # The base catalog still sees one chart-elements block bound to the same rows.
    assert components[-1]["component"] == "lp.chart-elements"
    assert components[-1]["values"] == {"path": "/data/rows"}


@pytest.mark.parametrize("kind", ["area", "pie", "donut", "radar", "radial", "scatter"])
def test_chart_accepts_the_new_kinds(kind: str) -> None:
    paths = "web,app" if kind == "scatter" else "web"
    assert _compile_chart(f'kind="{kind}" label-path="month" series-paths="{paths}"', _TRAFFIC)


def test_chart_without_rows_leaves_the_field_checks_to_the_adapter() -> None:
    assert _compile_chart('kind="bar"', [])[-1]["component"] == "lp.chart-elements"


@pytest.mark.parametrize(
    ("attributes", "rows", "summary"),
    [
        # Rows the renderer already read before the mapping attributes existed: poles instead
        # of a value, a formatted string, and repeated labels told apart by their id.
        (
            'kind="diverging"',
            [{"label": "Mon", "left": 4, "right": 6}, {"label": "Tue", "left": 2, "right": 8}],
            "Data chart",
        ),
        (
            'kind="bar" title="Uptime"',
            [{"label": "Mar", "value": "72%"}, {"label": "Apr", "value": "74%"}],
            "Uptime",
        ),
        (
            'kind="line"',
            [{"id": "a", "label": "Mon", "value": 4}, {"id": "b", "label": "Mon", "value": 6}],
            "Data chart",
        ),
    ],
)
def test_legacy_charts_without_mapping_attributes_compile_unchanged(
    attributes: str, rows: list[Any], summary: str
) -> None:
    # Naming a field is what asks for the field checks; these documents never name one.
    assert _compile_chart(attributes, rows)[-1] == {
        "id": "chart_01",
        "component": "lp.chart-elements",
        "values": {"path": "/data/rows"},
        "summary": summary,
        "accessibility": {"label": summary},
    }


def test_a_legacy_kind_opts_into_the_field_checks_by_naming_one_field() -> None:
    poles = [{"label": "Mon", "left": 4, "right": 6}, {"label": "Tue", "left": 2, "right": 8}]
    assert _compile_chart('kind="diverging" series-paths="left,right"', poles)
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_chart('kind="diverging" series-paths="value"', poles)
    assert caught.value.code == "invalid_items"
    # A kind introduced with the mapping attributes is always read that way.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_chart('kind="pie"', poles)
    assert caught.value.code == "invalid_items"


@pytest.mark.parametrize(
    ("attributes", "rows", "code", "message"),
    [
        (
            'label-path="month" series-paths="wep,app"',
            _TRAFFIC,
            "invalid_items",
            '<ui-chart> series-paths="wep": no row has a field named "wep". '
            "Available numeric fields: web, app.",
        ),
        (
            'label-path="month" series-paths="web,app"',
            [_TRAFFIC[0], {"month": "2026-05", "web": 2010}, _TRAFFIC[2]],
            "invalid_items",
            '<ui-chart> series-paths="app": row 2 has no numeric "app". Every named field '
            "must be a number in every row; do not drop or pad rows.",
        ),
        (
            'label-path="month" series-paths="web,app,web,app,web"',
            _TRAFFIC,
            "item_limit",
            "<ui-chart> has 5 series; the limit is 4. "
            "Keep the largest four or split into two charts.",
        ),
        (
            'label-path="month" series-paths="web,app" series-labels="Web,App,Total"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> series-labels has 3 entries for 2 series-paths; "
            "they must match one for one.",
        ),
        (
            'label-path="month" series-paths="web"',
            [
                {"month": "ZZQX-4471", "web": 1},
                {"month": "Apr", "web": 2},
                {"month": "May", "web": 3},
                {"month": "ZZQX-4471", "web": 4},
            ],
            "invalid_items",
            '<ui-chart> label-path="month": rows 1 and 4 carry the same label. '
            "Row labels must be unique.",
        ),
        (
            'kind="scatter" label-path="month" series-paths="web"',
            _TRAFFIC,
            "invalid_prop",
            '<ui-chart> kind="scatter" needs series-paths with x and y '
            "(an optional third field is bubble size).",
        ),
        (
            'series-paths="web,,app"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> series-paths must be a comma-separated list of item field names, "
            'with no quotes, brackets or bindings: write series-paths="web,app".',
        ),
        (
            'series-paths="web,app" series-labels="Web,"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> series-labels entries must each be non-empty text.",
        ),
        (
            'series-paths="web"',
            ["2026-04"],
            "invalid_items",
            "<ui-chart> row 1 must be an object.",
        ),
        (
            'kind="pie3d"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> kind='pie3d' is unsupported.",
        ),
        (
            'variant="flat"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> variant='flat' is unsupported.",
        ),
        (
            'orientation="diagonal"',
            _TRAFFIC,
            "invalid_prop",
            "<ui-chart> orientation='diagonal' is unsupported.",
        ),
    ],
)
def test_chart_reports_repairable_series_errors(
    attributes: str, rows: list[Any], code: str, message: str
) -> None:
    # The model only sees this text, so each message names the field and the way out.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_chart(attributes, rows)
    assert caught.value.code == code
    assert str(caught.value) == message
    # A repair message also travels to the caller as `error.details[].message`, and the
    # partner API promises a refusal never echoes request data: names and row numbers
    # locate the problem, the values stay out (2026-09-21 review, D-13a).
    assert "ZZQX" not in str(caught.value)


def test_series_labels_accept_one_binding_to_an_array_of_names() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-chart source="{$/rows}" kind="bar" label-path="month" '
        'series-paths="web,app" series-labels="{$/names}" /></ui-surface>'
    )
    components = compile_widget_components(
        document,
        data={"rows": _TRAFFIC, "names": ["Web", "App"]},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )

    assert components[-1]["component"] == "lp.chart-elements"


@pytest.mark.parametrize(
    ("labels", "data", "code", "message"),
    [
        (
            "{$/names}",
            {"names": ["Web"]},
            "invalid_prop",
            "<ui-chart> series-labels has 1 entries for 2 series-paths; "
            "they must match one for one.",
        ),
        (
            "{$/names}",
            {"names": "Web,App"},
            "invalid_prop",
            "<ui-chart> series-labels binding must resolve to an array of non-empty names, "
            'one per series-paths entry; otherwise write them out as series-labels="Web,App".',
        ),
        (
            "{$/names}",
            {"names": ["Web", ""]},
            "invalid_prop",
            "<ui-chart> series-labels binding must resolve to an array of non-empty names, "
            'one per series-paths entry; otherwise write them out as series-labels="Web,App".',
        ),
        (
            "{$/missing}",
            {},
            "missing_binding",
            "Binding '/missing' does not exist in request.data.",
        ),
        (
            "Web {$/names}",
            {"names": ["Web", "App"]},
            "mixed_binding",
            "Bindings must occupy the entire attribute value.",
        ),
    ],
)
def test_a_series_labels_binding_that_is_not_a_list_of_names_is_repairable(
    labels: str, data: dict[str, Any], code: str, message: str
) -> None:
    document = WidgetLpmlFrontend().parse(
        f'<ui-surface><ui-chart source="{{$/rows}}" kind="bar" label-path="month" '
        f'series-paths="web,app" series-labels="{labels}" /></ui-surface>'
    )
    with pytest.raises(AuthoringCompileError) as caught:
        compile_widget_components(
            document,
            data={"rows": _TRAFFIC, **data},
            actions=HostActions(allowed=[], required=[]),
            icon_names=frozenset(),
        )

    assert caught.value.code == code
    assert str(caught.value) == message


@pytest.mark.parametrize(
    ("attributes", "expected"),
    [
        (
            'label-path="{$/field}" series-paths="value"',
            "<ui-chart> label-path names one field of every row and takes no binding; "
            'write label-path="label".',
        ),
        (
            'label-path="month" series-paths="{$/fields}"',
            "<ui-chart> series-paths must be a comma-separated list of item field names, "
            'with no quotes, brackets or bindings: write series-paths="web,app".',
        ),
        (
            'kind="{$/kind}" series-paths="web"',
            "<ui-chart> kind must be written out as one of "
            "area|bar|diverging|donut|line|pie|radar|radial|scatter; it takes no binding.",
        ),
    ],
)
def test_a_literal_only_chart_attribute_refuses_a_binding(
    attributes: str, expected: str
) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_chart(attributes, _TRAFFIC)

    assert expected in str(caught.value)


def test_a_json_array_of_real_field_names_still_reports_the_label_count() -> None:
    # The exact shape of 7 of the 9 acceptance failures: a JSON array of field names, and a
    # label list that does not match it. Reporting only the first spends the repair round.
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-chart source="{$/rows}" kind="bar" label-path="month" '
        'series-paths="[&quot;web&quot;,&quot;app&quot;]" series-labels="Web" /></ui-surface>'
    )
    with pytest.raises(AuthoringCompileError) as caught:
        compile_widget_components(
            document,
            data={"rows": _TRAFFIC},
            actions=HostActions(allowed=[], required=[]),
            icon_names=frozenset(),
        )

    assert str(caught.value) == (
        "<ui-chart> has 2 problems; fix all of them in one replacement:\n"
        "1. <ui-chart> series-paths must be a comma-separated list of item field names, "
        'with no quotes, brackets or bindings: write series-paths="web,app".\n'
        "2. <ui-chart> series-labels has 1 entries for 2 series-paths; "
        "they must match one for one."
    )


def test_a_field_name_the_rows_do_not_have_is_never_recovered_into_a_count() -> None:
    # Guessing which columns the author meant is what this grammar exists to prevent, so a
    # count derived from names the data does not carry must not produce a second message.
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-chart source="{$/rows}" kind="bar" label-path="month" '
        'series-paths="[&quot;wep&quot;,&quot;pap&quot;]" series-labels="Web" /></ui-surface>'
    )
    with pytest.raises(AuthoringCompileError) as caught:
        compile_widget_components(
            document,
            data={"rows": _TRAFFIC},
            actions=HostActions(allowed=[], required=[]),
            icon_names=frozenset(),
        )

    assert str(caught.value) == (
        "<ui-chart> series-paths must be a comma-separated list of item field names, "
        'with no quotes, brackets or bindings: write series-paths="web,app".'
    )


def test_one_chart_reports_every_problem_it_has_in_one_message() -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_chart(
            'kind="bar" label-path="month" series-paths="[&quot;wep&quot;]" '
            'series-labels="{$/series_labels}"',
            _TRAFFIC,
        )

    # One repair round has to be able to fix both; reporting only the first spends it.
    assert str(caught.value) == (
        "<ui-chart> has 2 problems; fix all of them in one replacement:\n"
        "1. <ui-chart> series-paths must be a comma-separated list of item field names, "
        'with no quotes, brackets or bindings: write series-paths="web,app".\n'
        "2. Binding '/series_labels' does not exist in request.data."
    )
    assert caught.value.code == "invalid_prop"


def test_the_adapter_entry_reads_a_bare_pointer_that_exists() -> None:
    # An adapter that does not read the tree itself still gets the same reading as Lite.
    components = compile_widget_components(
        WidgetLpmlFrontend().parse(
            '<ui-surface><ui-text value="$/title" /><ui-text value="$/month" /></ui-surface>'
        ),
        data={"title": "Ready"},
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset(),
    )
    texts = [component["text"] for component in components if component["component"] == "lp.text"]
    assert texts == [{"path": "/data/title"}, "$/month"]


def _nodes(node: AuthoringNode) -> int:
    return 1 + sum(_nodes(child) for child in node.children)


def test_a_document_compiled_in_parts_gets_the_ids_it_gets_whole() -> None:
    """``nodes_before`` continues the numbering, so a part compiled alone keeps its IDs.

    A streamed Flow Report compiles each finished section on its own; a renderer keeps the
    sections on screen only if the whole body gives them the same IDs.
    """
    frontend = WidgetLpmlFrontend()
    parts = [
        '<ui-column><ui-title value="One" role="title" /><ui-text value="First" /></ui-column>',
        '<ui-column><ui-result-list source="{$/items}" /><ui-row><ui-text value="Second" />'
        "</ui-row></ui-column>",
        '<ui-column><ui-title value="Three" role="title" /><ui-text value="Third" /></ui-column>',
    ]
    data = {"items": [{"id": "one", "title": "First"}]}
    actions = HostActions(allowed=[], required=[])
    whole = compile_widget_components(
        frontend.parse("<ui-surface>" + "".join(parts) + "</ui-surface>"),
        data=data,
        actions=actions,
        icon_names=frozenset(),
    )
    children: list[str] = []
    pieced: list[dict[str, Any]] = []
    before = 0
    for part in parts:
        document = frontend.parse(f"<ui-surface>{part}</ui-surface>")
        root, *own = compile_widget_components(
            document, data=data, actions=actions, icon_names=frozenset(), nodes_before=before
        )
        children.extend(root["children"])
        pieced.extend(own)
        before += _nodes(document.root) - 1
    assert whole[0]["children"] == children
    assert whole[1:] == pieced
    with pytest.raises(ValueError, match="cannot be negative"):
        compile_widget_components(
            frontend.parse(f"<ui-surface>{parts[0]}</ui-surface>"),
            data=data,
            actions=actions,
            icon_names=frozenset(),
            nodes_before=-1,
        )
