"""Flow Report generation: the request, offline answers, the outcomes and the repair path.

No test here calls a model. The provider is either the deterministic one or a fake client
that returns prepared text and records how often it was asked. How values are read from the
data is pinned in ``test_report_projection.py``; the model's markup in
``test_report_markup.py``.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr, ValidationError

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.document import validate_report_document
from littlepress_generation.report.models import (
    ReportOutput,
    ReportRequest,
    report_request_schema,
)
from littlepress_generation.report.numbers import body_texts, token_matches
from littlepress_generation.report.offline import offline_sample_request
from littlepress_generation.report.prompts import (
    REPORT_PROMPT_VERSION,
    report_developer_prompt,
    report_prompt_sha256,
    report_repair_prompt,
    report_user_prompt,
)
from littlepress_generation.report.workflow import (
    ReportGenerationError,
    create_report,
)

SAMPLE_ID = "marketing-profit-conflict"
SAMPLE_DIR = (
    Path(__file__).resolve().parents[1]
    / "src/littlepress_generation/report/offline_samples"
    / SAMPLE_ID
)

DATA = {
    "store_sales": {
        "tool": "get_store_sales",
        "arguments": {"week": "2026-09-21/2026-09-27", "currency": "CNY"},
        "result": {
            "stores": [
                {"name": "People's Square", "sales": 58200, "sales_last_week": 51000},
                {"name": "Jing'an", "sales": 46900, "sales_last_week": 44100},
                {"name": "Xujiahui", "sales": 27500, "sales_last_week": 24900},
            ],
            "total": {"sales": 132600, "sales_last_week": 120000},
        },
    }
}

GOOD = """<ui-surface title="Three stores sold more this week">
<report-issue kind="missing_context" message="The data has no profit by store, so it cannot say which store drove the margin." />
<ui-column>
<ui-title id="summary" value="Summary" role="title" />
<ui-text value="The three stores sold CNY 132,600 this week, above CNY 120,000 last week." />
<ui-metric-group heading="This week">
<data-item label="Sales (CNY)" path="/store_sales/result/total/sales" />
<data-item label="Change" op="change_rate" current="/store_sales/result/total/sales" baseline="/store_sales/result/total/sales_last_week" />
</ui-metric-group>
</ui-column>
<ui-column>
<ui-title id="stores" value="Each store" role="title" />
<ui-text value="Every store sold more than last week." />
<ui-comparison source="{$/store_sales/result/stores}" label-path="name" caption="CNY; the smaller number is last week.">
<data-field path="sales" label="Sales" previous="sales_last_week" />
<data-field op="change_rate" current="sales" baseline="sales_last_week" label="Change" />
</ui-comparison>
</ui-column>
</ui-surface>"""


class FakeClient:
    """Returns prepared answers in order and counts the calls."""

    def __init__(self, *answers: str, model: str = "gpt-5.6-terra") -> None:
        self.answers = list(answers)
        self.prompts: list[tuple[str, str]] = []
        self.model = model

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append((developer_prompt, user_prompt))
        text = self.answers.pop(0)
        return ProviderTextResult(
            text=text,
            run=ProviderRunResult(
                usage=UsageRecord(
                    provider="openai_responses",
                    model=self.model,
                    input_tokens=10_000,
                    output_tokens=2_000,
                ),
                raw_text=text,
            ),
        )


def _request(**fields: Any) -> ReportRequest:
    return ReportRequest.model_validate({"question": "How did the stores do this week?", "locale": "en", "data": DATA, **fields})


def _offline() -> InferenceSettings:
    return InferenceSettings(_env_file=None)  # type: ignore[call-arg]


def _model() -> InferenceSettings:
    return InferenceSettings(api_key=SecretStr('test'), model='gpt-5.6-terra', base_url='https://example.invalid/v1')


def _report(*answers: str, request: ReportRequest | None = None) -> tuple[ReportOutput, FakeClient]:
    client = FakeClient(*answers)
    output = create_report(request or _request(), _model(), client=client)
    assert isinstance(output, ReportOutput)
    return output, client


# --- Request ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "fields",
    [
        {"data": None},
        {"data": {}},
        {"data": []},
        {"data": None, "answer": "   "},
        {"data": None, "instructions": "Write for the store manager."},
        {"data": ""},
        {"data": " \n "},
    ],
)
def test_a_question_without_material_is_refused_before_any_call(fields: dict[str, Any]) -> None:
    """Design 3.2: answer or data must carry something; instructions are not material."""
    with pytest.raises(ValidationError, match="missing_material"):
        _request(**fields)


def test_either_material_is_enough_and_blank_text_counts_as_absent() -> None:
    only_answer = _request(data=None, answer="Sales rose 10%.")
    assert only_answer.answer == "Sales rose 10%." and only_answer.data is None
    assert _request(answer="  ", instructions="").answer is None
    assert _request(instructions="  ").instructions is None
    # A count of zero or a false flag is a value the Host found; only blank text says nothing.
    assert _request(data=0).data == 0 and _request(data=False).data is False


@pytest.mark.parametrize(
    ("source", "reason"),
    [
        ({"id": "crm", "label": " ", "mock": True}, "a source label needs text"),
        ({"id": "crm", "label": "CRM", "mock": "yes"}, "valid boolean"),
        ({"id": "crm", "label": "CRM", "mock": 1}, "valid boolean"),
    ],
)
def test_a_source_needs_a_label_with_text_and_a_true_or_false_mock(source: dict[str, Any], reason: str) -> None:
    """Readers see the label beside the report; mock says whether its numbers are made up, so
    a value that only looks like true is refused rather than guessed."""
    with pytest.raises(ValidationError, match=reason):
        _request(sources=[source])


def test_a_value_json_cannot_carry_is_refused_with_its_place() -> None:
    with pytest.raises(ValidationError, match="/a/b/1 in data is not a finite number"):
        _request(data={"a": {"b": [1, float("nan")]}})


def test_data_and_answer_have_no_size_limit_and_big_ids_pass() -> None:
    """Decided 2026-10-10: as few limits as possible. An id too large for a renderer is
    checked only where a component shows it, so a tool result is forwarded as it is."""
    big = {"order_id": 1790000000000000123, "rows": [{"text": "x" * 300_000}], "deep": [[[[[[[[[[1]]]]]]]]]]}
    assert _request(data=big, answer="y" * 50_000).data == big


def test_unknown_fields_are_refused() -> None:
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        ReportRequest.model_validate({"question": "q", "locale": "en", "data": DATA, "datasets": []})
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        ReportRequest.model_validate({"question": "q", "locale": "en", "data": DATA, "host_answer": {"text": "x"}})


# --- Offline answers ------------------------------------------------------------------------


def test_the_sample_request_returns_the_hand_written_sample_body() -> None:
    output = create_report(offline_sample_request(SAMPLE_ID), _offline())
    assert isinstance(output, ReportOutput)
    document = output.document
    assert [section.id for section in document.sections] == [
        "summary", "key-measures", "channels", "evidence", "next-checks"
    ]
    assert document.title == "Sales rose, but paid ads pulled contribution profit down"
    assert [issue.kind for issue in document.issues] == ["missing_context", "missing_context"]
    assert document.provenance.method == "offline_compile" and document.provenance.model_run is None
    assert f"{SAMPLE_ID} sample" in (document.provenance.note or "")
    assert all(source.mock for source in document.sources)
    assert output.run.calls == [] and output.run.cost_usd == 0
    # The change and change rate columns are worked out from the data, not typed.
    assert {calc.shown for calc in output.calculations} >= {"+2,000", "+20.0%", "-600", "-20.0%"}
    validate_report_document(document.model_dump(mode="json"))
    again = create_report(offline_sample_request(SAMPLE_ID), _offline())
    assert isinstance(again, ReportOutput) and again.document == document


def test_any_other_request_gets_a_draft_that_reads_values_and_states_nothing() -> None:
    output = create_report(_request(locale="zh-CN"), _offline())
    assert isinstance(output, ReportOutput)
    assert [section.title for section in output.document.sections] == ["回答", "关键数值", "记录"]
    assert output.document.title.startswith("离线草稿：") and output.document.issues == []
    assert "Offline template" in (output.document.provenance.note or "")
    rows = output.data["views"]["s3_1"]["rows"]
    assert rows[0] == {"label": "People's Square", "cells": [{"value": 58200}, {"value": 51000}]}


def test_the_offline_draft_puts_the_hosts_answer_first_when_there_is_one() -> None:
    output = create_report(_request(answer="Sales rose; the cause is still being checked."), _offline())
    assert isinstance(output, ReportOutput)
    assert output.answer == "Sales rose; the cause is still being checked."


def test_an_answer_that_looks_like_a_binding_is_never_read_as_one() -> None:
    output = create_report(_request(answer="{$/store_sales/result/total/sales}"), _offline())
    assert isinstance(output, ReportOutput)
    # Read as a binding, it would have become a text bound to the first section's first value.
    assert '<ui-text value="{$/views/s1_' not in output.lpml
    assert output.answer.startswith("No model read the data")


def test_an_answer_only_request_gets_a_text_report() -> None:
    output = create_report(_request(data=None, answer="Sales rose 10% to CNY 132,600."), _offline())
    assert isinstance(output, ReportOutput)
    assert [section.title for section in output.document.sections] == ["Answer"]
    assert output.data["views"] == {}


# --- Model answers ------------------------------------------------------------------------


def test_a_good_first_answer_needs_no_repair() -> None:
    output, client = _report(GOOD)
    run = output.run
    assert len(client.prompts) == 1 and run.repair_count == 0 and run.repair_error is None
    assert run.method == "model" and run.model == "gpt-5.6-terra"
    assert run.prompt_version == f"{REPORT_PROMPT_VERSION}+sha256:{report_prompt_sha256()[:12]}"
    model_run = output.document.provenance.model_run
    assert model_run is not None and model_run.run_id == run.run_id
    assert run.cost_usd == pytest.approx(estimate_cost_usd("gpt-5.6-terra", input_tokens=10_000, output_tokens=2_000))
    assert run.calls[0].raw_text == GOOD
    assert {"first_call", "checks_and_compile", "total"} <= set(run.timings_ms)


def test_issues_go_into_the_document_in_order_and_no_source_is_invented() -> None:
    output, _client = _report(GOOD)
    assert [issue.message for issue in output.document.issues] == [
        "The data has no profit by store, so it cannot say which store drove the margin."
    ]
    assert output.document.sources == []
    validated = validate_report_document(output.document.model_dump(mode="json"))
    assert validated.issues == output.document.issues


def test_the_chat_answer_is_the_reports_own_first_paragraph_not_the_hosts_text() -> None:
    """Design 5.4: the input answer is material; the chat answer says what this report says."""
    output, _client = _report(GOOD, request=_request(answer="Sales up, not sure why."))
    assert output.answer == "The three stores sold CNY 132,600 this week, above CNY 120,000 last week."


def test_one_section_is_a_whole_report() -> None:
    single = (
        '<ui-surface title="Three stores sold more this week"><ui-column><ui-title id="summary" value="Summary" role="title" />'
        '<ui-text value="The three stores sold CNY 132,600 this week." /></ui-column></ui-surface>'
    )
    output, client = _report(single)
    assert len(output.document.sections) == 1 and len(client.prompts) == 1


def test_a_two_character_title_is_delivered_without_a_repair() -> None:
    """周报, 日报 and 销量 are ordinary titles. A title under four characters used to fail
    the whole run after a wasted repair call; a title's length is not checked any more."""
    short = (
        '<ui-surface title="周报"><ui-column><ui-title id="summary" value="概况" role="title" />'
        '<ui-text value="三家门店本周都比上周卖得多。" /></ui-column></ui-surface>'
    )
    # The same answer twice, so a regression reads as the refusal rather than an empty queue.
    output, client = _report(short, short, request=_request(locale="zh-CN"))
    assert output.document.title == "周报"
    assert len(client.prompts) == 1 and output.run.repair_count == 0


