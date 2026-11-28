"""Two-period tables exercise the actual Report pipeline without a paid model."""

from __future__ import annotations

from typing import Any

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.models import ReportOutput, ReportRequest
from littlepress_generation.report.offline import offline_sample_request
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import ReportGenerationError, create_report


class FixedAnswer:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        return ProviderTextResult(text=self.answer, run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))


SETTINGS = InferenceSettings(_env_file=None).model_copy(update={"provider": "gemini"})  # type: ignore[call-arg]
TABLE = '''<ui-comparison source="{$/now}" baseline-source="{$/before}" match-path="id" label-path="name"
caption="One-period-only rows have no changes. A previous value of zero or less has no change rate.">
<data-field path="/current/sales" label="Current" />
<data-field path="/baseline/sales" label="Previous" />
<data-field op="difference" current="/current/sales" baseline="/baseline/sales" label="Change" />
<data-field op="change_rate" current="/current/sales" baseline="/baseline/sales" label="Change rate" />
</ui-comparison>'''


def markup(table: str = TABLE) -> str:
    return ('<ui-surface title="Channel comparison"><ui-column>'
            '<ui-title id="channels" role="title" value="Channels" />'
            '<ui-text value="Compare the two periods below." />' + table + '</ui-column></ui-surface>')


def run(now: Any, before: Any, *, table: str = TABLE, locale: str = "en") -> ReportOutput:
    request = ReportRequest(question="Compare channel sales across two periods", locale=locale, data={"now": now, "before": before})
    output = create_report(request, SETTINGS, client=FixedAnswer(markup(table)))
    assert isinstance(output, ReportOutput)
    return output


def rows(output: ReportOutput) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = output.data["views"]["s1_1"]["rows"]
    return result


def test_reordered_periods_match_by_key_and_trace_each_original_operand() -> None:
    output = run(
        [{"id": "ads", "name": "Ads", "sales": 80, "secret": "DO-NOT-DELIVER"}, {"id": "search", "name": "Search", "sales": 120}],
        [{"id": "search", "name": "Search", "sales": 100}, {"id": "ads", "name": "Ads", "sales": 100}],
    )
    assert [row["label"] for row in rows(output)] == ["Ads", "Search"]
    assert [[cell["value"] for cell in row["cells"]] for row in rows(output)] == [
        [80, 100, "-20", "-20.0%"], [120, 100, "+20", "+20.0%"],
    ]
    assert [(calc.current_path, calc.baseline_path) for calc in output.calculations] == [
        ("/now/0/sales", "/before/1/sales"), ("/now/0/sales", "/before/1/sales"),
        ("/now/1/sales", "/before/0/sales"), ("/now/1/sales", "/before/0/sales"),
    ]
    assert {read.path for read in output.reads} >= {"/now/0/sales", "/before/1/sales"}
    assert "DO-NOT-DELIVER" not in str(output.document.body.model_dump())


@pytest.mark.parametrize("locale,only_now,only_before,missing", [
    ("en", "Current period only", "Previous period only", "Not provided"),
    ("zh-CN", "仅本期提供", "仅上期提供", "未提供"),
])
def test_union_retains_one_period_only_rows_without_inventing_zeroes(
    locale: str, only_now: str, only_before: str, missing: str,
) -> None:
    output = run([{"id": "new", "name": "New", "sales": 20}], [{"id": "old", "name": "Old", "sales": 30}], locale=locale)
    first, last = rows(output)
    assert only_now in first["label"] and only_before in last["label"]
    assert [cell["value"] for cell in first["cells"]] == [20, missing, missing, missing]
    assert [cell["value"] for cell in last["cells"]] == [missing, 30, missing, missing]
    assert output.calculations[0].baseline_path == "/before"
    assert output.calculations[2].current_path == "/now"
    assert all(calc.result is None and "missing" in (calc.unavailable or "") for calc in output.calculations)


@pytest.mark.parametrize("empty_current", [True, False])
def test_one_empty_period_is_valid(empty_current: bool) -> None:
    present = [{"id": "a", "name": "A", "sales": 10}]
    output = run([] if empty_current else present, present if empty_current else [])
    assert len(rows(output)) == 1
    assert all(calc.result is None for calc in output.calculations)


