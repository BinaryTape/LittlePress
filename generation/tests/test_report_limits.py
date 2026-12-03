"""The Flow Report's few limits and its component capacities, and the Widget's unchanged limits.

A report sets as few limits as it can (decided 2026-10-10): its body has as many sections,
nodes, bytes and characters as its content needs, and ``data`` and ``answer`` have no size
limit. What stays bounded: ``instructions`` and ``sources``, how deep ``data`` nests (the
JSON library's limit, not a product one), and what one component can show. A report body is
compiled by the Widget compiler (``compile_widget_surface``), so every limit the Report lifts
is passed in for the Report alone. Each bounded limit is checked from both sides: just
inside passes, just outside fails. The Widget tests pin the Widget's numbers, so a change
that leaks a Report setting into the Widget fails here. No test calls a model.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from typing import Any
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from littlepress_generation.a2ui import schema as a2ui_schema
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.surface.validation import (
    SURFACE_BUDGETS,
    is_layout_container,
    validate_a2ui,
)
from littlepress_generation.report.models import (
    MAX_BAR_ROWS,
    MAX_COMPARISON_COLUMNS,
    MAX_COMPARISON_ROWS,
    MAX_DATA_DEPTH,
    MAX_INSTRUCTIONS_CHARS,
    MAX_METRIC_ITEMS,
    MAX_SOURCES,
    ReportOutput,
    ReportRequest,
)
from littlepress_generation.report.prompts import (
    report_developer_prompt,
    report_repair_prompt,
)
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import (
    REPORT_COMPILE_LIMITS,
    ReportGenerationError,
    create_report,
    report_settings,
)
from littlepress_generation.widget.compiler import (
    WIDGET_COMPILE_LIMITS,
    WidgetCompileLimits,
    compile_widget,
)
from littlepress_generation.widget.models import (
    WidgetCompileRequest,
    WidgetSurfaceRequest,
)
from littlepress_generation.widget.workflow import compile_widget_surface


def _offline() -> InferenceSettings:
    return InferenceSettings(_env_file=None)  # type: ignore[call-arg]


def _model() -> InferenceSettings:
    return _offline().model_copy(update={"provider": "gemini"})


def _usage() -> UsageRecord:
    return UsageRecord(
        provider="gemini", model="gemini-3.8-flash", input_tokens=10_000, output_tokens=2_000
    )


class FakeClient:
    """Returns prepared answers in order and counts the calls."""

    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.calls = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.calls += 1
        text = self.answers.pop(0)
        return ProviderTextResult(text=text, run=ProviderRunResult(usage=_usage(), raw_text=text))


class FakeStreamingClient(FakeClient):
    """Streams prepared pieces of the first answer; ``generate_text`` answers the repair."""

    def __init__(self, pieces: Sequence[str], *repairs: str) -> None:
        super().__init__(*repairs)
        self.pieces = list(pieces)

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        yield from self.pieces
        yield ProviderRunResult(usage=_usage(), raw_text="".join(self.pieces))


# Eleven number fields, so a table can ask for one column more than it shows.
FIELDS = ("sales", "orders", "visits", "returns", "refunds", "staff", "hours", "profit", "margin", "tax", "shipping")


def _stores(count: int) -> list[dict[str, Any]]:
    """Up to 25 stores whose sales are not in the Host's order, so a sort has work to do."""
    return [
        {
            "name": f"Store {index + 1}",
            **{field: 100 * (place + 1) + (index * 7) % 25 for place, field in enumerate(FIELDS)},
        }
        for index in range(count)
    ]


def _request(stores: int = 3) -> ReportRequest:
    return ReportRequest(
        question="How did the stores do this week?",
        locale="en",
        data={"sales": {"this_week": 120000, "last_week": 100000}, "stores": _stores(stores)},
    )


TITLE = "Store sales this week"
SUMMARY_START = (
    f'<ui-surface title="{TITLE}"><ui-column><ui-title id="summary" value="Summary" role="title" />'
    '<ui-text value="The stores sold more than last week." />'
)
ONE_SECTION = SUMMARY_START + "</ui-column></ui-surface>"


def _body(content: str) -> str:
    """One section: its heading, a sentence, then ``content``."""
    return SUMMARY_START + content + "</ui-column></ui-surface>"


def _report(markup: str, request: ReportRequest | None = None) -> ReportOutput:
    output = create_report(request or _request(), _model(), client=FakeClient(markup))
    assert isinstance(output, ReportOutput)
    assert output.run.repair_count == 0, output.run.repair_error
    return output