def test_one_repair_gets_the_error_and_the_previous_answer() -> None:
    broken = GOOD.replace('path="sales" label="Sales"', 'path="revenue" label="Sales"')
    output, client = _report(broken, GOOD)
    assert output.run.repair_count == 1
    assert output.run.repair_error is not None and 'no row has a field "revenue"' in output.run.repair_error
    assert [call.kind for call in output.run.calls] == ["first", "repair"]
    repair_prompt = client.prompts[1][1]
    assert "ERROR:\nbody: " in repair_prompt and "PREVIOUS RESPONSE:" in repair_prompt and 'path="revenue"' in repair_prompt
    assert output.run.usage.input_tokens == 20_000
    assert "Repairs: 1." in (output.document.provenance.note or "")


def test_a_failed_repair_reports_the_stage_and_keeps_both_raw_outputs() -> None:
    client = FakeClient('{"report_plan": {}, "report_lpml": ""}', GOOD.replace('value="Each store"', 'value="Summary"'))
    with pytest.raises(ReportGenerationError) as caught:
        create_report(_request(), _model(), client=client)
    error = caught.value
    assert error.stage == "body" and "section title 'Summary' is used more than once" in str(error)
    assert [call.raw_text[:12] for call in error.run.calls] == ['{"report_pla', '<ui-surface ']
    assert error.run.repair_error is not None and error.run.repair_error.startswith("parse:")


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        ('value="Each store"', 'value="Summary"', "section title 'Summary' is used more than once"),
        ('value="Each store"', 'value="Three stores sold more this week"', "repeats the report title"),
        ('<ui-text value="Every store sold more than last week." />', '<ui-button label="Open" action="open" />', "a report has no buttons"),
        ('<ui-title id="summary" value="Summary" role="title" />\n<ui-text value="The three stores sold CNY 132,600 this week, above CNY 120,000 last week." />', '<ui-title id="summary" value="Summary" role="title" />', "section 1 must say what the report finds"),
        ('<ui-text value="Every store sold more than last week." />', '<ui-title value="Detail" role="title" />', 'only the section headings use'),
    ],
)
def test_body_rules_name_what_to_fix(old: str, new: str, message: str) -> None:
    assert old in GOOD
    output, _client = _report(GOOD.replace(old, new, 1), GOOD)
    assert output.run.repair_error is not None and message in output.run.repair_error


