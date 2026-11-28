"""Reading the Host's own JSON into a report (report input design, sections 4.1 and 5.1).

Every test goes through ``create_report`` with a fake client that returns a prepared body,
so the values are read, checked and compiled the way a model's answer is. No model is
called. A body the checks refuse is answered twice (first try and repair), so a refusal
surfaces as ``ReportGenerationError`` with the reason the repair was given.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.json_pointer import MISSING, resolve_pointer
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.models import ReportOutput, ReportRequest
from littlepress_generation.report.projection import _text_misorders, _writes_a_number, tool_call_pointers
from littlepress_generation.report.workflow import ReportGenerationError, create_report

SETTINGS = InferenceSettings(_env_file=None).model_copy(update={"provider": "gemini"})  # type: ignore[call-arg]


class FakeClient:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.calls = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.calls += 1
        text = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        return ProviderTextResult(text=text, run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))


def _request(data: Any, locale: str = "en", **fields: Any) -> ReportRequest:
    return ReportRequest.model_validate({"question": "How did sales go?", "locale": locale, "data": data, **fields})


def _body(*components: str, title: str = "Sales report") -> str:
    return (
        f'<ui-surface title="{title}"><ui-column><ui-title id="summary" value="Summary" role="title" />'
        '<ui-text value="Sales moved this week." />' + "".join(components) + "</ui-column></ui-surface>"
    )


def _run(data: Any, *components: str, locale: str = "en") -> ReportOutput:
    output = create_report(_request(data, locale), SETTINGS, client=FakeClient(_body(*components)))
    assert isinstance(output, ReportOutput)
    return output


def _refused(data: Any, *components: str) -> str:
    with pytest.raises(ReportGenerationError) as failed:
        create_report(_request(data), SETTINGS, client=FakeClient(_body(*components)))
    return failed.value.run.repair_error or ""


def _views(output: ReportOutput) -> dict[str, Any]:
    views: dict[str, Any] = output.data["views"]
    return views


# --- Two calculations from two places -------------------------------------------------


def test_the_same_comparison_from_two_shapes_gives_the_same_result() -> None:
    """Decision 13.1: the program reads two paths and needs no knowledge of the shape."""
    apart = _run(
        {"this_week": {"sales": 120000}, "last_week": {"sales": 100000}},
        '<ui-metric-group><data-item label="Change" op="difference" current="/this_week/sales" baseline="/last_week/sales" />'
        '<data-item label="Change rate" op="change_rate" current="/this_week/sales" baseline="/last_week/sales" /></ui-metric-group>',
    )
    listed = _run(
        {"weekly": [{"week": "W38", "sales": 100000}, {"week": "W39", "sales": 120000}]},
        '<ui-metric-group><data-item label="Change" op="difference" current="/weekly/1/sales" baseline="/weekly/0/sales" />'
        '<data-item label="Change rate" op="change_rate" current="/weekly/1/sales" baseline="/weekly/0/sales" /></ui-metric-group>',
    )
    for output in (apart, listed):
        items = _views(output)["s1_1"]["items"]
        assert [item["value"] for item in items] == ["+20,000", "+20.0%"]
        rate = output.calculations[1]
        assert rate.result == pytest.approx(0.2) and rate.operation == "change_rate"
    assert apart.calculations[0].current_path == "/this_week/sales"
    assert listed.calculations[0].baseline_path == "/weekly/0/sales"


@pytest.mark.parametrize(
    ("current", "baseline", "shown", "reason"),
    [
        (5, 0, "Not provided", "baseline is 0 or less"),
        (5, -2, "Not provided", "baseline is 0 or less"),
        (None, 4, "Not provided", "missing"),
    ],
)
def test_a_change_rate_that_has_no_meaning_is_not_provided_never_zero(
    current: Any, baseline: Any, shown: str, reason: str
) -> None:
    output = _run(
        {"now": current, "before": baseline},
        '<ui-metric-group><data-item label="Rate" op="change_rate" current="/now" baseline="/before" />'
        '<data-item label="Gap" op="difference" current="/now" baseline="/before" /></ui-metric-group>',
    )
    rate, gap = output.calculations
    assert _views(output)["s1_1"]["items"][0]["value"] == shown
    assert rate.result is None and reason in (rate.unavailable or "")
    # A difference needs no base: it is worked out whenever both values are numbers.
    if current is not None:
        assert gap.result == current - baseline


def test_a_negative_current_value_still_has_a_difference() -> None:
    output = _run(
        {"now": -620, "before": 300},
        '<ui-metric-group><data-item label="Gap" op="difference" current="/now" baseline="/before" /></ui-metric-group>',
    )
    assert _views(output)["s1_1"]["items"][0]["value"] == "-920"


def test_a_change_between_ratios_shows_percentage_points_and_percents_show_as_written() -> None:
    output = _run(
        {"ratio": {"now": 0.18, "before": 0.15}, "percent": {"now": 18, "before": 15}},
        '<ui-metric-group><data-item label="Margin" op="difference" current="/ratio/now" baseline="/ratio/before" format="points" />'
        '<data-item label="Margin pct" op="difference" current="/percent/now" baseline="/percent/before" /></ui-metric-group>',
    )
    items = _views(output)["s1_1"]["items"]
    # 0.18 - 0.15 is 0.03 as a ratio: 3 points, never 0.03 points or 300.
    assert items[0]["value"] == "+3.0 pp"
    assert items[1]["value"] == "+3"
    assert output.calculations[0].result == pytest.approx(0.03)


def test_points_are_only_for_a_difference() -> None:
    reason = _refused(
        {"now": 0.18, "before": 0.15},
        '<ui-metric-group><data-item label="Rate" op="change_rate" current="/now" baseline="/before" format="points" /></ui-metric-group>',
    )
    assert 'format="points"' in reason


def test_inputs_are_not_rounded_before_the_rate_is_worked_out() -> None:
    output = _run(
        {"now": 1.049, "before": 1.0},
        '<ui-metric-group><data-item label="Rate" op="change_rate" current="/now" baseline="/before" /></ui-metric-group>',
    )
    # 4.9%, not the 0.0% rounding the inputs to one decimal (1.0 and 1.0) would give.
    assert _views(output)["s1_1"]["items"][0]["value"] == "+4.9%"


@pytest.mark.parametrize(
    ("value", "reason"),
    [("120", "numbers written as text"), ("pending", "a calculation reads two numbers"), (True, "a calculation reads two numbers")],
)
def test_a_calculation_refuses_a_value_that_is_not_a_number(value: Any, reason: str) -> None:
    refused = _refused(
        {"now": value, "before": 100},
        '<ui-metric-group><data-item label="Rate" op="change_rate" current="/now" baseline="/before" /></ui-metric-group>',
    )
    assert reason in refused


def test_only_difference_and_change_rate_are_worked_out_and_the_rest_goes_to_a_sentence() -> None:
    reason = _refused(
        {"a": 1, "b": 2},
        '<ui-metric-group><data-item label="Sum" op="sum" current="/a" baseline="/b" /></ui-metric-group>',
    )
    assert "only difference and change_rate" in reason
    assert "state it in a sentence" in reason


def test_a_pointer_written_as_a_binding_is_read_as_the_pointer_it_holds() -> None:
    """The experiment of 2026-10-10 saw current="{$/...}"; read it as meant instead of a repair."""
    data = {"this_week": {"sales": 120000}, "last_week": {"sales": 100000}, "rows": STORES}
    output = _run(
        data,
        '<ui-metric-group><data-item label="Change" op="change_rate" current="{$/this_week/sales}" baseline="{$/last_week/sales}" />'
        '<data-item label="Sales" path="{$/this_week/sales}" /></ui-metric-group>',
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="{$/sales}" label="Sales" previous="{$/sales_last_week}" />'
        '<data-field op="difference" current="{$/sales}" baseline="{$/sales_last_week}" label="Change" /></ui-comparison>',
    )
    views = _views(output)
    assert [item["value"] for item in views["s1_1"]["items"]] == ["+20.0%", 120000]
    assert views["s1_2"]["rows"][0]["cells"][0] == {"value": STORES[0]["sales"], "previous": STORES[0]["sales_last_week"]}
    assert output.calculations[0].current_path == "/this_week/sales"


# --- Numbers written as text --------------------------------------------------------------


@pytest.mark.parametrize(
    ("values", "misorders"),
    [
        (["HK$9,800", "HK$12,500"], True),
        (["USD 1,200", "USD 950"], True),
        (["¥96,300", "¥128,450"], True),
        (["１２.５％", "９.１％"], True),
        (["(1,234)", "(234)"], False),  # -1234 and -234: text and size agree
        (["Q1", "Q2", "Q3"], False),
        (["2024年", "2025年"], False),
        (["3M", "5G套餐", "1号店"], False),
        (["North", "South"], False),
        (["N/A", "¥96,300"], False),
    ],
)
def test_a_sort_is_refused_only_when_text_would_order_the_numbers_it_writes_differently(
    values: list[str], misorders: bool
) -> None:
    """Review, 2026-10-10: a currency code before the number was missed, and names such as
    "3M" or "1号店" were refused although sorting them as text orders them the same."""
    assert _text_misorders(values) is misorders


@pytest.mark.parametrize(("value", "writes"), [("HK$12,500", True), ("USD 950", True), ("１２", True), ("pending", False), (128450, False)])
def test_a_calculation_refuses_text_with_a_number_in_it(value: Any, writes: bool) -> None:
    assert _writes_a_number(value) is writes


def test_numbers_written_as_text_are_refused_where_they_would_mislead_and_shown_where_they_would_not() -> None:
    """A sort would order the text ("¥96,300" before "¥128,450"), and a change would read "not
    provided" although the data has both numbers (experiment of 2026-10-10)."""
    stores = [
        {"name": "Nanjing Road", "sales": "¥128,450", "last": "¥119,800"},
        {"name": "Lujiazui", "sales": "¥96,300", "last": "¥101,250"},
    ]
    data = {"stores": stores, "total": {"now": "¥224,750", "before": 221050}}
    sorted_table = '<ui-comparison source="{$/stores}" label-path="name"><data-sort path="sales" /><data-field path="sales" label="Sales" /></ui-comparison>'
    assert "holds numbers written as text" in _refused(data, sorted_table)
    change_column = (
        '<ui-comparison source="{$/stores}" label-path="name"><data-field path="sales" label="Sales" />'
        '<data-field op="change_rate" current="sales" baseline="last" label="Change" /></ui-comparison>'
    )
    assert "holds numbers written as text" in _refused(data, change_column)
    change_item = '<ui-metric-group><data-item label="Change" op="difference" current="/total/now" baseline="/total/before" /></ui-metric-group>'
    assert "holds numbers written as text" in _refused(data, change_item)
    assert "¥" not in _refused(data, change_item)
    # Shown as they are, or sorted by a name, the texts mislead no one.
    output = _run(
        data,
        '<ui-comparison source="{$/stores}" label-path="name"><data-sort path="name" order="asc" /><data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert [row["cells"][0]["value"] for row in _views(output)["s1_1"]["rows"]] == ["¥96,300", "¥128,450"]
    # A word where a number is needed is not a number written as text: the cell is not provided.
    words = {"stores": [{"name": "North", "sales": "pending", "last": 100}]}
    change = '<ui-comparison source="{$/stores}" label-path="name"><data-field op="change_rate" current="sales" baseline="last" label="Change" /></ui-comparison>'
    assert _views(_run(words, change))["s1_1"]["rows"][0]["cells"][0]["value"] == "Not provided"
    hk = {"stores": [{"name": "North", "sales": "HK$12,500", "last": "HK$9,800"}, {"name": "South", "sales": "HK$9,800", "last": "HK$1"}]}
    assert "holds numbers written as text" in _refused(hk, change.replace("{$/stores}", "{$/stores}"))
    sort = '<ui-comparison source="{$/stores}" label-path="name"><data-sort path="sales" /><data-field path="sales" label="Sales" /></ui-comparison>'
    assert "holds numbers written as text" in _refused(hk, sort)


# --- Tool calls named by their tool -----------------------------------------------------------
#
# Decided 2026-10-10: on six long requests (9-19 tool calls each) the model miscounted which
# call held a value in 30 of 30 misses, and the repair could not fix it. A report names a call
# by its tool; positions handed out keep the call's number.

CALLS = [
    {"tool": "get_sales", "arguments": {"week": "W40"}, "result": {"total": {"sales": 120000, "last_week": 100000},
                                                                  "rows": [{"name": "North", "sales": 58200}, {"name": "East", "sales": 46900}]}},
    {"tool": "get_costs", "arguments": {}, "result": {"total": {"cost": 45000}, "rows": [{"name": "North", "cost": 20000}, {"name": "East", "cost": 25000}]}},
]


def test_a_tool_call_is_named_by_its_tool_and_positions_handed_out_keep_its_number() -> None:
    output = _run(
        CALLS,
        '<ui-stat label="Cost" value="{$/get_costs/result/total/cost}" />',
        '<ui-metric-group><data-item label="Change" op="change_rate" current="/get_sales/result/total/sales" '
        'baseline="/get_sales/result/total/last_week" /></ui-metric-group>',
        '<ui-comparison source="{$/get_costs/result/rows}" label-path="name"><data-field path="cost" label="Cost" /></ui-comparison>',
        '<ui-chart kind="bar" title="Sales" series-paths="sales" series-labels="Sales">'
        '<data-row path="/get_sales/result/rows/0" label="North" /></ui-chart>',
    )
    views = _views(output)
    assert views["s1_1"] == 45000
    assert views["s1_2"]["items"][0]["value"] == "+20.0%"
    assert [row["cells"][0]["value"] for row in views["s1_3"]["rows"]] == [20000, 25000]
    paths = {read.path for read in output.reads}
    assert {"/1/result/total/cost", "/1/result/rows/0/cost", "/0/result/rows/0/sales"} <= paths
    assert not any(path.startswith("/get_") for path in paths)
    assert (output.calculations[0].current_path, output.calculations[0].baseline_path) == (
        "/0/result/total/sales",
        "/0/result/total/last_week",
    )


TWICE = [*CALLS, {"tool": "get_costs", "arguments": {"week": "W39"}, "result": {"total": {"cost": 40000}}}]


def test_a_tool_called_twice_is_counted_and_the_refusal_says_what_to_write() -> None:
    """Live run, 2026-10-13: "point at one call by its number" was read as /tool/<n>/result
    and a repair kept the name, so the refusal names the replacements and says the name goes."""
    refused = _refused(TWICE, '<ui-stat label="Cost" value="{$/get_costs/result/total/cost}" />')
    assert (
        '"/get_costs/result/total/cost" names the tool "get_costs", which was called 2 times. Replace "/get_costs" '
        "with the number of the call you mean, as the list of tool calls in the request shows: "
        "/1/result/total/cost or /2/result/total/cost. A pointer to a tool called more than once never contains "
        "the tool's name."
    ) in refused
    assert "45000" not in refused and "40000" not in refused and "W39" not in refused
    assert _views(_run(TWICE, '<ui-stat label="Cost" value="{$/2/result/total/cost}" />'))["s1_1"] == 40000


def test_a_tool_name_with_a_count_after_it_is_refused_with_the_numbers_to_write() -> None:
    """Terra and DeepSeek wrote /get_channel_metrics/0/result/channels (2026-10-13). A call has
    no field "0", so the number counts the tool's calls; reading it would guess whether the
    count starts at 0 or 1 and could show another day's numbers, so it goes to the repair."""
    refused = _refused(
        TWICE, '<ui-comparison source="{$/get_costs/0/result/rows}" label-path="name"><data-field path="cost" label="Cost" /></ui-comparison>'
    )
    assert 'source "/get_costs/0/result/rows" names the tool "get_costs"' in refused
    assert 'Replace "/get_costs/0" with the number of the call you mean' in refused
    assert ": /1/result/rows or /2/result/rows." in refused
    # Any number after the name counts, and a pointer to the whole call has no rest.
    negative = _refused(TWICE, '<ui-stat label="Cost" value="{$/get_costs/-1/result/total/cost}" />')
    assert 'Replace "/get_costs/-1"' in negative and ": /1/result/total/cost or /2/result/total/cost." in negative
    whole = _refused(TWICE, '<ui-comparison source="{$/get_costs}" label-path="name"><data-field path="cost" label="Cost" /></ui-comparison>')
    assert 'Replace "/get_costs" with the number of the call you mean' in whole and ": /1 or /2." in whole


def test_a_miscounted_position_says_which_tool_it_reads() -> None:
    """Gemini wrote /3/result for the call at /4 (2026-10-13); the refusal said only "it is an
    object". Naming the tool at that position shows the miscount, without its values."""
    table = '<ui-comparison source="{$/0/result}" label-path="name"><data-field path="cost" label="Cost" /></ui-comparison>'
    refused = _refused(CALLS, table)
    assert "source /0/result must be a list of objects" in refused and "/0 is the get_sales call." in refused
    assert "120000" not in refused and "W40" not in refused
    whole = _refused(CALLS, '<ui-stat label="Cost" value="{$/1/result/total}" />')
    assert "points at a whole object" in whole and "/1 is the get_costs call." in whole
    row = _refused(CALLS, '<ui-chart kind="bar" title="Sales" series-paths="sales" series-labels="Sales"><data-row path="/0/result/rows" label="North" /></ui-chart>')
    assert "must point at an object (one row)" in row and "/0 is the get_sales call." in row
    item = _refused(CALLS, '<ui-metric-group><data-item label="Cost" path="/1/result/total" /></ui-metric-group>')
    assert "points at an object" in item and "/1 is the get_costs call." in item
    calculation = _refused(
        CALLS, '<ui-metric-group><data-item label="Change" op="change_rate" current="/0/result/rows" baseline="/0/result/total/sales" /></ui-metric-group>'
    )
    assert "a calculation reads two numbers" in calculation and "/0 is the get_sales call." in calculation
    # Data that is not a list of tool calls has no tool to name.
    plain = _refused({"stores": {"north": 1}}, '<ui-stat label="Sales" value="{$/stores}" />')
    assert "points at a whole object" in plain and " call." not in plain


def test_a_miscounted_call_is_sent_back_with_where_the_value_is_but_never_the_value() -> None:
    refused = _refused(CALLS, '<ui-stat label="Cost" value="{$/0/result/total/cost}" />')
    assert "/result/total/cost is in {$/get_costs/result/total/cost}: point there instead." in refused
    assert "45000" not in refused and "45,000" not in refused
    rows = _refused(
        CALLS, '<ui-comparison source="{$/0/result/rows}" label-path="name"><data-field path="cost" label="Cost" /></ui-comparison>'
    )
    assert 'Rows with "cost" are in {$/get_costs/result/rows}.' in rows
    unknown = _refused(CALLS, '<ui-stat label="Cost" value="{$/get_cost/result/total/margin}" />')
    assert "The tool calls in data are get_sales, get_costs." in unknown


def test_the_listed_pointer_for_each_call_reads_that_call() -> None:
    """Review, 2026-10-13: a tool named "1" listed as /1/result would read the call at /1. A
    name made of digits or holding a brace is listed by its position; a "/" is escaped."""
    data: list[dict[str, Any]] = [
        {"tool": "1", "result": {"x": "first"}},
        {"tool": "get_{x}", "result": {"x": "second"}},
        {"tool": "sales/daily", "result": {"x": "third"}},
        {"note": "not a call"},
        {"tool": "get_x", "arguments": {}, "result": {"x": "fifth"}},
    ]
    listed = tool_call_pointers(data)
    assert listed == [
        (0, "1", "/0/result"),
        (1, "get_{x}", "/1/result"),
        (2, "sales/daily", "/sales~1daily/result"),
        (4, "get_x", "/get_x/result"),
    ]
    for index, _tool, pointer in listed:
        assert _views(_run(data, f'<ui-stat label="X" value="{{${pointer}/x}}" />'))["s1_1"] == data[index]["result"]["x"]


def test_a_plain_list_with_a_tool_field_is_data_and_its_values_never_reach_an_error() -> None:
    """Only an item with a result is a tool call; a product list's "tool" names are the Host's data."""
    products = [{"tool": "Hammer XL-200 SKU 99812", "price": 30}, {"tool": "Saw Pro 7", "price": 45}]
    refused = _refused(products, '<ui-stat label="Cost" value="{$/0/cost}" />')
    assert "points at nothing" in refused
    assert "Hammer" not in refused and "Saw Pro" not in refused


def test_two_rows_with_one_name_go_back_for_a_label() -> None:
    weeks = [
        {"tool": "get_sales", "arguments": {"week": "W39"}, "result": {"total": {"sales": 132600}}},
        {"tool": "get_sales", "arguments": {"week": "W38"}, "result": {"total": {"sales": 120000}}},
    ]
    table = '<ui-comparison><data-row path="/0/result/total" /><data-row path="/1/result/total" /><data-field path="sales" label="Sales" /></ui-comparison>'
    assert 'two rows are both named "total"; give each <data-row> its own label' in _refused(weeks, table)
    labelled = table.replace('result/total" />', 'result/total" label="This week" />', 1).replace(
        '/1/result/total" />', '/1/result/total" label="Last week" />'
    )
    assert [row["label"] for row in _views(_run(weeks, labelled))["s1_1"]["rows"]] == ["This week", "Last week"]


def test_a_bare_pointer_that_names_a_tool_call_is_read_as_a_binding() -> None:
    """The braces are missing and the pointer names the call: read as meant, not shown as text."""
    output = _run(CALLS, '<ui-stat label="Cost" value="$/get_costs/result/total/cost" />')
    assert _views(output)["s1_1"] == 45000


def test_bindings_where_only_text_fits_go_back_and_a_bound_unit_is_traced() -> None:
    data = {"currency": "USD", "label": "Sales", "this_week": {"sales": 1}, "rows": STORES}
    assert "label is the name readers see" in _refused(
        data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="{$/label}" /></ui-comparison>'
    )
    assert "mixes a binding with text" in _refused(
        data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" unit="{$/currency}/month" /></ui-comparison>'
    )
    # A row path written as a binding is read as the pointer it holds.
    output = _run(data, '<ui-comparison><data-row path="{$/this_week}" label="This week" /><data-field path="sales" label="Sales" /></ui-comparison>')
    assert _views(output)["s1_1"]["rows"][0]["cells"][0]["value"] == 1
    bound = _run(data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" unit="{$/currency}" /></ui-comparison>')
    assert ("/views/s1_1/columns/0/unit", "/currency") in {(read.shown_at, read.path) for read in bound.reads}


def test_thresholds_and_options_compare_exactly_and_an_odd_count_goes_back() -> None:
    """Past 2^53 two ids are the same double, however the markup writes the number, so a
    threshold or option read as a double picks both (review, 2026-10-10)."""
    ids = {"rows": [{"name": "A", "id": 9007199254740993}, {"name": "B", "id": 9007199254740992}]}

    def kept(data: Any, step: str, path: str) -> list[str]:
        table = f'<ui-comparison source="{{$/rows}}" label-path="name">{step}<data-field path="{path}" label="Value" /></ui-comparison>'
        return [row["label"] for row in _views(_run(data, table))["s1_1"]["rows"]]

    for written in ("9007199254740993", "9007199254740993.0", "9.007199254740993e15"):
        assert kept(ids, f'<data-filter path="id" op=">=" value="{written}" />', "id") == ["A"]
        assert kept(ids, f'<data-filter path="id" op="in"><data-option value="{written}" /></data-filter>', "id") == ["A"]
    # A float is compared as JSON writes it: 0.1 is not above 0.1.
    shares = {"rows": [{"name": "A", "share": 0.1}, {"name": "B", "share": 0.2}]}
    assert kept(shares, '<data-filter path="share" op=">" value="0.1" />', "share") == ["B"]
    odd = '<ui-comparison source="{$/rows}" label-path="name"><data-limit count="²" /><data-field path="id" label="Id" /></ui-comparison>'
    assert "needs count, a whole number" in _refused(ids, odd)


def test_a_number_filter_over_numbers_written_as_text_goes_back_instead_of_dropping_rows() -> None:
    """South's "300" may pass "> 100": leaving it out without a word would deliver a table
    that lacks a row and still passed the checks (review, 2026-10-10)."""
    table = (
        '<ui-comparison source="{$/rows}" label-path="name"><data-filter path="sales" op=">" value="100" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>'
    )
    mixed = [{"name": "North", "sales": 200}, {"name": "South", "sales": "300"}, {"name": "West", "sales": 50}]
    refused = _refused({"rows": mixed}, table)
    assert '"sales" is text with a number in 1 of the 3 rows, and no other filter rules them out (the first at /rows/1/sales)' in refused
    assert "300" not in refused  # positions, never the Host's values
    # Text with no digit holds no number and is left out, as null is.
    blank = [{"name": "North", "sales": 200}, {"name": "East", "sales": "N/A"}, {"name": "West", "sales": 50}]
    assert [row["label"] for row in _views(_run({"rows": blank}, table))["s1_1"]["rows"]] == ["North"]


def test_a_row_another_filter_rules_out_needs_no_number_whatever_the_filter_order() -> None:
    """South is inactive, so its "300" can never make it pass: the filters keep North, in either
    order, and nothing goes back (review, 2026-10-10)."""
    rows = [{"name": "North", "active": True, "sales": 200}, {"name": "South", "active": False, "sales": "300"}]
    active = '<data-filter path="active" op="=" value="true" />'
    sales = '<data-filter path="sales" op=">" value="100" />'
    for first, second in ((active, sales), (sales, active)):
        table = f'<ui-comparison source="{{$/rows}}" label-path="name">{first}{second}<data-field path="sales" label="Sales" /></ui-comparison>'
        assert [row["label"] for row in _views(_run({"rows": rows}, table))["s1_1"]["rows"]] == ["North"]


def test_every_bad_step_of_one_component_goes_back_together() -> None:
    table = (
        '<ui-comparison source="{$/rows}" label-path="name"><data-filter path="region" op="like" value="A" />'
        '<data-filter path="area" op="in"><data-option value="x" /></data-filter><data-sort path="sales" order="sideways" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>'
    )
    refused = _refused({"rows": STORES}, table)
    assert 'found path="region" op="like"' in refused
    assert '<data-filter path="area"> names a field no row has' in refused
    assert 'needs path and order "desc" or "asc"' in refused


def test_a_report_states_every_issue_it_finds() -> None:
    """As few limits as possible (decided 2026-10-10): no sample needed a 51st issue
    refused, and the model's output budget already bounds the list (review, 2026-10-10)."""
    issues = "".join(f'<report-issue kind="conflict" message="Conflict {number}." />' for number in range(51))
    markup = _body('<ui-text value="Sales rose." />').replace("<ui-column>", issues + "<ui-column>", 1)
    report = create_report(_request({"x": 1}), SETTINGS, client=FakeClient(markup))
    assert isinstance(report, ReportOutput) and len(report.document.issues) == 51


# --- Every error at once -------------------------------------------------------------------


def test_every_rule_an_answer_breaks_goes_back_in_one_repair() -> None:
    """Decided 2026-10-10: report every error at once. A structure error no longer hides the
    data errors after it, so the one repair can fix both."""
    data = {"stores": [{"name": "North", "sales": "¥128,450"}, {"name": "South", "sales": "¥96,300"}]}
    refused = _refused(
        data,
        '<ui-button label="More" action="more" />',
        '<ui-comparison source="{$/stores}" label-path="name"><data-sort path="sales" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert "a report has no buttons" in refused
    assert "holds numbers written as text" in refused


@pytest.mark.parametrize("extra", ["<ui-column></ui-column>", "<ui-column/>", "<ui-column>The stores did well.</ui-column>"])
def test_an_empty_section_goes_to_the_repair_instead_of_crashing(extra: str) -> None:
    """Every error goes back at once, so the section headings are read before the structure
    is known to be sound; a section with nothing in it must not crash that (review, 2026-10-10)."""
    markup = _body('<ui-text value="Sales rose." />').replace("</ui-surface>", extra + "</ui-surface>")
    with pytest.raises(ReportGenerationError) as failed:
        create_report(_request({"x": 1}), SETTINGS, client=FakeClient(markup))
    assert failed.value.stage == "body"
    assert "section 2: its ui-column must start with <ui-title" in (failed.value.run.repair_error or "")


def test_filters_read_equals_as_in_and_several_filters_keep_the_rows_that_pass_all() -> None:
    rows = [{"name": n, "region": r, "sales": s} for n, r, s in (("North", "A", 5), ("East", "A", 7), ("West", "B", 9))]
    output = _run(
        {"rows": rows},
        '<ui-comparison source="{$/rows}" label-path="name"><data-filter path="region" op="=" value="A" />'
        '<data-filter path="sales" op=">" value="6" /><data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["East"]
    refused = _refused(
        {"rows": rows},
        '<ui-comparison source="{$/rows}" label-path="name"><data-filter path="area" op="like" value="A" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>',
    )
    # A wrong op does not hide that the field is missing: the one repair hears both.
    assert 'found path="area" op="like"' in refused
    assert '<data-filter path="area"> names a field no row has' in refused


# --- Where the rows come from ---------------------------------------------------------


STORES = [
    {"name": "North", "sales": 58200, "sales_last_week": 51000, "email": "north@example.com"},
    {"name": "East", "sales": 46900, "sales_last_week": 44100, "email": "east@example.com"},
    {"name": "West", "sales": 27500, "sales_last_week": 24900, "email": "west@example.com"},
]


def test_a_table_reads_rows_from_a_list_and_only_the_fields_it_shows_reach_the_body() -> None:
    output = _run(
        {"result": {"stores": STORES}},
        '<ui-comparison source="{$/result/stores}" label-path="name">'
        '<data-field path="sales" label="Sales" previous="sales_last_week" />'
        '<data-field op="change_rate" current="sales" baseline="sales_last_week" label="Change" /></ui-comparison>',
    )
    table = _views(output)["s1_1"]
    assert table["columns"] == [{"label": "Sales"}, {"label": "Change"}]
    assert table["rows"][0] == {"label": "North", "cells": [{"value": 58200, "previous": 51000}, {"value": "+14.1%"}]}
    # The emails never leave the request: the body's data holds only what is shown.
    assert "example.com" not in str(output.data) and "example.com" not in str(output.document.body)


def test_rows_can_come_from_an_object_whose_keys_name_them() -> None:
    output = _run(
        {"by_region": {"North": {"sales": 10}, "South": {"sales": 20}}},
        '<ui-comparison source="{$/by_region}"><data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["North", "South"]


def test_rows_can_be_listed_one_object_at_a_time() -> None:
    output = _run(
        {"this_week": {"period": "This week", "sales": 120}, "last_week": {"period": "Last week", "sales": 100}},
        '<ui-comparison label-path="period"><data-row path="/last_week" /><data-row path="/this_week" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>',
    )
    rows = _views(output)["s1_1"]["rows"]
    assert [(row["label"], row["cells"][0]["value"]) for row in rows] == [("Last week", 100), ("This week", 120)]


def test_a_listed_row_is_named_by_its_label_or_its_key_and_one_from_a_list_needs_a_name() -> None:
    """The experiment of 2026-10-10 saw <data-row> tables without label-path twice; the prompt's own
    example (this week and last week) has no field naming the rows."""
    weeks = {"this_week": {"sales": 120}, "last_week": {"sales": 100}}
    output = _run(
        weeks,
        '<ui-comparison><data-row path="/last_week" label="Last week" /><data-row path="/this_week" label="This week" />'
        '<data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["Last week", "This week"]
    quarters = {"by_quarter": {"Q3": {"revenue": 80}, "Q2": {"revenue": 70}}}
    output = _run(
        quarters,
        '<ui-chart kind="bar" title="Revenue" series-paths="revenue" series-labels="Revenue">'
        '<data-row path="/by_quarter/Q2" /><data-row path="/by_quarter/Q3" /></ui-chart>',
    )
    assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["Q2", "Q3"]
    listed = '<ui-comparison><data-row path="/rows/0" /><data-row path="/rows/1" /><data-field path="sales" label="Sales" /></ui-comparison>'
    assert "or give each <data-row> a label" in _refused({"rows": STORES}, listed)
    # Every row needs a name, not only the first.
    mixed = '<ui-comparison><data-row path="/by_quarter/Q2" /><data-row path="/rows/0" /><data-field path="sales" label="Sales" /></ui-comparison>'
    assert "or give each <data-row> a label" in _refused({**quarters, "rows": STORES}, mixed)


@pytest.mark.parametrize(
    ("data", "component", "reason"),
    [
        ({"stores": 5}, '<ui-comparison source="{$/stores}" label-path="name"><data-field path="sales" label="S" /></ui-comparison>', "must be a list of objects"),
        ({"stores": []}, '<ui-comparison source="{$/stores}" label-path="name"><data-field path="sales" label="S" /></ui-comparison>', "empty list"),
        ({"stores": STORES}, '<ui-comparison source="{$/shops}" label-path="name"><data-field path="sales" label="S" /></ui-comparison>', "must be a list of objects"),
        ({"stores": STORES, "x": {"a": 1}}, '<ui-comparison source="{$/stores}" label-path="name"><data-row path="/x" /><data-field path="sales" label="S" /></ui-comparison>', "not both"),
        ({"stores": STORES}, '<ui-comparison source="{$/stores}" label-path="name"><data-field path="revenue" label="R" /></ui-comparison>', 'no row has a field "revenue"'),
    ],
)
def test_a_row_source_or_field_that_does_not_fit_is_named_for_the_repair(data: Any, component: str, reason: str) -> None:
    assert reason in _refused(data, component)


def test_a_missing_or_null_value_is_not_provided_while_zero_and_negatives_stay() -> None:
    rows = [{"name": "A", "v": 0}, {"name": "B", "v": None}, {"name": "C"}, {"name": "D", "v": -3}]
    output = _run(
        {"rows": rows},
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="v" label="Value" /></ui-comparison>',
        locale="zh-CN",
    )
    cells = [row["cells"][0]["value"] for row in _views(output)["s1_1"]["rows"]]
    assert cells == [0, "未提供", "未提供", -3]


# --- Filter, sort and the first N -------------------------------------------------------


CHANNELS: list[dict[str, Any]] = [
    {"channel": f"C{index:03d}", "revenue": (index * 37) % 1000, "visits": index} for index in range(200)
]


def test_the_top_five_of_two_hundred_are_sorted_first_and_keep_their_values() -> None:
    output = _run(
        {"channels": CHANNELS},
        '<ui-comparison source="{$/channels}" label-path="channel" caption="Top 5 by revenue.">'
        '<data-sort path="revenue" order="desc" /><data-limit count="5" />'
        '<data-field path="revenue" label="Revenue" /></ui-comparison>',
    )
    rows = _views(output)["s1_1"]["rows"]
    expected = sorted(CHANNELS, key=lambda row: -row["revenue"])[:5]
    assert [(row["label"], row["cells"][0]["value"]) for row in rows] == [(row["channel"], row["revenue"]) for row in expected]


def test_equal_values_keep_the_hosts_order_and_rows_without_a_value_go_last() -> None:
    rows = [{"n": "a", "v": 2}, {"n": "b", "v": None}, {"n": "c", "v": 5}, {"n": "d", "v": 2}]
    for order, expected in (("desc", ["c", "a", "d", "b"]), ("asc", ["a", "d", "c", "b"])):
        output = _run(
            {"rows": rows},
            f'<ui-comparison source="{{$/rows}}" label-path="n"><data-sort path="v" order="{order}" />'
            '<data-field path="v" label="V" /></ui-comparison>',
        )
        assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == expected


def test_a_filter_that_leaves_fewer_than_n_rows_shows_what_is_left_without_padding() -> None:
    output = _run(
        {"channels": CHANNELS},
        '<ui-comparison source="{$/channels}" label-path="channel">'
        '<data-filter path="visits" op="&lt;" value="3" /><data-sort path="revenue" /><data-limit count="5" />'
        '<data-field path="revenue" label="Revenue" /></ui-comparison>',
    )
    assert len(_views(output)["s1_1"]["rows"]) == 3


def test_filter_values_match_their_own_kind() -> None:
    rows = [{"n": "a", "code": "1"}, {"n": "b", "code": 1}, {"n": "c", "code": True}, {"n": "d", "code": "x"}]
    output = _run(
        {"rows": rows},
        '<ui-comparison source="{$/rows}" label-path="n"><data-filter path="code" op="in"><data-option value="1" /></data-filter>'
        '<data-field path="code" label="Code" /></ui-comparison>',
    )
    # The string "1" and the number 1 both read as written "1"; true never equals 1.
    assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["a", "b"]


def test_a_list_longer_than_the_table_is_refused_never_cut_in_silence() -> None:
    reason = _refused(
        {"channels": CHANNELS},
        '<ui-comparison source="{$/channels}" label-path="channel"><data-field path="revenue" label="Revenue" /></ui-comparison>',
    )
    assert "200 rows and a table shows at most 50" in reason and "data-limit" in reason


def test_a_highlight_marks_read_values_by_path_and_calculated_ones_by_label() -> None:
    output = _run(
        {"stores": STORES},
        '<ui-comparison source="{$/stores}" label-path="name">'
        '<data-field path="sales" label="Sales" /><data-field op="change_rate" current="sales" baseline="sales_last_week" label="Change" />'
        '<data-highlight label="Change" op="&gt;" value="10" /></ui-comparison>',
    )
    marked = [[bool(cell.get("highlight")) for cell in row["cells"]] for row in _views(output)["s1_1"]["rows"]]
    # North +14.1% and West +10.4% pass 10 (percent); East +6.3% does not; Sales is never marked.
    assert marked == [[False, True], [False, False], [False, True]]


# --- Charts -------------------------------------------------------------------------------


def test_a_chart_leaves_out_rows_missing_a_series_value_and_names_them() -> None:
    months = [{"m": "Jan", "v": 3}, {"m": "Feb", "v": None}, {"m": "Mar", "v": 5}]
    for locale, sentence in (("en", "Missing data for Feb; not shown."), ("zh-CN", "Feb 缺少数据，未画出。")):
        output = _run(
            {"months": months},
            '<ui-chart kind="line" source="{$/months}" label-path="m" series-paths="v" series-labels="Visits" title="Visits" caption="Per month." />',
            locale=locale,
        )
        assert [row["label"] for row in _views(output)["s1_1"]["rows"]] == ["Jan", "Mar"]
        assert sentence in output.lpml


@pytest.mark.parametrize(("kind", "rows", "most"), [("pie", 7, 6), ("line", 32, 31), ("radial", 5, 4), ("scatter", 25, 24)])
def test_a_chart_past_what_its_kind_draws_goes_back_with_the_body_errors(kind: str, rows: int, most: int) -> None:
    """Found with the other body errors, so the one repair hears it, not after the repair at compile time."""
    data = {"rows": [{"name": f"Store {index}", "sales": 100 + index, "cost": 50 + index} for index in range(rows)]}
    series = "sales,cost" if kind == "scatter" else "sales"
    refused = _refused(
        data,
        f'<ui-chart kind="{kind}" title="Sales" source="{{$/rows}}" label-path="name" series-paths="{series}" series-labels="{series.title()}" />',
    )
    assert f"{rows} rows and a {kind} chart draws at most {most}" in refused


def test_a_chart_over_text_or_with_nothing_to_draw_is_refused() -> None:
    assert "a chart draws number fields only" in _refused(
        {"rows": [{"m": "a", "v": "x"}, {"m": "b", "v": 2}]},
        '<ui-chart kind="bar" source="{$/rows}" label-path="m" series-paths="v" series-labels="V" title="T" />',
    )
    assert "nothing could be drawn" in _refused(
        {"rows": [{"m": "a", "v": None}, {"m": "b"}]},
        '<ui-chart kind="bar" source="{$/rows}" label-path="m" series-paths="v" series-labels="V" title="T" />',
    )


# --- Single values and bindings -------------------------------------------------------------


def test_a_bound_value_is_copied_and_a_null_reads_not_provided() -> None:
    output = _run(
        {"total": {"sales": 132600, "note": None}},
        '<ui-stat label="Sales" value="{$/total/sales}" unit="CNY" /><ui-caption value="{$/total/note}" />',
    )
    assert _views(output)["s1_1"] == 132600 and _views(output)["s1_2"] == "Not provided"


def test_a_stat_shows_a_ratio_as_a_percent_and_a_format_on_a_calculated_stat_reaches_its_value() -> None:
    """The experiment of 2026-10-10 saw format on ui-stat twice; the compiler has no such attribute."""
    data = {"margin": {"now": 0.125, "before": 0.11}}
    output = _run(
        data,
        '<ui-stat label="Margin" value="{$/margin/now}" format="percent" />',
        '<ui-stat label="Margin change" format="points"><data-item op="difference" current="/margin/now" baseline="/margin/before" /></ui-stat>',
    )
    assert _views(output)["s1_1"] == "12.5%"
    assert _views(output)["s1_2"] == "+1.5 pp"
    assert 'format="' not in output.lpml
    assert 'only format="percent"' in _refused(data, '<ui-stat label="Margin" value="{$/margin/now}" format="currency" />')


def test_a_column_unit_longer_than_a_table_shows_goes_back_with_the_body_errors() -> None:
    """The catalog takes a column unit of at most 16 characters; found at compile time, the
    error came after the repair had fixed the body (2026-10-10). The message gives the length,
    never the unit, which may come from the data."""
    data = {"unit": "thousands of jobs", "rows": STORES}
    refused = _refused(
        data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Jobs" unit="{$/unit}" /></ui-comparison>'
    )
    assert "column 1: its unit is 17 characters and a table shows at most 16" in refused
    assert "thousands of jobs" not in refused
    _run(data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Jobs" unit="k jobs" /></ui-comparison>')


def test_a_column_unit_may_point_at_the_text_naming_it() -> None:
    data = {"currency": "USD", "rows": STORES}
    output = _run(
        data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" unit="{$/currency}" /></ui-comparison>'
    )
    assert _views(output)["s1_1"]["columns"] == [{"label": "Sales", "unit": "USD"}]
    refused = _refused(
        data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" unit="{$/missing}" /></ui-comparison>'
    )
    assert 'unit="{$/missing}" points at no text in the request' in refused


@pytest.mark.parametrize(
    ("component", "reason"),
    [
        ('<ui-stat label="S" value="{$/total}" />', "points at a whole object"),
        ('<ui-stat label="S" value="{$/missing}" />', "points at nothing"),
        ('<ui-stat label="S" value="{$/total/sales}"><data-item op="difference" current="/total/sales" baseline="/total/sales" /></ui-stat>', "not both"),
        ('<ui-text value="x" /><data-field path="sales" label="S" />', "belongs inside"),
    ],
)
def test_bindings_and_declarations_that_do_not_fit_are_named(component: str, reason: str) -> None:
    assert reason in _refused({"total": {"sales": 1}}, component)


def test_view_ids_follow_the_section_and_position_so_streamed_sections_keep_them() -> None:
    body = (
        '<ui-surface title="Two values, two sections"><ui-column><ui-title id="a" value="A" role="title" /><ui-text value="One." />'
        '<ui-stat label="X" value="{$/x}" /></ui-column>'
        '<ui-column><ui-title id="b" value="B" role="title" /><ui-stat label="Y" value="{$/y}" />'
        '<ui-stat label="X again" value="{$/x}" /></ui-column></ui-surface>'
    )
    output = create_report(_request({"x": 1, "y": 2}), SETTINGS, client=FakeClient(body))
    assert isinstance(output, ReportOutput)
    assert output.data["views"] == {"s1_1": 1, "s2_1": 2, "s2_2": 1}


def test_every_value_shown_records_where_it_was_read_from_the_request() -> None:
    """Design 5, item 7: the paths a report used are kept with the output, not in the body."""
    output = _run(
        {"result": {"stores": STORES}},
        '<ui-comparison source="{$/result/stores}" label-path="name">'
        '<data-sort path="sales" order="asc" /><data-limit count="1" />'
        '<data-field path="sales" label="Sales" previous="sales_last_week" /></ui-comparison>',
    )
    assert [(read.shown_at, read.path) for read in output.reads] == [
        ("/views/s1_1/rows/0/cells/0/value", "/result/stores/2/sales"),
        ("/views/s1_1/rows/0/cells/0/previous", "/result/stores/2/sales_last_week"),
    ]
    assert "reads" not in output.document.model_dump(mode="json")


# --- Values that are not one value, and names readers see ---------------------------------


NESTED = [
    {"name": {"en": "North", "zh": "北区"}, "price": {"amount": 12, "currency": "SGD"}, "sales": 120},
    {"name": {"en": "South", "zh": "南区"}, "price": {"amount": 9, "currency": "SGD"}, "sales": 90},
]


def test_a_field_holding_an_object_goes_to_the_repair_instead_of_reading_not_provided() -> None:
    """Tool results nest objects; pointing a column at one is a wrong path, not a missing value."""
    reason = _refused(
        {"rows": NESTED},
        '<ui-comparison source="{$/rows}" label-path="/name/en"><data-field path="price" label="Price" /></ui-comparison>',
    )
    assert 'field "price" holds an object, not one value' in reason and "SGD" not in reason
    output = _run(
        {"rows": NESTED},
        '<ui-comparison source="{$/rows}" label-path="/name/en"><data-field path="/price/amount" label="Price" /></ui-comparison>',
    )
    rows = _views(output)["s1_1"]["rows"]
    assert [(row["label"], row["cells"][0]["value"]) for row in rows] == [("North", 12), ("South", 9)]


def test_a_label_path_holding_an_object_goes_to_the_repair_instead_of_showing_its_text() -> None:
    reason = _refused(
        {"rows": NESTED},
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" /></ui-comparison>',
    )
    assert 'label-path "name" holds an object' in reason and "北区" not in reason


def test_a_typo_in_previous_goes_to_the_repair() -> None:
    reason = _refused(
        {"rows": STORES},
        '<ui-comparison source="{$/rows}" label-path="name">'
        '<data-field path="sales" label="Sales" previous="sales_lastweek" /></ui-comparison>',
    )
    assert 'no row has a field "sales_lastweek"' in reason


@pytest.mark.parametrize(
    "component",
    [
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" /></ui-comparison>',
        '<ui-metric-group><data-item path="/rows/0/sales" /></ui-metric-group>',
    ],
)
def test_a_column_or_item_readers_see_needs_a_label(component: str) -> None:
    assert "needs label: the name readers see" in _refused({"rows": STORES}, component)


# --- Charts say what they draw ----------------------------------------------------------------


def test_a_chart_names_its_series_and_the_names_readers_see_for_them() -> None:
    rows = {"weeks": [{"week": "W1", "year": 2026, "sales": 10}, {"week": "W2", "year": 2026, "sales": 12}]}
    # Without series-paths a chart would draw every number in the row, the year among them.
    assert "name the number fields it draws in series-paths" in _refused(
        rows, '<ui-chart kind="bar" source="{$/weeks}" label-path="week" title="Sales" />'
    )
    assert "write series-labels" in _refused(
        rows, '<ui-chart kind="bar" source="{$/weeks}" label-path="week" series-paths="sales" title="Sales" />'
    )


def test_a_bound_caption_keeps_the_sentence_naming_the_rows_left_out() -> None:
    output = _run(
        {"note": "Weekly sales.", "weeks": [{"week": "W1", "sales": 10}, {"week": "W2", "sales": None}]},
        '<ui-chart kind="bar" source="{$/weeks}" label-path="week" series-paths="sales" series-labels="Sales" '
        'caption="{$/note}" title="Sales" />',
    )
    assert "Weekly sales. Missing data for W2; not shown." in output.lpml


@pytest.mark.parametrize(
    ("component", "refused"),
    [
        (
            '<ui-chart kind="bar" source="{$/rows}" label-path="name" series-paths="sales" series-labels="Sales" '
            'title="Sales"><data-field path="sales" label="Sales" /></ui-chart>',
            "<data-field>",
        ),
        (
            '<ui-metric-group><data-item label="Sales" path="/rows/0/sales" /><data-sort path="sales" /></ui-metric-group>',
            "<data-sort>",
        ),
        (
            '<ui-result-list source="{$/rows}" title-path="name"><data-highlight path="sales" op=">" value="1" />'
            "</ui-result-list>",
            "<data-highlight>",
        ),
    ],
)
def test_a_declaration_the_component_does_not_read_goes_to_the_repair(component: str, refused: str) -> None:
    """Dropping it in silence would let the model believe it filtered or highlighted something."""
    reason = _refused({"rows": STORES}, component)
    assert f"remove {refused}" in reason


# --- Highlights compare the number readers see ------------------------------------------------


def test_a_metric_group_highlight_marks_only_the_item_it_names() -> None:
    data = {"total": {"sales": 120000, "sales_last_week": 100000, "orders": 40}}
    items = (
        '<data-item label="Sales" path="/total/sales" />'
        '<data-item label="Change" op="change_rate" current="/total/sales" baseline="/total/sales_last_week" />'
        '<data-item label="Orders" path="/total/orders" />'
    )
    # A path that is none of the items names nothing to mark.
    assert "must name one of the values it shows" in _refused(
        data, f'<ui-metric-group>{items}<data-highlight path="/total/sales_last_week" op=">" value="15" /></ui-metric-group>'
    )
    output = _run(data, f'<ui-metric-group>{items}<data-highlight label="Change" op=">" value="15" /></ui-metric-group>')
    marked = [item["label"] for item in _views(output)["s1_1"]["items"] if item.get("emphasis") == "primary"]
    assert marked == ["Change"]


def test_a_highlight_compares_exact_numbers_on_both_sides() -> None:
    """129 over 100 is +29.0%, which meets 29 (as doubles it was 28.999...), and the larger of two
    ids past 2^53 meets its own value (review, 2026-10-10)."""
    growth = _run(
        {"now": 129, "before": 100},
        '<ui-metric-group><data-item label="Growth" op="change_rate" current="/now" baseline="/before" />'
        '<data-highlight label="Growth" op=">=" value="29" /></ui-metric-group>',
    )
    assert [item["label"] for item in _views(growth)["s1_1"]["items"] if item.get("emphasis") == "primary"] == ["Growth"]
    ids = {"rows": [{"name": "A", "value": 9007199254740992}, {"name": "B", "value": 9007199254740993}]}
    output = _run(
        ids,
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="value" label="Value" />'
        '<data-highlight path="value" op=">=" value="9007199254740993" /></ui-comparison>',
    )
    assert [bool(row["cells"][0].get("highlight")) for row in _views(output)["s1_1"]["rows"]] == [False, True]


def test_a_percent_value_is_highlighted_on_the_percent_readers_see() -> None:
    output = _run(
        {"rows": [{"name": "North", "margin": 0.12}, {"name": "South", "margin": 0.18}]},
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="margin" label="Margin" format="percent" />'
        '<data-highlight path="margin" op=">" value="15" /></ui-comparison>',
    )
    cells = [row["cells"][0] for row in _views(output)["s1_1"]["rows"]]
    assert [(cell["value"], cell.get("highlight", False)) for cell in cells] == [("12%", False), ("18%", True)]


# --- Numbers of any finite size ---------------------------------------------------------------


def test_a_difference_has_the_places_of_its_inputs_and_at_most_two() -> None:
    """Decided 2026-10-10: past two places no reader takes in the digits (six showed 0.000000)."""
    cases = ((120, 100, "+20"), (10.1, 10, "+0.1"), (1.25, 1.5, "-0.25"), (12.345, 10.1, "+2.25"), (0.1234, 0.5, "-0.38"))
    for now, before, shown in cases:
        output = _run(
            {"now": now, "before": before},
            '<ui-metric-group><data-item label="Price change" op="difference" current="/now" baseline="/before" /></ui-metric-group>',
        )
        assert _views(output)["s1_1"]["items"][0]["value"] == shown


def test_very_large_numbers_are_shown_and_worked_out_without_failing() -> None:
    output = _run(
        {"big": {"now": 1e30, "before": 1, "ratio": 1e30, "tiny": 1e-20, "one": 1}},
        '<ui-metric-group>'
        '<data-item label="Gap" op="difference" current="/big/now" baseline="/big/before" />'
        '<data-item label="Share" path="/big/ratio" format="percent" />'
        '<data-item label="Growth" op="change_rate" current="/big/one" baseline="/big/tiny" />'
        "</ui-metric-group>",
    )
    values = [item["value"] for item in _views(output)["s1_1"]["items"]]
    assert values[0] == "+999,999,999,999,999,999,999,999,999,999"  # 10^30 - 1, exactly
    assert values[1].endswith("%") and values[1].startswith("100,000,000,000,000,000,000,000,000,000,000")
    assert values[2].startswith("+") and values[2].endswith("%")


def test_an_integer_a_renderer_would_round_is_shown_as_its_digits_and_never_drawn() -> None:
    """Decided 2026-10-10: only a value a component shows is checked, so an id the Host
    forwards and nobody shows never refuses a report. A renderer reads numbers as doubles,
    so a shown integer past 2^53 - 1 goes in as its exact digits, and a chart is sent back."""
    big = 1790000000000000123
    data = {"rows": [{"name": "North", "id": big, "sales": 120000}, {"name": "South", "id": 7, "sales": 90000}]}
    hidden = _run(data, '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" /></ui-comparison>')
    assert [row["cells"][0]["value"] for row in _views(hidden)["s1_1"]["rows"]] == [120000, 90000]

    shown = _run(
        data,
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="id" label="Order" /></ui-comparison>',
        '<ui-stat label="Order" value="{$/rows/0/id}" />',
        '<ui-metric-group><data-item label="Order" path="/rows/0/id" /></ui-metric-group>',
    )
    views = _views(shown)
    assert [row["cells"][0]["value"] for row in views["s1_1"]["rows"]] == ["1790000000000000123", 7]
    assert views["s1_2"] == views["s1_3"]["items"][0]["value"] == "1790000000000000123"

    refused = _refused(
        data, '<ui-chart kind="bar" source="{$/rows}" label-path="name" series-paths="id" series-labels="Order" title="Orders" />'
    )
    assert 'series field "id" holds a number too large for a chart to draw exactly' in refused
    assert "1790000000000000123" not in refused


# --- Where each value is shown -----------------------------------------------------------------


def test_every_value_shown_records_a_pointer_that_reaches_it_in_the_body() -> None:
    """``shown_at`` points into the output's ``data``, the body's data model, so a Host can find
    the exact value on screen: a cell's value, a previous value, a chart point, a list field.
    The compiled body binds the same places under its own ``/data`` root."""
    data = {"rows": STORES, "total": {"sales": 120000, "sales_last_week": 100000}}
    output = _run(
        data,
        '<ui-comparison source="{$/rows}" label-path="name"><data-field path="sales" label="Sales" previous="sales_last_week" />'
        '<data-field op="change_rate" current="sales" baseline="sales_last_week" label="Change" /></ui-comparison>',
        '<ui-metric-group><data-item label="Sales" path="/total/sales" />'
        '<data-item label="Change" op="change_rate" current="/total/sales" baseline="/total/sales_last_week" /></ui-metric-group>',
        '<ui-chart kind="bar" source="{$/rows}" label-path="name" series-paths="sales" series-labels="Sales" title="Sales" />',
        '<ui-stat label="Sales" value="{$/total/sales}" />',
        '<ui-result-list source="{$/rows}" id-path="name" title-path="name" />',
    )
    for read in output.reads:
        assert read.shown_at.startswith("/views/")
        assert resolve_pointer(output.data, read.shown_at) is not MISSING, read.shown_at
        assert resolve_pointer(data, read.path) is not MISSING, read.path
    for calculation in output.calculations:
        assert resolve_pointer(output.data, calculation.shown_at) == calculation.shown, calculation.shown_at
    bound = '"path": "/data/views/s1_1/rows"'
    assert bound in json.dumps(output.document.body.model_dump(mode="json"))


@pytest.mark.parametrize("pointer", ["/rev~usd", "/rev~", "/rev~2usd"])
def test_invalid_pointer_escape_uses_report_repair_and_keeps_both_calls(pointer: str) -> None:
    client = FakeClient(_body('<ui-stat label="Revenue" value="{$' + pointer + '}" />'),
                        _body('<ui-stat label="Revenue" value="{$/revenue}" />'))
    output = create_report(_request({"revenue": 120}), SETTINGS, client=client)
    assert isinstance(output, ReportOutput)
    assert output.run.repair_count == 1
    assert "points at nothing" in (output.run.repair_error or "")
    assert client.calls == 2
    assert len(output.run.calls) == 2


def test_repeated_large_report_views_do_not_use_widget_original_input_budget() -> None:
    text = "Report material " + "X" * 600_000
    output = _run({"message": text}, '<ui-text value="{$/message}" />', '<ui-text value="{$/message}" />')
    assert len(_views(output)) == 2
    assert all(value == text for value in _views(output).values())