@pytest.mark.parametrize("before", [0, -10])
@pytest.mark.parametrize("locale,shown", [("en", "N/A (previous ≤ 0)"), ("zh-CN", "不适用（上期≤0）")])
def test_nonpositive_baseline_explains_the_rate_and_keeps_the_difference(before: int, locale: str, shown: str) -> None:
    output = run([{"id": "a", "name": "A", "sales": 10}], [{"id": "a", "name": "A", "sales": before}], locale=locale)
    assert rows(output)[0]["cells"][3]["value"] == shown
    assert output.calculations[0].result == 10 - before
    assert output.calculations[1].result is None and output.calculations[1].shown == shown


@pytest.mark.parametrize("key", [None, True, 1.0, {}, [], "", "  "])
def test_invalid_identity_is_refused_without_echoing_business_values(key: Any) -> None:
    with pytest.raises(ReportGenerationError) as failure:
        run([{"id": key, "name": "PRIVATE-CHANNEL", "sales": 10}], [])
    reason = failure.value.run.repair_error or ""
    assert "match-path" in reason and "/now/0" in reason
    assert "PRIVATE-CHANNEL" not in reason


@pytest.mark.parametrize("duplicate_side", ["now", "before"])
def test_duplicate_keys_fail_before_any_ambiguous_matching(duplicate_side: str) -> None:
    data = {"now": [{"id": "PRIVATE-ID", "name": "A", "sales": 10}], "before": []}
    data[duplicate_side] = [{"id": "PRIVATE-ID", "name": "A", "sales": 10}] * 2
    with pytest.raises(ReportGenerationError) as failure:
        run(data["now"], data["before"])
    reason = failure.value.run.repair_error or ""
    assert "must be unique" in reason and "PRIVATE-ID" not in reason


def test_integer_and_text_keys_are_not_coerced() -> None:
    output = run([{"id": 1, "name": "Integer", "sales": 10}], [{"id": "1", "name": "Text", "sales": 10}])
    assert len(rows(output)) == 2
    assert all(calc.result is None for calc in output.calculations)


def test_distinct_keys_with_the_same_readable_name_remain_distinct_rows() -> None:
    output = run([{"id": "a", "name": "PRIVATE-CHANNEL", "sales": 10}, {"id": "b", "name": "PRIVATE-CHANNEL", "sales": 20}],
                 [{"id": "b", "name": "PRIVATE-CHANNEL", "sales": 15}, {"id": "a", "name": "PRIVATE-CHANNEL", "sales": 8}])
    assert [row["cells"][2]["value"] for row in rows(output)] == ["+2", "+5"]


@pytest.mark.parametrize("now,before,reason", [
    ([], [], "both period sources are empty"),
    ([{"name": "Missing key", "sales": 1}], [], "match-path"),
])
def test_invalid_sources_follow_the_existing_report_failure_path(now: Any, before: Any, reason: str) -> None:
    with pytest.raises(ReportGenerationError) as failure:
        run(now, before)
    assert reason in (failure.value.run.repair_error or "")


def test_join_does_not_silently_trim_the_union_to_the_table_capacity() -> None:
    with pytest.raises(ReportGenerationError) as failure:
        run([{"id": str(i), "name": str(i), "sales": i} for i in range(50)], [{"id": "old", "name": "Old", "sales": 3}])
    assert "51 rows" in (failure.value.run.repair_error or "")


def test_escaped_nested_paths_and_previous_cells_trace_original_sources() -> None:
    table = TABLE.replace('match-path="id"', 'match-path="/identity/a~1b~0c"').replace(
        '<data-field path="/current/sales" label="Current" />',
        '<data-field path="/current/sales" previous="/baseline/sales" label="Current" />',
    )
    output = run([{"identity": {"a/b~c": "key"}, "name": "A", "sales": 12}],
                 [{"identity": {"a/b~c": "key"}, "name": "A", "sales": 10}], table=table)
    assert rows(output)[0]["cells"][0] == {"value": 12, "previous": 10}
    assert any(read.path == "/before/0/sales" and read.shown_at.endswith("/previous") for read in output.reads)


def test_streaming_partials_and_final_document_share_the_same_matched_values() -> None:
    request = offline_sample_request("channel-period-comparison")
    settings = SETTINGS.model_copy(update={"provider": "deterministic"})
    events = list(stream_report(request, settings))
    final = events[-1]
    assert isinstance(final, ReportOutput)
    assert events[:-1], "the offline stream must include a real partial"
    for partial in events[:-1]:
        assert isinstance(partial, ReportPartial)
        partial_components = partial.document["body"]["messages"][0]["createSurface"]["components"]
        final_components = final.document.body.messages[0]["createSurface"]["components"]
        assert [c for c in partial_components if c["component"] == "ComparisonTable_Default"] == [
            c for c in final_components if c["component"] == "ComparisonTable_Default"
        ]
    assert rows(final)[0]["cells"][2]["value"] == "-20,000"