def _refused(markup: str, request: ReportRequest | None = None) -> ReportGenerationError:
    """The error after the repair returned the same markup again."""
    client = FakeClient(markup, markup)
    with pytest.raises(ReportGenerationError) as refused:
        create_report(request or _request(), _model(), client=client)
    assert client.calls == 2
    return refused.value


def _shown(output: ReportOutput) -> dict[str, Any]:
    """The data of the one component in the body that shows values read from the data."""
    [view] = output.data["views"].values()
    assert isinstance(view, dict)
    return view


def _widget_request(data: dict[str, Any]) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied result", data=data
    )


def _widget_body(texts: int) -> str:
    """One surface of ``texts`` texts, in columns of at most 50 so no container passes 100."""
    columns = [
        "<ui-column>" + '<ui-text value="One line." />' * min(50, texts - start) + "</ui-column>"
        for start in range(0, texts, 50)
    ]
    return "<ui-surface>" + "".join(columns) + "</ui-surface>"


# --- The request: refused when it is parsed, before any call ---------------------------


def _deep(levels: int) -> Any:
    """``levels`` objects nested in each other around one number."""
    value: Any = 1
    for _ in range(levels):
        value = {"next": value}
    return value


def _sources(count: int) -> list[dict[str, Any]]:
    return [
        {"id": f"source-{index}", "label": f"Source {index}", "mock": True}
        for index in range(count)
    ]


@pytest.mark.parametrize(
    ("inside", "outside", "rule"),
    [
        pytest.param(
            {"data": _deep(MAX_DATA_DEPTH)},
            {"data": _deep(MAX_DATA_DEPTH + 1)},
            f"nests deeper than {MAX_DATA_DEPTH} levels",
            id="data-depth",
        ),
        pytest.param(
            {"instructions": "x" * MAX_INSTRUCTIONS_CHARS},
            {"instructions": "x" * (MAX_INSTRUCTIONS_CHARS + 1)},
            f"at most {MAX_INSTRUCTIONS_CHARS} characters",
            id="instructions",
        ),
        pytest.param(
            {"sources": _sources(MAX_SOURCES)},
            {"sources": _sources(MAX_SOURCES + 1)},
            f"at most {MAX_SOURCES} items",
            id="sources",
        ),
    ],
)
def test_a_request_past_a_limit_is_refused_before_any_call(
    inside: dict[str, Any], outside: dict[str, Any], rule: str
) -> None:
    def ask(fields: dict[str, Any], client: FakeClient) -> Any:
        """Parse the request as the Host sent it, then generate."""
        payload = {
            "question": "How did the stores do?",
            "locale": "en",
            "data": {"stores": _stores(3)},
            **fields,
        }
        request = ReportRequest.model_validate(payload)
        return create_report(request, _model(), client=client)

    client = FakeClient(ONE_SECTION)
    assert isinstance(ask(inside, client), ReportOutput)
    assert client.calls == 1

    client = FakeClient()  # no answers: any call would fail the test
    with pytest.raises(ValidationError) as refused:
        ask(outside, client)
    assert client.calls == 0
    messages = " ".join(error["msg"] for error in refused.value.errors())
    assert rule in messages
    assert "x" * 20 not in messages, "the refusal names the limit, never the data"


def test_data_and_answer_of_any_size_reach_the_model_whole() -> None:
    data = {"note": "x" * 300_000 + "END-OF-DATA"}
    answer = "y" * 100_000 + "END-OF-ANSWER"
    prompts: list[str] = []

    class Recording(FakeClient):
        def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
            prompts.append(user_prompt)
            return super().generate_text(developer_prompt, user_prompt)

    request = ReportRequest(question="What does the note say?", locale="en", data=data, answer=answer)
    output = create_report(request, _model(), client=Recording(ONE_SECTION))
    assert isinstance(output, ReportOutput) and output.run.repair_count == 0
    [prompt] = prompts
    assert "END-OF-DATA" in prompt and "END-OF-ANSWER" in prompt


# --- The body: no node, byte or text limit ----------------------------------------------------


def _nodes(count: int) -> str:
    """A body of exactly ``count`` markup nodes: the root, one section and its heading, and
    texts, all in that one section."""
    texts = '<ui-text value="One more line of detail." />' * (count - 3)
    return (
        f'<ui-surface title="{TITLE}"><ui-column><ui-title id="part" value="Part" role="title" />'
        f"{texts}</ui-column></ui-surface>"
    )