@pytest.mark.parametrize(
    ("first", "second", "ids"),
    [
        # Live run, 2026-10-13: Terra wrote Chinese ids in a Chinese report, which cost a repair.
        ("结论", "加预算计划", ["section-1", "section-2"]),
        ("summary", "summary", ["summary", "section-2"]),
        ("summary", "Stores!", ["summary", "section-2"]),
        # A renamed id never takes one the model gave an earlier section.
        ("section-2", "门店", ["section-2", "section-2-2"]),
    ],
)
def test_a_bad_or_repeated_section_id_is_renumbered_without_a_repair(first: str, second: str, ids: list[str]) -> None:
    answer = GOOD.replace('id="summary"', f'id="{first}"').replace('id="stores"', f'id="{second}"')
    output, client = _report(answer)
    assert output.run.repair_count == 0 and len(client.prompts) == 1
    assert [section.id for section in output.document.sections] == ids
    assert any("renamed them section-<n>" in warning for warning in output.run.warnings)


def test_a_good_section_id_is_kept_and_leaves_no_warning() -> None:
    output, _client = _report(GOOD)
    assert [section.id for section in output.document.sections] == ["summary", "stores"]
    assert not any("section-<n>" in warning for warning in output.run.warnings)


@pytest.mark.parametrize(
    ("added", "check"),
    [
        # Text inside a tag is read as its value, so the words checks see it.
        ("<ui-text>Jing'an had the highest sales at 46,900.</ui-text>", "it is not the highest"),
        ("<ui-text>The sales_last_week field rose.</ui-text>", "(a field name in the data)"),
        ("<ui-text>Margin is null.</ui-text>", "(an internal word)"),
        # A binding slip is read as the binding it names, so the data checks see it.
        ('<ui-text value="{$ /store_sales/result/missing}" />', "points at nothing"),
        ('<ui-stat label="Total" value="$/store_sales/result/total" />', "points at a whole object"),
    ],
)
def test_a_slip_the_compiler_reads_meets_the_same_report_checks(added: str, check: str) -> None:
    anchor = '<ui-text value="Every store sold more than last week." />'
    output, _client = _report(GOOD.replace(anchor, anchor + added), GOOD)
    assert output.run.repair_count == 1
    assert output.run.repair_error is not None and check in output.run.repair_error