@pytest.mark.parametrize("path", ["sales", "/wrong/sales", "/current"])
def test_joined_fields_must_name_a_period_namespace(path: str) -> None:
    with pytest.raises(ReportGenerationError) as failure:
        run([{"id": "a", "name": "A", "sales": 1}], [], table=TABLE.replace('path="/current/sales"', f'path="{path}"'))
    assert "must start with /current/ or /baseline/" in (failure.value.run.repair_error or "")


def test_row_steps_apply_after_matching_without_breaking_original_paths() -> None:
    table = TABLE.replace('</ui-comparison>', '<data-sort path="/current/sales" order="desc" /><data-limit count="1" /></ui-comparison>')
    output = run([{"id": "a", "name": "A", "sales": 10}, {"id": "b", "name": "B", "sales": 20}],
                 [{"id": "b", "name": "B", "sales": 15}, {"id": "a", "name": "A", "sales": 8}], table=table)
    assert len(rows(output)) == 1 and rows(output)[0]["label"] == "B"
    assert output.calculations[0].baseline_path == "/before/0/sales"


@pytest.mark.parametrize("side", ["current", "baseline"])
@pytest.mark.parametrize("one_period_only", [False, True])
def test_numeric_text_filter_errors_point_to_the_original_period_row(
    side: str, one_period_only: bool,
) -> None:
    now = [{"id": "a", "name": "A", "sales": 10}, {"id": "b", "name": "B", "sales": 20}]
    before = [{"id": "b", "name": "B", "sales": 15}, {"id": "a", "name": "A", "sales": 8}]
    if side == "current":
        now[0]["sales"] = "10"
        expected_path = "/now/0/sales"
        if one_period_only:
            before = []
    else:
        before[1]["sales"] = "8"
        expected_path = "/before/1/sales"
        if one_period_only:
            now = []
    table = TABLE.replace(
        "</ui-comparison>",
        f'<data-filter path="/{side}/sales" op=">" value="0" /></ui-comparison>',
    )
    with pytest.raises(ReportGenerationError) as failure:
        run(now, before, table=table)
    reason = failure.value.run.repair_error or ""
    assert "is text with a number" in reason
    assert f"(the first at {expected_path})" in reason
    assert f"/{side}/sales)" not in reason


def test_multi_group_data_sources_match_by_key_and_support_per_source_key_overrides() -> None:
    multi_table = '''<ui-comparison match-path="id" label-path="name"
caption="Three-week channel sales matched by key; partial rows note which weeks provided them.">
<data-source name="w1" source="{$/w1}" label="W1" />
<data-source name="w2" source="{$/w2}" label="W2" match-path="channel_id" label-path="channel_name" />
<data-source name="w3" source="{$/w3}" label="W3" />
<data-field path="/w1/sales" label="Week 1" />
<data-field path="/w2/sales" label="Week 2" />
<data-field path="/w3/sales" label="Week 3" />
</ui-comparison>'''
    request = ReportRequest(
        question="Compare channel sales across three weeks",
        locale="en",
        data={
            "w1": [{"id": "ads", "name": "Ads", "sales": 80}, {"id": "email", "name": "Email", "sales": 40}],
            "w2": [{"channel_id": "search", "channel_name": "Search", "sales": 110}, {"channel_id": "ads", "channel_name": "Ads", "sales": 90}],
            "w3": [{"id": "ads", "name": "Ads", "sales": 100}, {"id": "search", "name": "Search", "sales": 120}],
        },
    )
    output = create_report(request, SETTINGS, client=FixedAnswer(markup(multi_table)))
    assert isinstance(output, ReportOutput)
    assert [row["label"] for row in rows(output)] == ["Ads", "Email (W1 only)", "Search (W2, W3 only)"]
    assert [[cell["value"] for cell in row["cells"]] for row in rows(output)] == [
        [80, 90, 100],
        [40, "Not provided", "Not provided"],
        ["Not provided", 110, 120],
    ]
    assert {read.path for read in output.reads} >= {"/w1/0/sales", "/w2/1/sales", "/w3/0/sales", "/w2/0/sales", "/w3/1/sales"}