def test_a_report_body_has_no_node_limit() -> None:
    """Past the 256 components a Foundation surface once held, and past 100 in one section."""
    assert REPORT_COMPILE_LIMITS.max_nodes is None
    output = _report(_nodes(260))
    surface = output.document.body.messages[0]["createSurface"]
    assert len(surface["components"]) == 260
    # The body stays a chat_widget surface: the web renderer's styles key on that type.
    assert surface["metadata"]["extensions"]["littlepress"]["surfaceType"] == "chat_widget"


def test_a_long_answer_is_read_whole() -> None:
    """Past the 100,000 bytes of markup the Report once took; the parse and the compiler agree."""
    assert REPORT_COMPILE_LIMITS.max_bytes is None
    long_text = "y" * 150_000
    output = _report(_body(f'<ui-text value="{long_text}" />'))
    assert long_text in output.lpml


def test_the_stream_reads_a_long_answer_to_the_end() -> None:
    """A partial shows the first section once the second opens, however long the first is."""
    start = SUMMARY_START + '<ui-text value="' + "y" * 150_000
    next_section = '" /></ui-column><ui-column><ui-title id="stores" value="Each store" role="title" />'
    rest = '<ui-text value="' + "z" * 1_000 + '" /></ui-column></ui-surface>'
    client = FakeStreamingClient([start, next_section, rest])
    *items, final = stream_report(_request(), _model(), client=client)
    assert isinstance(final, ReportOutput)
    assert [item.sections_written for item in items if isinstance(item, ReportPartial)] == [1]
    assert final.run.repair_count == 0
    assert [section.id for section in final.document.sections] == ["summary", "stores"]


def test_a_body_shows_as_much_data_text_as_the_data_has() -> None:
    """Past the Widget's 8,000 characters and the 60,000 the Report once allowed."""
    note = "x" * 100_000
    request = ReportRequest(question="What does the note say?", locale="en", data={"note": note})
    output = _report(_body('<ui-text value="{$/note}" />'), request)
    assert note in output.data["views"].values()


def test_a_long_report_uses_one_catalog_entry_per_component(monkeypatch: pytest.MonkeyPatch) -> None:
    def reject_full_catalog() -> None:
        pytest.fail("A valid report must use named catalog entries instead of scanning the full catalog")

    named_entry = Mock(wraps=a2ui_schema._fast_entry_validator)
    monkeypatch.setattr(a2ui_schema, "_fast_entry_validator", named_entry)
    monkeypatch.setattr(a2ui_schema, "catalog_list_validator", reject_full_catalog)
    monkeypatch.setattr(a2ui_schema, "catalog_message_validator", reject_full_catalog)

    columns = "".join(
        f'<ui-column><ui-title id="part-{index}" value="Part {index}" role="title" />'
        + '<ui-text value="One more line of detail." />' * 98
        + "</ui-column>"
        for index in range(1, 11)
    )
    output = _report(f'<ui-surface title="{TITLE}">{columns}</ui-surface>')
    count = len(output.document.body.messages[0]["createSurface"]["components"])
    assert count == 1_001
    # The Widget compiler and Report artifact can each validate the full surface.
    assert count <= named_entry.call_count <= 2 * count


# --- Sections: as many as the content needs ------------------------------------------------


def _sections(count: int) -> str:
    columns = "".join(
        f'<ui-column><ui-title id="part-{index}" value="Part {index}" role="title" />'
        f'<ui-text value="Part {index} says what it shows in words." /></ui-column>'
        for index in range(1, count + 1)
    )
    return f'<ui-surface title="{TITLE}">{columns}</ui-surface>'


def test_one_section_is_a_whole_report() -> None:
    output = _report(_sections(1))
    assert [section.title for section in output.document.sections] == ["Part 1"]
    assert output.answer == "Part 1 says what it shows in words."


def test_thirty_sections_are_not_refused_for_their_count() -> None:
    output = _report(_sections(30))
    assert [section.id for section in output.document.sections] == [
        f"part-{index}" for index in range(1, 31)
    ]


# --- What one component shows ----------------------------------------------------------------


def _table(steps: str = "") -> str:
    return (
        '<ui-comparison source="{$/stores}" label-path="name">'
        f'<data-field path="sales" label="Sales" />{steps}</ui-comparison>'
    )


def _bars(steps: str = "") -> str:
    return (
        '<ui-chart source="{$/stores}" kind="bar" label-path="name" series-paths="sales" series-labels="Sales" '
        f'title="Sales by store">{steps}</ui-chart>'
    )