def test_a_section_heading_written_as_text_and_a_json_wrapper_are_read_without_a_repair() -> None:
    heading = GOOD.replace('<ui-title id="summary" value="Summary" role="title" />', '<ui-title id="summary" role="title">Summary</ui-title>')
    output, client = _report(f"```xml\n{heading}\n```")
    assert output.run.repair_count == 0 and len(client.prompts) == 1


def test_a_mistake_with_one_fix_is_fixed_without_a_repair_and_recorded() -> None:
    """A bare "&" and one extra column around every section cost no second call."""
    sections = GOOD.split("<ui-column>", 1)[1].rsplit("</ui-surface>", 1)[0]
    wrapped = GOOD.split("<ui-column>", 1)[0] + "<ui-column><ui-column>" + sections + "</ui-column></ui-surface>"
    wrapped = wrapped.replace("Every store sold more than last week.", "Every store sold more than last week, R&D aside.")
    output, client = _report(wrapped)
    assert output.run.repair_count == 0 and len(client.prompts) == 1
    assert len(output.document.sections) == 2
    assert output.run.warnings == [
        "The markup had a bare '&'; LittlePress escaped it as &amp;.",
        "The sections sat inside one extra ui-column; LittlePress removed the wrapper.",
    ]


def test_text_quoted_from_the_hosts_answer_is_not_checked_as_the_reports_own_words() -> None:
    quoted = "Jing'an had the highest sales at 46,900."
    body = GOOD.replace(
        '<ui-text value="Every store sold more than last week." />',
        f'<ui-text value="Every store sold more than last week." /><ui-caption value="{quoted}" />',
    )
    output, client = _report(body, request=_request(answer=f"The agent said: {quoted}"))
    assert output.run.repair_count == 0 and len(client.prompts) == 1