def test_two_named_data_sources_still_allow_difference_and_change_rate() -> None:
    two_source_table = '''<ui-comparison match-path="id" label-path="name"
caption="Two named groups allow difference and change rate.">
<data-source name="q2" source="{$/now}" label="Q2" />
<data-source name="q1" source="{$/before}" label="Q1" />
<data-field path="/q2/sales" label="Q2" />
<data-field path="/q1/sales" label="Q1" />
<data-field op="difference" current="/q2/sales" baseline="/q1/sales" label="Change" />
<data-field op="change_rate" current="/q2/sales" baseline="/q1/sales" label="Change rate" />
</ui-comparison>'''
    output = run(
        [{"id": "ads", "name": "Ads", "sales": 120}],
        [{"id": "ads", "name": "Ads", "sales": 100}],
        table=two_source_table,
    )
    assert [[cell["value"] for cell in row["cells"]] for row in rows(output)] == [[120, 100, "+20", "+20.0%"]]


@pytest.mark.parametrize(
    "extra_column",
    [
        '<data-field op="difference" current="/w3/sales" baseline="/w1/sales" label="Change" />',
        '<data-field op="change_rate" current="/w3/sales" baseline="/w1/sales" label="Change rate" />',
        '<data-field path="/w3/sales" previous="/w2/sales" label="W3 vs W2" />',
    ],
)
def test_more_than_two_sources_refuse_difference_change_rate_and_previous(extra_column: str) -> None:
    three_source_table = f'''<ui-comparison match-path="id" label-path="name" caption="Three weeks.">
<data-source name="w1" source="{{$/w1}}" label="W1" />
<data-source name="w2" source="{{$/w2}}" label="W2" />
<data-source name="w3" source="{{$/w3}}" label="W3" />
<data-field path="/w1/sales" label="Week 1" />
<data-field path="/w2/sales" label="Week 2" />
{extra_column}
</ui-comparison>'''
    request = ReportRequest(
        question="Compare three weeks",
        locale="en",
        data={
            "w1": [{"id": "a", "name": "A", "sales": 10}],
            "w2": [{"id": "a", "name": "A", "sales": 20}],
            "w3": [{"id": "a", "name": "A", "sales": 30}],
        },
    )
    with pytest.raises(ReportGenerationError) as failure:
        create_report(request, SETTINGS, client=FixedAnswer(markup(three_source_table)))
    reason = failure.value.run.repair_error or ""
    assert "supported only when comparing 2 sources, not 3" in reason


def test_up_to_10_sources_succeed_and_11_sources_are_refused() -> None:
    def multi_table(count: int) -> str:
        sources = "".join(f'<data-source name="g{i}" source="{{$/g{i}}}" label="G{i}" />' for i in range(1, count + 1))
        fields = "".join(f'<data-field path="/g{i}/sales" label="G{i}" />' for i in range(1, min(count, 10) + 1))
        return f'<ui-comparison match-path="id" label-path="name" caption="Multi-group comparison.">{sources}{fields}</ui-comparison>'

    data_10 = {f"g{i}": [{"id": "a", "name": "Channel A", "sales": i * 10}] for i in range(1, 11)}
    output = create_report(
        ReportRequest(question="Compare 10 groups", locale="en", data=data_10),
        SETTINGS,
        client=FixedAnswer(markup(multi_table(10))),
    )
    assert isinstance(output, ReportOutput)
    assert [[cell["value"] for cell in row["cells"]] for row in rows(output)] == [[i * 10 for i in range(1, 11)]]

    data_11 = {f"g{i}": [{"id": "a", "name": "Channel A", "sales": i * 10}] for i in range(1, 12)}
    with pytest.raises(ReportGenerationError) as failure:
        create_report(
            ReportRequest(question="Compare 11 groups", locale="en", data=data_11),
            SETTINGS,
            client=FixedAnswer(markup(multi_table(11))),
        )
    assert "compares at most 10 sources, not 11" in (failure.value.run.repair_error or "")


@pytest.mark.parametrize("bad_name", ["w~1", "w/1", "w 1", ""])
def test_data_source_rejects_names_with_tilde_slash_or_spaces(bad_name: str) -> None:
    bad_table = f'''<ui-comparison match-path="id" label-path="name" caption="Invalid source name.">
<data-source name="{bad_name}" source="{{$/now}}" label="W1" />
<data-source name="w2" source="{{$/before}}" label="W2" />
<data-field path="/w2/sales" label="W2" />
</ui-comparison>'''
    with pytest.raises(ReportGenerationError) as failure:
        run([{"id": "a", "name": "A", "sales": 10}], [{"id": "a", "name": "A", "sales": 8}], table=bad_table)
    assert 'each <data-source> needs a unique name without "/", "~", or spaces' in (failure.value.run.repair_error or "")
