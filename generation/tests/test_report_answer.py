"""The chat answer: the first section's first paragraph of narrative text, whole.

It is always read from the finished report, never the Host's own answer handed back.
No test here calls a model: the deterministic engine or a fake client answers.
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from pydantic import SecretStr

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.answer import report_answer
from littlepress_generation.report.models import ReportOutput, ReportRequest
from littlepress_generation.report.offline import offline_sample_request
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import create_report


HOST_ANSWER = "Web sold the most last week."
CONFLICTING_REPORT = (
    '<ui-surface title="The app sold more than the web store last week">'
    '<report-issue kind="conflict" '
    'message="The earlier answer names Web, but the data shows the app ahead." />'
    '<ui-column gap="sm">'
    '<ui-title id="answer" value="Answer" role="title" />'
    '<ui-text value="The app sold SGD 1,200 last week against SGD 900 for the web store." />'
    "</ui-column>"
    "</ui-surface>"
)


class FakeClient:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.prompts: list[tuple[str, str]] = []

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append((developer_prompt, user_prompt))
        text = self.answers.pop(0)
        usage = UsageRecord(
            provider="gemini", model="gemini-3.8-flash", input_tokens=10, output_tokens=5
        )
        return ProviderTextResult(text=text, run=ProviderRunResult(usage=usage, raw_text=text))


def _offline() -> InferenceSettings:
    return InferenceSettings(_env_file=None)  # type: ignore[call-arg]


def _model() -> InferenceSettings:
    return InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash')


def _text(component_id: str, text: Any, role: str = "body") -> dict[str, Any]:
    return {"id": component_id, "component": "LPText_Default", "role": role, "text": text}


def _document(
    first: list[dict[str, Any]],
    *,
    data: Any = None,
    second: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The parts of a ReportDocument the answer reads: sections and the body messages."""
    first_ids = ["h1", *(item["id"] for item in first)]
    components = [
        {"id": "root", "component": "LPStack_Default", "children": ["col1", "col2"]},
        {"id": "col1", "component": "LPStack_Default", "children": first_ids},
        _text("h1", "Summary", role="title"),
        *first,
    ]
    second = second if second is not None else [_text("t9", "Evidence starts here.")]
    components += [
        {"id": "col2", "component": "LPStack_Default", "children": ["h2", *(item["id"] for item in second)]},
        _text("h2", "Evidence", role="title"),
        *second,
    ]
    create: dict[str, Any] = {"surfaceId": "s", "components": components}
    if data is not None:
        create["dataModel"] = data
    target = {"surface_id": "s"}
    return {
        "sections": [
            {"id": "summary", "title": "Summary", "target": {**target, "component_id": "h1"}},
            {"id": "evidence", "title": "Evidence", "target": {**target, "component_id": "h2"}},
        ],
        "body": {"messages": [{"createSurface": create}]},
    }


def test_literal_text_from_the_offline_sample() -> None:
    output = create_report(offline_sample_request("marketing-profit-conflict"), _offline())
    assert isinstance(output, ReportOutput)
    assert output.answer == (
        "Compared with 23 Sep, sales before refunds on 24 Sep rose from SGD 10,000 to SGD 12,000, "
        "but contribution profit fell from SGD 3,000 to SGD 2,400."
    )
    assert report_answer(output.document) == output.answer


def test_the_hosts_own_answer_is_never_handed_back() -> None:
    # The Host's agent said Web led; the data says the app did. The report says what the data
    # says and lists the conflict, so the chat bubble must say it too, not repeat the old claim.
    request = ReportRequest.model_validate(
        {
            "question": "Which channel sold the most last week?",
            "locale": "en",
            "answer": HOST_ANSWER,
            "data": {
                "channels": [{"channel": "Web", "sales": 900}, {"channel": "App", "sales": 1200}]
            },
        }
    )
    client = FakeClient(CONFLICTING_REPORT)
    output = create_report(request, _model(), client=client)
    assert isinstance(output, ReportOutput)
    assert HOST_ANSWER in client.prompts[0][1], "the model was given the Host's answer as material"
    assert output.answer == "The app sold SGD 1,200 last week against SGD 900 for the web store."
    assert output.answer == report_answer(output.document)
    assert HOST_ANSWER not in output.answer
    assert [issue.kind for issue in output.document.issues] == ["conflict"]


def test_bound_text_is_read_from_the_data_model() -> None:
    document = _document(
        [_text("t1", {"path": "/data/answer"}), _text("t2", {"path": "/data/missing"})],
        data={"data": {"answer": "Refunds doubled."}},
    )
    before = deepcopy(document)
    assert report_answer(document) == "Refunds doubled."
    assert document == before


def test_no_narrative_text_falls_back_to_the_section_title() -> None:
    document = _document(
        [
            _text("t1", "A note under the table.", role="caption"),
            _text("t2", "A subheading", role="heading"),
            {"id": "c1", "component": "ComparisonTable_Default", "caption": "Amounts in SGD."},
            _text("t3", {"path": "/data/count"}),
        ],
        data={"data": {"count": 3}},
    )
    assert report_answer(document) == "Summary"


def test_later_sections_are_never_read() -> None:
    document = _document([], second=[_text("t9", "This belongs to the evidence.")])
    assert report_answer(document) == "Summary"


def test_the_first_paragraph_is_taken_whole() -> None:
    document = _document(
        [
            _text("t1", "  Sales rose 20.0% to SGD 12,000. Profit fell! Was it paid ads? Yes, Alex M. says so. "),
            _text("t2", "A second paragraph is never added."),
        ]
    )
    assert report_answer(document) == (
        "Sales rose 20.0% to SGD 12,000. Profit fell! Was it paid ads? Yes, Alex M. says so."
    )


def test_a_label_after_the_first_paragraph_is_not_added() -> None:
    # Field ops preset 15: a card below the metrics has a short body text that labels a chart.
    document = _document(
        [
            _text("t1", "Projected revenue this week is 20,000 USD. 5,400 USD has been collected."),
            {"id": "m1", "component": "MetricStrip_MetricRow"},
            _text("t2", "Completion and collection progress"),
        ]
    )
    assert report_answer(document) == "Projected revenue this week is 20,000 USD. 5,400 USD has been collected."


def test_blank_text_is_skipped() -> None:
    document = _document([_text("t1", "   "), _text("t2", "Refunds doubled.")])
    assert report_answer(document) == "Refunds doubled."


def test_every_streamed_partial_carries_the_final_answer() -> None:
    items = list(stream_report(offline_sample_request("marketing-profit-conflict"), _offline()))
    partials = [item for item in items if isinstance(item, ReportPartial)]
    final = items[-1]
    assert isinstance(final, ReportOutput)
    assert partials
    assert {partial.answer for partial in partials} == {final.answer}
