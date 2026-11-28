"""Keep the model-facing guidance for data-shaped components in step with the Atlas catalog.

The guidance lives in the shared component guide, which the Widget prompt and the Flow
Report prompt both compose, so these checks cover every prompt that writes `ui-*` markup.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from littlepress_atlas import build_catalog_schema, catalog_data_shapes
from littlepress_generation.authoring.component_guide import (
    BINDING_RULES,
    component_tag_reference,
)
from littlepress_generation.report.models import (
    MAX_BAR_ROWS,
    MAX_COMPARISON_ROWS,
)
from littlepress_generation.report.prompts import report_developer_prompt
from littlepress_generation.widget.compiler import (
    CHART_COMPONENTS,
    SEMANTIC_COMPONENTS,
    WIDGET_MAX_BAR_ROWS,
    WIDGET_MAX_COMPARISON_ROWS,
)
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.prompts import (
    CALCULATION_RULES,
    widget_developer_prompt,
)

WIDGET_TAG_REFERENCE = component_tag_reference(WIDGET_MAX_COMPARISON_ROWS, WIDGET_MAX_BAR_ROWS)


def _tag_line(tag: str, reference: str = WIDGET_TAG_REFERENCE) -> str:
    return next(line for line in reference.splitlines() if line.startswith(f"- {tag}:"))


def _shape(component: str, prop: str) -> dict[str, Any]:
    shape = catalog_data_shapes(component)[prop]
    assert isinstance(shape, dict)
    return shape


CHART_TARGETS = list(dict.fromkeys(CHART_COMPONENTS.values()))

# Every Atlas component a Widget can compile to, with the props that bind a whole data
# block. Derived from the compiler so a new mapping cannot skip its data shape. A chart
# that carries several series also declares how many it takes, and the prompt must state
# that range too: a model told only the row limit learns half the contract.
EMITTED_BLOCKS = [
    *((tag, component, "items") for tag, component in SEMANTIC_COMPONENTS.items()),
    ("ui-comparison", SEMANTIC_COMPONENTS["ui-comparison"], "columns"),
    *(("ui-chart", component, "items") for component in CHART_TARGETS),
    *(
        ("ui-chart", component, "seriesFields")
        for component in CHART_TARGETS
        if "seriesFields" in catalog_data_shapes(component)
    ),
]


@pytest.mark.parametrize(("tag", "component", "prop"), EMITTED_BLOCKS)
def test_every_block_a_widget_can_emit_has_a_catalog_data_shape(
    tag: str, component: str, prop: str
) -> None:
    assert prop in catalog_data_shapes(component), (tag, component, prop)


def test_calculation_guidance_is_capability_gated() -> None:
    request = WidgetSurfaceRequest(
        question="Quote",
        data={"price": 2900},
        render_capabilities=["local-calculation-v1"],
    )
    assert CALCULATION_RULES in widget_developer_prompt(request)
    assert "local-calculation-v1" not in widget_developer_prompt()


def test_prompt_offers_exactly_the_chart_kinds_the_compiler_maps() -> None:
    offered = re.search(r"kind\(([^)]*)\)", _tag_line("ui-chart"))
    assert offered is not None
    assert offered.group(1).split("|") == list(CHART_COMPONENTS)


def test_prompt_tells_the_model_when_to_use_every_chart_kind_before_the_limits() -> None:
    """Every kind needs a reason to be chosen, stated before the numbers.

    In the 2026-09-20 acceptance run the model picked bar in 9 of the 9 runs whose data
    was a pie, a radar or a radial, while the area and scatter clauses worked. The line
    now opens with a decision rule keyed on the shape of the data, so a kind with no
    clause is a kind that will not be chosen.
    """

    line = _tag_line("ui-chart")
    rule = line[line.index("Pick the kind") : line.index("Numeric records only")]
    chosen = {kind for match in re.findall(r"-> ([a-z|]+)", rule) for kind in match.split("|")}

    assert chosen == set(CHART_COMPONENTS)
    # The rule has to outrank the limits, so it comes before them.
    assert line.index("Pick the kind") < line.index("rows x series")


def test_prompt_describes_the_radial_ring_the_renderers_draw() -> None:
    """All three renderers fill a radial ring to the largest value in the set.

    InsightChart_RadialBarChart has no maximum property, so until 2026-09-23 the prompt's
    "read against a real maximum the data carries (a plan, a cap, a target)" sent usage
    against a cap to a chart that drew the largest usage as a full ring instead.
    """

    line = _tag_line("ui-chart")
    rule = line[line.index("Pick the kind") : line.index("Numeric records only")]
    assert "each read against the largest of them" in rule
    assert "never a plan, cap or target" in rule
    assert "real maximum" not in line


def test_prompt_makes_series_paths_optional_and_says_when_to_write_it() -> None:
    """The compiler fills an omitted series-paths from the rows (2026-09-24).

    Every chart component requires seriesFields, so the model no longer has to spell the
    order out; it only names fields to pick a subset or to step around a total or an id,
    which the compiler refuses to guess past.
    """

    line = _tag_line("ui-chart")
    assert "series-paths is optional (default: every number field, in the data's order)" in line
    assert "to pick a subset or when rows also carry totals, ids or other numbers" in line
    # series-labels now follow whichever series the chart ends up with, named or filled.
    assert "series-labels match the series one for one" in line
    components = build_catalog_schema()["components"]
    for component in CHART_TARGETS:
        assert "seriesFields" in components[component]["required"], component


def test_prompt_forbids_typed_and_derived_figures() -> None:
    # The compiler does not inspect literal copy for numbers (decided 2026-09-21), so this
    # sentence is the only thing between a model and a hand-typed or mentally computed figure.
    prompt = " ".join(f"{WIDGET_TAG_REFERENCE}\n{BINDING_RULES}".split())
    assert "never type an amount, count, percentage, date or any other figure the data does not carry" in prompt
    # Settings the model has to write itself and host-written action copy are not "figures".
    assert "This does not cover a component's own settings" in prompt
    assert "copied exactly as given" in prompt
    # The progress bar prints its own percentage; a label repeating it shows the number twice.
    assert "label says what is progressing in words, never a percentage" in prompt
    assert "never work one out" in prompt


@pytest.mark.parametrize(("tag", "component", "prop"), EMITTED_BLOCKS)
def test_prompt_states_catalog_item_counts_and_required_fields(
    tag: str, component: str, prop: str
) -> None:
    line = _tag_line(tag)
    shape = _shape(component, prop)
    # A table's rows and a bar chart's rows are the counts each output sets for itself,
    # below the catalog's.
    most = {
        ("ui-comparison", "ComparisonTable_Default", "items"): WIDGET_MAX_COMPARISON_ROWS,
        ("ui-chart", "InsightChart_BarChart", "items"): WIDGET_MAX_BAR_ROWS,
    }.get((tag, component, prop), shape["maxItems"])
    assert f"{shape['minItems']}-{most}" in line
    for field in shape["items"].get("required", []):
        assert field in line, (tag, component, field)


def test_each_output_states_its_own_comparison_row_limit_within_the_catalog() -> None:
    """A Chat Widget table shows 12 rows; a Flow Report table shows its own, larger limit.

    The Atlas table takes as many rows as the larger of the two, so neither may promise
    more than the catalog draws, and each prompt states the number its own checks enforce.
    """
    catalog = _shape("ComparisonTable_Default", "items")["maxItems"]
    assert WIDGET_MAX_COMPARISON_ROWS == 12
    assert WIDGET_MAX_COMPARISON_ROWS <= catalog
    assert MAX_COMPARISON_ROWS <= catalog
    widget_line = "across 1-12 rows;"
    for prompt in (widget_developer_prompt(),):
        assert widget_line in prompt
    report_line = _tag_line("ui-comparison", report_developer_prompt())
    assert f"across 1-{MAX_COMPARISON_ROWS} rows;" in report_line


def test_each_output_states_its_own_bar_row_limit_within_the_catalog() -> None:
    """A Chat Widget bar chart shows 16 rows; a Flow Report bar chart shows its own limit.

    Like the table: neither may promise more than the Atlas bar chart draws, and each
    prompt states the number its own checks enforce.
    """
    catalog = _shape("InsightChart_BarChart", "items")["maxItems"]
    assert WIDGET_MAX_BAR_ROWS == 16
    assert WIDGET_MAX_BAR_ROWS <= catalog
    assert MAX_BAR_ROWS <= catalog
    for prompt in (widget_developer_prompt(),):
        assert "rows x series: bar 1-16 x 1-4," in prompt
    report_line = _tag_line("ui-chart", report_developer_prompt())
    assert f"rows x series: bar 1-{MAX_BAR_ROWS} x 1-4," in report_line


def test_prompt_names_every_comparison_cell_field_the_catalog_declares() -> None:
    # `previous` (2026-09-23) is optional, so the count check above cannot see it; a model
    # never told about it would put last week in a column of its own.
    rows = _shape("ComparisonTable_Default", "items")
    cell_fields = rows["items"]["properties"]["cells"]["items"]["properties"]
    line = _tag_line("ui-comparison")
    for field in cell_fields:
        assert field in line, field


def test_prompt_names_every_comparison_column_field_the_catalog_declares() -> None:
    # `unit` (2026-09-25) is optional, so the count check cannot see it either.
    columns = _shape("ComparisonTable_Default", "columns")
    line = _tag_line("ui-comparison")
    for field in columns["items"]["properties"]:
        assert field in line, field
    unit = columns["items"]["properties"]["unit"]
    assert f"unit ({unit['minLength']}-{unit['maxLength']} characters" in line


def test_prompt_lists_the_catalog_tones_for_a_comparison_cell() -> None:
    rows = _shape("ComparisonTable_Default", "items")
    tones = rows["items"]["properties"]["cells"]["items"]["properties"]["tone"]["enum"]
    assert f"tone({'|'.join(tones)})" in _tag_line("ui-comparison")


def test_result_list_guidance_has_no_row_limit() -> None:
    assert "any count" in _tag_line("ui-result-list")


def test_prompt_keeps_identifiers_and_settings_out_of_headings_and_metrics() -> None:
    # Seen in DSH acceptance (2026-11-17): DEMO_SALES_QUERY, RETENTION_COHORT_SQL and
    # ASIA/SHANGHAI as kickers, an alert threshold as a big metric, and English mixed
    # into a Chinese card. Asking the model to reconcile answer tables with tool rows in the
    # prompt doubled its reasoning tokens, so that preference is not a prompt rule.
    prompt = " ".join(widget_developer_prompt().split())
    assert "Never put tool names, dataset, table or column names, SQL, time zone identifiers" in prompt
    assert "a setting such as an alert threshold or a report date is context for a caption" in prompt
    assert "Write every visible word in the request locale" in prompt
    assert "bind ui-comparison and ui-chart to the tool result" not in prompt