# --- Prompt and numbers ---------------------------------------------------------------------


def test_the_prompt_composes_the_shared_guide_and_the_report_rules() -> None:
    prompt = report_developer_prompt()
    assert "LPML has no text interpolation" in prompt
    assert "Widget" not in prompt
    assert "Return exactly one XML element and nothing else" in prompt
    assert "report-needs-input" not in prompt and "report-issue" in prompt
    assert "Always write a report" in prompt and "Never invent data" in prompt
    assert 'op="change_rate"' in prompt and "<data-limit count=" in prompt
    flat = " ".join(prompt.split())
    assert 'never turn "may be related to" into "caused"' in flat
    assert "report_plan" not in prompt and "datasets" not in prompt
    # Decided 2026-10-10, after the calculation experiment: the two calculations are optional
    # columns, and any other number the question needs is worked out in a sentence. The rule
    # that totals, shares and averages come only from the data made the model say they
    # "cannot be calculated" instead of answering.
    assert "you work out and state in a sentence" in flat
    assert "come from the data or not at all" not in flat
    # Q11, 2026-10-10: a list of tool calls is addressed by tool name, and a 0-1 ratio in a
    # sentence is a percent. Live run, 2026-10-13: "count only when the same tool was called
    # more than once" was read as /tool/<n>/result, so a repeated tool is named by its place
    # only and the prompt says the name has no place in that pointer.
    assert "A tool called once is named by the tool" in flat
    assert "A tool called more than once is named only by the call's place in the list" in flat
    assert "/get_store_sales/1/result is not a pointer" in flat
    assert "instead of counting" not in flat
    # Live run, 2026-10-13: "never type a figure into a component" contradicted the sentences
    # that carry the numbers inside ui-text, and DeepSeek spent its thinking on it.
    assert "never type a figure into a component" not in flat
    assert "Sentences (ui-text, ui-caption, the title and issue messages) are yours" in flat
    # The same run: a Chinese report wrote Chinese section ids.
    assert "Section ids use only a-z, 0-9 and hyphens (channel-changes), also in a report written in another language" in flat
    # Review, 2026-10-10: the shared rule that literal copy never works a number out is the
    # Widget's; a report states its own, so the model never reads both.
    assert "never work one out" not in flat
    assert "Sentences follow the writing rules below." in flat
    assert "a 0-1 ratio is written as a percent" in flat


def test_the_user_prompt_says_when_the_host_already_answered() -> None:
    plain = report_user_prompt(_request(), ())
    answered = report_user_prompt(_request(answer="Sales rose."), ())
    assert "answers the question from `data`" in plain and "already answered" not in plain
    assert "already answered the question in `answer`" in answered
    assert '"sources"' not in plain


TOOL_CALLS = [
    {"tool": "get_overview", "arguments": {"date": "2026-10-12"}, "result": {"spend": 100}},
    {"tool": "get_channels", "arguments": {"date": "2026-10-12"}, "result": {"channels": []}},
    {"tool": "get_channels", "arguments": {"date": "2026-10-05"}, "result": {"channels": []}},
]