def _metric_rows(steps: str = "") -> str:
    return (
        '<ui-metric-group source="{$/stores}" label-path="name">'
        f'<data-field path="sales" />{steps}</ui-metric-group>'
    )


ROW_COMPONENTS = [
    pytest.param(_table, MAX_COMPARISON_ROWS, "rows and a table shows at most", id="table"),
    pytest.param(_bars, MAX_BAR_ROWS, "rows and a bar chart draws at most", id="bar-chart"),
    pytest.param(
        _metric_rows, MAX_METRIC_ITEMS, "items and a metric group shows at most", id="metric-rows"
    ),
]


def _rows(view: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = view["items"] if "items" in view else view["rows"]
    return rows


@pytest.mark.parametrize(("component", "capacity", "refusal"), ROW_COMPONENTS)
def test_a_component_shows_its_capacity_of_rows_and_refuses_one_more(
    component: Callable[..., str], capacity: int, refusal: str
) -> None:
    assert (MAX_COMPARISON_ROWS, MAX_BAR_ROWS, MAX_METRIC_ITEMS) == (50, 20, 12)
    output = _report(_body(component()), _request(stores=capacity))
    assert len(_rows(_shown(output))) == capacity

    refused = _refused(_body(component()), _request(stores=capacity + 1))
    assert refused.stage == "body"
    assert f"{capacity + 1} {refusal} {capacity}" in str(refused)


@pytest.mark.parametrize(("component", "capacity", "refusal"), ROW_COMPONENTS)
def test_a_limit_makes_a_longer_list_fit_and_without_one_the_list_is_refused_never_cut(
    component: Callable[..., str], capacity: int, refusal: str
) -> None:
    """The Host sends its whole list; the report sorts it and shows the first N rows."""
    total = capacity + 5
    request = _request(stores=total)
    steps = f'<data-sort path="sales" order="desc" /><data-limit count="{capacity}" />'
    output = _report(_body(component(steps)), request)
    top = sorted(_stores(total), key=lambda store: store["sales"], reverse=True)[:capacity]
    assert [row["label"] for row in _rows(_shown(output))] == [store["name"] for store in top]

    refused = _refused(_body(component()), request)
    assert refused.stage == "body"
    assert f"{total} {refusal} {capacity}" in str(refused)


def test_the_offline_template_shows_a_long_list_through_a_limit_and_says_so() -> None:
    output = create_report(_request(stores=55), _offline())
    assert isinstance(output, ReportOutput)
    views = output.data["views"].values()
    [table] = [view for view in views if isinstance(view, dict) and "columns" in view]
    assert [row["label"] for row in table["rows"]] == [
        f"Store {index}" for index in range(1, MAX_COMPARISON_ROWS + 1)
    ]
    assert 'caption="The first 50 of 55 records."' in output.lpml


def test_a_table_shows_10_columns_and_refuses_11() -> None:
    assert MAX_COMPARISON_COLUMNS == 10 == len(FIELDS) - 1

    def table(columns: int) -> str:
        fields = "".join(
            f'<data-field path="{field}" label="{field.title()}" />' for field in FIELDS[:columns]
        )
        return f'<ui-comparison source="{{$/stores}}" label-path="name">{fields}</ui-comparison>'

    output = _report(_body(table(MAX_COMPARISON_COLUMNS)))
    assert [column["label"] for column in _shown(output)["columns"]] == [
        field.title() for field in FIELDS[:MAX_COMPARISON_COLUMNS]
    ]
    refused = _refused(_body(table(MAX_COMPARISON_COLUMNS + 1)))
    assert refused.stage == "body"
    assert "a table shows at most 10 columns, not 11" in str(refused)


def test_a_metric_group_shows_12_items_and_refuses_13() -> None:
    def group(items: int) -> str:
        declared = "".join(
            f'<data-item label="Store {index + 1}" path="/stores/{index}/sales" />'
            for index in range(items)
        )
        return f"<ui-metric-group>{declared}</ui-metric-group>"

    output = _report(_body(group(MAX_METRIC_ITEMS)), _request(stores=MAX_METRIC_ITEMS + 1))
    assert len(_rows(_shown(output))) == MAX_METRIC_ITEMS
    refused = _refused(_body(group(MAX_METRIC_ITEMS + 1)), _request(stores=MAX_METRIC_ITEMS + 1))
    assert refused.stage == "body"
    assert "a metric group shows at most 12 items, not 13" in str(refused)


def test_the_report_prompt_states_the_capacities_and_no_section_count() -> None:
    prompt = report_developer_prompt()
    assert "Write as many sections as the content needs, from one." in prompt
    assert (
        f"One component shows at most {MAX_COMPARISON_ROWS} table rows, "
        f"{MAX_BAR_ROWS} bar-chart rows" in prompt
    )
    assert f"and {MAX_METRIC_ITEMS} metric items" in prompt
    assert f"(1-{MAX_COMPARISON_COLUMNS})" in prompt and f"(1-{MAX_METRIC_ITEMS})" in prompt


# --- A refusal names the rule, never the data ---------------------------------------------


SECRET = "ZZQX-4471"


def test_a_body_refused_over_the_data_names_the_rule_but_never_echoes_a_value() -> None:
    data = {"codes": [{"name": "North", "code": SECRET}, {"name": "South", "code": SECRET}]}
    content = (
        '<ui-chart source="{$/codes}" kind="bar" label-path="name" series-paths="code" series-labels="Code" '
        'title="Codes" />'
    )
    request = ReportRequest(question="What do the codes say?", locale="en", data=data)
    refused = _refused(_body(content), request)
    assert refused.stage == "body"
    assert 'series field "code" holds text' in str(refused)
    assert SECRET not in str(refused)
    assert refused.run.repair_error is not None and SECRET not in refused.run.repair_error


def test_a_progress_bar_over_its_total_is_refused_without_repeating_either_number() -> None:
    request = ReportRequest(question="How far along is it?", locale="en", data={"done": 98765, "total": 4321})
    refused = _refused(_body('<ui-progress label="Done" value="{$/done}" total="{$/total}" />'), request)
    assert refused.stage == "body" and "a progress bar would look full" in str(refused)
    for number in ("98765", "98,765", "4321", "4,321"):
        assert number not in str(refused)


def test_a_failed_body_validation_names_the_rule_but_never_echoes_a_value() -> None:
    """Schema messages quote the offending value, which can be the Host's data."""
    from littlepress_generation.report.body import report_body_artifact
    from littlepress_generation.surface.models import ValidationIssue, ValidationReport

    output = compile_widget_surface(
        WidgetCompileRequest(
            request=_widget_request({"note": "x"}),
            widget_lpml='<ui-surface><ui-text value="{$/note}" /></ui-surface>',
        ),
        _offline(),
    )
    failed = output.model_copy(
        update={
            "validation_report": ValidationReport(
                status="fail",
                errors=[
                    ValidationIssue(
                        level="error", code="catalog_schema_error",
                        message="'ZZQX-4471' is not of type 'number'", path="/a2ui/messages/0",
                    ),
                    ValidationIssue(
                        level="error", code="text_budget_exceeded",
                        message="Surface data model carries 9 characters, over the 8 budget.",
                        path="/a2ui/messages/0/createSurface/dataModel",
                    ),
                ],
            )
        }
    )
    with pytest.raises(ValueError) as refused:
        report_body_artifact(failed, report_id="report.test")
    message = str(refused.value)
    assert "ZZQX" not in message
    assert "catalog_schema_error at /a2ui/messages/0" in message
    assert "over the 8 budget" in message


# --- The component and text budgets: none for the Report, 100 and 8,000 for the Widget -----
#
# Every markup node compiles to at most one component here, so the node limit refuses a
# body before the budget could. The budget is checked on its own by compiling under a
# looser node limit and validating the result.


def _counted_components(bundle: dict[str, Any]) -> int:
    components = bundle["messages"][0]["createSurface"]["components"]
    return sum(1 for item in components if not is_layout_container(item.get("component")))


def _bundle_with_components(count: int) -> dict[str, Any]:
    # Each text is one component, every 50 texts add one column, and the root is one more.
    texts = next(t for t in range(count, 0, -1) if t + 1 + -(-t // 50) == count)
    loose = WidgetCompileLimits(max_nodes=400)
    bundle = compile_widget(_widget_request({}), _widget_body(texts), "test", limits=loose)
    assert _counted_components(bundle) == count
    return bundle


def _budget_errors(bundle: dict[str, Any], **kwargs: Any) -> list[str]:
    report = validate_a2ui(bundle, **kwargs)
    return [issue.message for issue in report.errors if issue.code == "component_budget_exceeded"]


def test_the_report_has_no_component_or_text_budget() -> None:
    budget = REPORT_COMPILE_LIMITS.budget()
    assert budget == {"maxComponents": None, "maxTextChars": None}
    report = validate_a2ui(_bundle_with_components(300), budget=budget)
    assert [issue.code for issue in report.errors if issue.code.endswith("_budget_exceeded")] == []


def test_the_widget_component_budget_is_still_100() -> None:
    assert SURFACE_BUDGETS["chat_widget"] == {"maxComponents": 100, "maxTextChars": 8_000}
    assert WIDGET_COMPILE_LIMITS.budget() == SURFACE_BUDGETS["chat_widget"]
    assert _budget_errors(_bundle_with_components(100)) == []
    assert _budget_errors(_bundle_with_components(101)) == [
        "Surface uses 101 components, over the 100 budget for chat_widget."
    ]


# --- The Widget keeps its own limits ------------------------------------------------------


def test_a_widget_still_takes_100_nodes_and_refuses_101() -> None:
    assert WIDGET_COMPILE_LIMITS.max_nodes == 100
    # 97 texts in two columns under the root: 100 nodes.
    compile_widget(_widget_request({}), _widget_body(97), "test")
    with pytest.raises(ValueError, match="exceeds the node limit"):
        compile_widget(_widget_request({}), _widget_body(98), "test")


def test_a_widget_still_parses_30000_bytes_and_refuses_one_more() -> None:
    assert WIDGET_COMPILE_LIMITS.max_bytes == 30_000

    def body(size: int) -> str:
        shell = '<ui-surface><ui-text value="" /></ui-surface>'
        return shell.replace('""', '"' + "y" * (size - len(shell)) + '"')

    assert len(body(30_000).encode("utf-8")) == 30_000
    compile_widget(_widget_request({}), body(30_000), "test")
    with pytest.raises(ValueError, match="exceeds the byte limit"):
        compile_widget(_widget_request({}), body(30_001), "test")


def _widget_text_status(length: int) -> tuple[str, list[str]]:
    output = compile_widget_surface(
        WidgetCompileRequest(
            request=_widget_request({"note": "x" * length}),
            widget_lpml='<ui-surface><ui-text value="{$/note}" /></ui-surface>',
        ),
        _offline(),
    )
    report = output.validation_report
    errors = [issue.message for issue in report.errors if issue.code == "text_budget_exceeded"]
    return report.status, errors


def test_a_widget_still_shows_8000_characters_of_data() -> None:
    # Only the data the card draws counts (2026-10-10), so the bound note is the whole sum.
    assert _widget_text_status(8_000)[1] == []
    status, errors = _widget_text_status(8_001)
    assert status == "fail"
    assert errors == ["The card shows 8001 characters of data, over the 8000 budget."]


def _widget_list_status(rows: list[dict[str, str]]) -> list[str]:
    output = compile_widget_surface(
        WidgetCompileRequest(
            request=_widget_request({"rows": rows}),
            widget_lpml=(
                '<ui-surface><ui-result-list source="{$/rows}" id-path="id" title-path="title" '
                'meta-path="meta" /></ui-surface>'
            ),
        ),
        _offline(),
    )
    return [issue.message for issue in output.validation_report.errors]


def test_a_result_list_counts_only_the_fields_its_rows_show() -> None:
    # 50 rows whose notes hold 10,000 characters the rows never draw.
    rows = [{"id": f"r{index}", "title": "t", "meta": "m", "notes": "n" * 200} for index in range(50)]
    assert _widget_list_status(rows) == []
    # 50 titles of 161 characters are drawn: 8,050 plus 50 for the meta lines.
    shown = [{"id": f"r{index}", "title": "t" * 161, "meta": "m"} for index in range(50)]
    assert _widget_list_status(shown) == ["The card shows 8100 characters of data, over the 8000 budget."]


# --- Output tokens, timeouts and the repair ----------------------------------------------


def test_report_settings_allow_more_tokens_and_time_than_widget() -> None:
    widget = InferenceSettings.model_construct()
    report = report_settings(widget)
    assert (report.max_output_tokens, report.timeout_seconds) == (48_000, 600)
    assert (widget.max_output_tokens, widget.timeout_seconds) == (6000, 120)


def test_the_repair_sees_the_whole_answer_and_every_error() -> None:
    answer = "a" * 300_000 + "Z"
    error = "\n".join(f"section {index}: a check with a long hint " + "x" * 200 for index in range(40)) + "\nLAST"
    prompt = report_repair_prompt(_request(), ["check"], answer, error)
    assert prompt.endswith("\n" + answer)
    assert len(error) > 8_000 and error in prompt