def test_the_user_prompt_lists_each_tool_call_with_the_pointer_to_use() -> None:
    """Live run, 2026-10-13: with the rule alone, models wrote /get_channels/0/result for a
    tool called twice, or miscounted positions; the list says which pointer reads which call."""
    listed = (
        "The tool calls in `data`, each with the pointer to its result:\n"
        '- get_overview {"date":"2026-10-12"}: /get_overview/result\n'
        '- get_channels {"date":"2026-10-12"}: /1/result\n'
        '- get_channels {"date":"2026-10-05"}: /2/result'
    )
    assert report_user_prompt(_request(data=TOOL_CALLS), ()).endswith(listed)
    # The repair sees the same list, which its error messages point back at.
    assert listed in report_repair_prompt(_request(data=TOOL_CALLS), (), "<ui-surface />", "body: error")
    # Data that is not a list of tool calls gets no list.
    assert "The tool calls in `data`" not in report_user_prompt(_request(), ())
    # Items that are not calls are left out; a call without arguments shows {}.
    mixed = report_user_prompt(_request(data=[{"note": "x"}, {"tool": "get_overview", "result": {"spend": 1}}]), ())
    assert mixed.endswith("each with the pointer to its result:\n- get_overview {}: /get_overview/result")


def test_the_request_reaches_the_model_as_compact_json() -> None:
    """Indenting a nested tool result would double what the model is sent and billed for."""
    prompt = report_user_prompt(_request(answer="Sales rose."), ("check",))
    payload = prompt[prompt.index("{") :]
    assert json.loads(payload)["answer"] == "Sales rose."
    assert "\n" not in payload and '": ' not in payload


def test_number_matching_is_exact_apart_from_formatting() -> None:
    assert token_matches("12,000", 12000)
    assert token_matches("8.0", 8)
    assert token_matches("−620", -620)
    assert not token_matches("6", 6.3)
    assert not token_matches("13.7", 13.684)


def test_the_request_schema_describes_report_request() -> None:
    schema = report_request_schema()
    assert schema["$id"] == "https://littlepress.ai/schemas/report-request-v0.json"
    assert schema["required"] == ["question", "locale"]
    assert {"answer", "data", "instructions", "sources"} <= set(schema["properties"])


def test_the_offline_sample_body_is_one_report_element() -> None:
    text = (SAMPLE_DIR / "answer.xml").read_text(encoding="utf-8").strip()
    assert text.startswith('<ui-surface title="') and text.endswith("</ui-surface>")
    output = create_report(offline_sample_request(SAMPLE_ID), _offline())
    assert isinstance(output, ReportOutput)
    assert "Paid ads explain the gap: contribution there went from SGD 300 to −SGD 620, while organic and affiliate both improved." in body_texts(output.document.body.messages)


def test_sparse_unnamed_material_produces_a_short_report_without_inventing_meaning() -> None:
    request = _request(question="Explain the supplied value.", answer=None, data={"a": 12})
    short = ('<ui-surface title="One supplied value">'
             '<report-issue kind="missing_context" message="The field has no stated meaning or unit." />'
             '<ui-column><ui-title id="summary" value="Available information" role="title" />'
             '<ui-text value="One value was provided. Its meaning and unit are unknown." />'
             '<ui-stat label="Supplied value" value="{$/a}" />'
             '</ui-column></ui-surface>')
    client = FakeClient(short)
    output = create_report(request, _model(), client=client)
    assert len(output.document.sections) == 1
    assert output.document.issues[0].kind == "missing_context"
    assert output.reads[0].path == "/a"
    assert output.data["views"]["s1_1"] == 12
    assert output.run.repair_count == 0 and len(client.prompts) == 1
    developer_prompt = client.prompts[0][0]
    assert "Always write a report" in developer_prompt
    assert "Never invent data" in developer_prompt
    assert "report-needs-input" not in developer_prompt


def test_the_removed_refusal_markup_is_repaired_into_a_report() -> None:
    client = FakeClient('<report-needs-input><report-need message="Add more data." /></report-needs-input>', GOOD)
    output = create_report(_request(), _model(), client=client)
    assert output.document.title == "Three stores sold more this week"
    assert output.run.repair_count == 1
