"""Report streaming: finished sections appear in order while the model writes.

A partial is never the result: the stream always ends with the checked ``ReportOutput``
only. No test here calls a model. The provider is the deterministic
one or a fake client that streams prepared text in pieces and counts how often it was
asked.
"""

from __future__ import annotations

import random
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path
from typing import Any

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.errors import ProviderOutputTruncated
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.document import validate_report_document
from littlepress_generation.report.markup import ReportMarkup
from littlepress_generation.report.models import (
    ReportOutput,
    ReportRequest,
)
from littlepress_generation.report.offline import offline_sample_request
from littlepress_generation.report.streaming import ReportPartial, stream_report
from littlepress_generation.report.workflow import (
    ReportGenerationError,
    create_report,
    report_surface_id,
)

SAMPLE_ID = "marketing-profit-conflict"
SAMPLE_ANSWER = (
    Path(__file__).resolve().parents[1]
    / "src/littlepress_generation/report/offline_samples"
    / SAMPLE_ID
    / "answer.xml"
)
SECTION_TITLES = [
    "Summary",
    "Key measures on one basis",
    "Which channel moved profit",
    "What looks unusual in paid ads",
    "What to check next",
]


def _offline() -> InferenceSettings:
    return InferenceSettings(_env_file=None)  # type: ignore[call-arg]


def _model() -> InferenceSettings:
    return _offline().model_copy(update={"provider": "gemini"})


def _answer() -> str:
    """The hand-written sample answer, as a model would stream it."""
    return SAMPLE_ANSWER.read_text(encoding="utf-8").strip()


def _chunks(text: str, seed: int, high: int = 40) -> list[str]:
    rng = random.Random(seed)
    out: list[str] = []
    position = 0
    while position < len(text):
        size = rng.randint(1, high)
        out.append(text[position : position + size])
        position += size
    return out


def _usage() -> UsageRecord:
    return UsageRecord(
        provider="gemini", model="gemini-3.8-flash", input_tokens=10_000, output_tokens=2_000
    )


def _piece_holding(pieces: Sequence[str], end: int) -> int:
    """The index of the piece that holds the text just before offset ``end``."""
    total = 0
    for index, piece in enumerate(pieces):
        total += len(piece)
        if total >= end:
            return index
    raise ValueError(f"offset {end} is past the streamed text")


class FakeStreamingClient:
    """Streams one prepared answer in pieces; ``generate_text`` answers repairs.

    ``streamed`` is the answer, cut into random pieces by ``seed``, or the pieces
    themselves. ``sent`` counts the pieces handed out so far, so a test can tell which
    piece a partial followed.
    """

    def __init__(
        self,
        streamed: str | Sequence[str],
        *repairs: str,
        seed: int = 1,
        fail_after: int | None = None,
    ) -> None:
        self.pieces = _chunks(streamed, seed) if isinstance(streamed, str) else list(streamed)
        self.repairs = list(repairs)
        self.fail_after = fail_after
        self.sent = 0
        self.stream_calls = 0
        self.generate_calls = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.generate_calls += 1
        text = self.repairs.pop(0)
        return ProviderTextResult(text=text, run=ProviderRunResult(usage=_usage(), raw_text=text))

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        self.stream_calls += 1
        for index, piece in enumerate(self.pieces):
            if self.fail_after is not None and index >= self.fail_after:
                raise TimeoutError("the provider stopped answering")
            self.sent += 1
            yield piece
        yield ProviderRunResult(usage=_usage(), raw_text="".join(self.pieces))


class FakeTextClient:
    """No ``stream_text``: the stream falls back to one final result."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.calls = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.calls += 1
        return ProviderTextResult(text=self.text, run=ProviderRunResult(usage=_usage()))


def _components(document: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        component["id"]: component
        for component in document["body"]["messages"][0]["createSurface"]["components"]
    }


def _views(document: dict[str, Any]) -> dict[str, Any]:
    """The values the body's components show, by view id."""
    data_model = document["body"]["messages"][0]["createSurface"]["dataModel"]
    views: dict[str, Any] = data_model["data"]["views"]
    return views


def _split(items: list[Any]) -> tuple[list[ReportPartial], ReportOutput]:
    *partials, final = items
    assert isinstance(final, ReportOutput)
    assert all(isinstance(item, ReportPartial) for item in partials)
    return partials, final


def _written(partials: list[Any]) -> list[int]:
    return [partial.sections_written for partial in partials]


def _assert_partials_grow_under_the_final(
    partials: list[ReportPartial], final: ReportOutput
) -> None:
    """Each partial is the final report cut after its last section, with nothing moved."""
    final_json = final.document.model_dump(mode="json")
    final_components = _components(final_json)
    final_views = _views(final_json)
    shown = [(partial.sections_written, len(partial.document["issues"])) for partial in partials]
    for before, after in zip(shown, shown[1:]):
        assert after != before and after[0] >= before[0] and after[1] >= before[1], (
            "each partial adds a section or an issue and drops neither"
        )
    for partial in partials:
        document = partial.document
        validate_report_document(document)
        written = partial.sections_written
        assert written == len(document["sections"])
        assert document["sections"] == final_json["sections"][:written], (
            "the table of contents lists only the sections written so far, pointing where the "
            "final report points"
        )
        assert document["issues"] == final_json["issues"][: len(document["issues"])]
        assert "Partial:" in (document["provenance"]["note"] or "")
        assert document["body"]["surface_id"] == final_json["body"]["surface_id"]
        for component_id, component in _components(document).items():
            if component_id == "root":
                continue  # the root lists only the sections written so far
            assert final_components[component_id] == component, (
                f"{component_id} changed between a partial and the final report"
            )
        for view_id, view in _views(document).items():
            assert final_views[view_id] == view, f"{view_id} changed before the final report"


# --- The offline engine ----------------------------------------------------------------


def test_the_offline_engine_streams_the_sample_section_by_section() -> None:
    request = offline_sample_request(SAMPLE_ID)
    partials, final = _split(list(stream_report(request, _offline())))
    # The last section's end tag comes in the same piece as the root's, so that section
    # arrives with the checked result.
    assert _written(partials) == [1, 2, 3, 4]
    assert [section.title for section in final.document.sections] == SECTION_TITLES
    _assert_partials_grow_under_the_final(partials, final)
    final_issues = final.document.model_dump(mode="json")["issues"]
    assert len(final_issues) == 2
    for partial in partials:
        assert partial.document["provenance"]["method"] == "offline_compile"
        assert partial.document["provenance"]["model_run"] is None
        # Both issues are written before the first section, so every partial carries both.
        assert partial.document["issues"] == final_issues
    reference = create_report(request, _offline())
    assert isinstance(reference, ReportOutput)
    assert final.document == reference.document
    assert final.run.method == "offline_compile" and final.run.calls == []


def test_the_offline_template_for_any_other_input_streams_too() -> None:
    request = offline_sample_request(SAMPLE_ID).model_copy(
        update={"question": "What changed on the 24th?"}
    )
    partials, final = _split(list(stream_report(request, _offline())))
    assert final.document.title.startswith("Offline draft:")
    assert len(final.document.sections) >= 2
    assert _written(partials) == list(range(1, len(final.document.sections)))
    _assert_partials_grow_under_the_final(partials, final)


# --- A model answer, streamed ------------------------------------------------------------


@pytest.mark.parametrize("seed", [1, 2, 3, 7, 11])
def test_a_streamed_model_answer_yields_the_same_result_as_a_plain_call(seed: int) -> None:
    request = offline_sample_request(SAMPLE_ID)
    client = FakeStreamingClient(_answer(), seed=seed)
    partials, final = _split(list(stream_report(request, _model(), client=client)))

    assert client.stream_calls == 1
    assert client.generate_calls == 0, "the streamed text is reused; the model is not asked twice"
    # A section is shown once its end tag arrives. When the root's end tag comes in the
    # same piece as the last section's, the result follows at once instead.
    text = "".join(client.pieces)
    last_section = _piece_holding(client.pieces, text.rindex("</ui-column>") + len("</ui-column>"))
    root = _piece_holding(client.pieces, text.rindex("</ui-surface>") + len("</ui-surface>"))
    assert _written(partials) == ([1, 2, 3, 4, 5] if last_section < root else [1, 2, 3, 4])
    _assert_partials_grow_under_the_final(partials, final)
    for partial in partials:
        assert partial.document["provenance"]["method"] == "model"

    reference = create_report(request, _model(), client=FakeTextClient(_answer()))
    assert isinstance(reference, ReportOutput)
    ours = final.document.model_dump(mode="json")
    theirs = reference.document.model_dump(mode="json")
    # Each model run has its own id; everything the reader sees is the same.
    ours["provenance"]["model_run"].pop("run_id")
    theirs["provenance"]["model_run"].pop("run_id")
    assert ours == theirs
    assert (final.answer, final.lpml) == (reference.answer, reference.lpml)
    assert (final.data, final.calculations) == (reference.data, reference.calculations)
    assert final.reads == reference.reads
    assert final.run.repair_count == 0
    assert [call.kind for call in final.run.calls] == ["first"]
    assert final.run.calls[0].raw_text == _answer()
    assert final.run.calls[0].usage.output_tokens == 2_000
    assert "first_call" in final.run.timings_ms


def test_partials_keep_one_surface_id_and_the_component_ids_already_shown() -> None:
    """A renderer swaps each partial for the next without remounting a section on screen."""
    request = offline_sample_request(SAMPLE_ID)
    client = FakeStreamingClient(_answer())
    partials, final = _split(list(stream_report(request, _model(), client=client)))
    assert len(partials) >= 2

    # The id is fixed by the input and the title, both known before the first section.
    surface_id = report_surface_id(request, final.document.title)
    assert {partial.document["body"]["surface_id"] for partial in partials} == {surface_id}
    assert final.document.body.surface_id == surface_id
    for earlier, later in zip(partials, partials[1:]):
        before, after = _components(earlier.document), _components(later.document)
        assert set(before) < set(after)
        for component_id, component in before.items():
            if component_id != "root":
                assert after[component_id] == component, f"{component_id} changed"
        shown = before["root"]["children"]
        assert after["root"]["children"][: len(shown)] == shown
        later_views = _views(later.document)
        for view_id, view in _views(earlier.document).items():
            assert later_views[view_id] == view, f"{view_id} changed"


def _small_request() -> ReportRequest:
    return ReportRequest(
        question="How did the stores do this week?",
        locale="en",
        data={
            "sales": {"this_week": 120000, "last_week": 100000},
            "stores": [{"name": "North", "sales": 70000}, {"name": "South", "sales": 50000}],
        },
    )


SMALL_HEAD = '<ui-surface title="Sales rose this week">'
SUMMARY = (
    '<ui-column><ui-title id="summary" value="Summary" role="title" />'
    '<ui-text value="Sales were higher than last week." />'
    '<ui-stat label="Sales this week" value="{$/sales/this_week}" /></ui-column>'
)
STORES_HEADING = '<ui-column><ui-title id="stores" value="Each store" role="title" />'
STORES_REST = (
    '<ui-comparison source="{$/stores}" label-path="name"><data-field path="sales" label="Sales" />'
    "</ui-comparison></ui-column></ui-surface>"
)
ISSUE_MESSAGE = "The data has no store figures for last week, so it cannot say which store grew."
ISSUE = f'<report-issue kind="missing_context" message="{ISSUE_MESSAGE}" />'


def test_an_issue_written_between_sections_emits_a_partial_with_the_same_sections() -> None:
    """The partials carry every issue written so far; a new one alone is worth a new partial."""
    client = FakeStreamingClient([SMALL_HEAD + SUMMARY, ISSUE, STORES_HEADING, STORES_REST])
    partials, final = _split(list(stream_report(_small_request(), _model(), client=client)))
    assert [
        (partial.sections_written, [issue["message"] for issue in partial.document["issues"]])
        for partial in partials
    ] == [(1, []), (1, [ISSUE_MESSAGE])]
    _assert_partials_grow_under_the_final(partials, final)
    assert [issue.message for issue in final.document.issues] == [ISSUE_MESSAGE]


@pytest.mark.parametrize(
    ("first", "second", "ids"),
    [("结论", "门店", ["section-1", "section-2"]), ("summary", "summary", ["summary", "section-2"])],
)
def test_a_renumbered_section_id_is_the_same_in_every_partial_and_the_result(
    first: str, second: str, ids: list[str]
) -> None:
    """A bad or repeated section id is renamed from the section and the ones before it, so a
    section shown under one id keeps it in the final report, and no repair is called."""
    text = (
        THREE_SECTIONS.replace('id="summary"', f'id="{first}"').replace('id="north"', f'id="{second}"')
    )
    client = FakeStreamingClient(_chunks(text, 3, high=12))
    partials, final = _split(list(stream_report(_small_request(), _model(), client=client)))
    final_ids = [section.id for section in final.document.sections]
    assert final_ids == [*ids, "south", "stores"]
    assert [[section["id"] for section in partial.document["sections"]] for partial in partials] == [
        final_ids[:1],
        final_ids[:2],
        final_ids[:3],
    ]
    _assert_partials_grow_under_the_final(partials, final)
    assert client.generate_calls == 0 and final.run.repair_count == 0


def test_an_issue_the_document_would_refuse_stops_the_partials_and_goes_to_the_repair() -> None:
    """A message of only wide spaces fails the document's rule; the stream keeps going to the
    result instead of ending in an unhandled error, and the repair fixes the answer."""
    blank = '<report-issue kind="missing_context" message="\u3000" />'
    client = FakeStreamingClient(
        [SMALL_HEAD + SUMMARY, blank, STORES_HEADING, STORES_REST], SMALL_HEAD + SUMMARY + STORES_HEADING + STORES_REST
    )
    partials, final = _split(list(stream_report(_small_request(), _model(), client=client)))
    assert _written(partials) == [1]
    assert final.run.repair_count == 1 and final.run.repair_error is not None
    assert final.run.repair_error.startswith("parse:") and "needs message" in final.run.repair_error


def test_an_issue_before_the_first_section_does_not_hold_the_sections_back() -> None:
    """A section is finished once its end tag arrives, whatever came before it.

    The prompt asks for the issues the model already knows before the first section, so
    most answers open with one.
    """
    client = FakeStreamingClient([SMALL_HEAD + ISSUE + SUMMARY + STORES_HEADING, STORES_REST])
    seen: list[tuple[int, int, int]] = []
    for item in stream_report(_small_request(), _model(), client=client):
        if isinstance(item, ReportPartial):
            seen.append((client.sent, item.sections_written, len(item.document["issues"])))
    assert seen == [(1, 1, 1)]


def test_a_piece_that_closes_one_section_and_opens_the_next_still_shows_the_first() -> None:
    """One delta can end a section, start the next and open an element inside it.

    The partial closes only what was open where the first section ended. Closing the
    element opened after it too would make the partial unreadable, and the first section
    would not appear before the result.
    """
    pieces = [
        SMALL_HEAD + SUMMARY.removesuffix("</ui-column>"),
        "</ui-column>" + STORES_HEADING + "<ui-row>",
        '<ui-stat label="North" value="{$/stores/0/sales}" />'
        '<ui-stat label="South" value="{$/stores/1/sales}" /></ui-row></ui-column></ui-surface>',
    ]
    client = FakeStreamingClient(pieces)
    seen: list[tuple[int, int]] = []
    items: list[Any] = []
    for item in stream_report(_small_request(), _model(), client=client):
        items.append(item)
        if isinstance(item, ReportPartial):
            seen.append((client.sent, item.sections_written))
    assert seen == [(2, 1)]
    partials, final = _split(items)
    _assert_partials_grow_under_the_final(partials, final)
    assert final.run.repair_count == 0


def test_a_client_without_streaming_yields_only_the_final_result() -> None:
    client = FakeTextClient(_answer())
    items = list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client))
    assert len(items) == 1 and isinstance(items[0], ReportOutput)
    assert client.calls == 1


# --- Failures and the repair ---------------------------------------------------------------


BUTTON = '<ui-button label="Export" action="export" />'


def _button_after_heading(text: str, title: str) -> str:
    marker = f'value="{title}" role="title" />'
    assert text.count(marker) == 1
    return text.replace(marker, marker + BUTTON, 1)


def _unknown_field(text: str) -> str:
    known = '<data-field path="current" label="24 Sep" previous="previous" />'
    assert text.count(known) == 1
    return text.replace(known, known.replace('path="current"', 'path="no_such_field"'), 1)


@pytest.mark.parametrize(
    ("break_answer", "shown", "said"),
    [
        (
            lambda text: _button_after_heading(text, "Summary"),
            [],
            "<ui-button> is not allowed",
        ),
        (_unknown_field, [1], 'no row has a field "no_such_field"'),
        (
            lambda text: _button_after_heading(text, "Which channel moved profit"),
            [1, 2],
            "<ui-button> is not allowed",
        ),
    ],
    ids=["first-section", "second-section-data", "third-section"],
)
def test_a_section_that_fails_a_check_stops_the_partials_before_it(
    break_answer: Callable[[str], str], shown: list[int], said: str
) -> None:
    """The partials run the final answer's checks and data reading on every section."""
    client = FakeStreamingClient(break_answer(_answer()), _answer())
    partials, final = _split(
        list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client))
    )
    assert _written(partials) == shown
    assert client.generate_calls == 1
    assert final.run.repair_count == 1
    assert final.run.repair_error is not None
    assert final.run.repair_error.startswith("body:") and said in final.run.repair_error
    assert [call.kind for call in final.run.calls] == ["first", "repair"]
    assert [section.title for section in final.document.sections] == SECTION_TITLES


def test_the_streamed_answer_is_provisional_and_the_result_wins() -> None:
    first_paragraph = (
        "Compared with 23 Sep, sales before refunds on 24 Sep rose from SGD 10,000 to SGD "
        "12,000, but contribution profit fell from SGD 3,000 to SGD 2,400."
    )
    assert first_paragraph in _answer()
    reworded = _answer().replace(first_paragraph, "Profit fell while sales rose.", 1)
    client = FakeStreamingClient(
        _button_after_heading(reworded, "Which channel moved profit"), _answer()
    )
    partials, final = _split(
        list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client))
    )
    assert _written(partials) == [1, 2]
    assert {partial.answer for partial in partials} == {"Profit fell while sales rose."}
    # The repair rewrote the first section, so the checked result's answer differs.
    assert final.run.repair_count == 1
    assert final.answer == first_paragraph


def _cut_after_section(text: str, title: str) -> str:
    """The answer up to the end tag of one section: it stops before the next one starts."""
    heading = text.index(f'value="{title}" role="title" />')
    return text[: text.index("</ui-column>", heading) + len("</ui-column>")]


def test_a_truncated_stream_keeps_its_partials_and_the_repair_finishes_the_report() -> None:
    cut = _cut_after_section(_answer(), "Which channel moved profit")
    client = FakeStreamingClient(cut, _answer())
    partials, final = _split(
        list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client))
    )
    # The third section ended before the answer stopped, so it was shown.
    assert _written(partials) == [1, 2, 3]
    assert final.run.repair_count == 1
    assert final.run.repair_error is not None and final.run.repair_error.startswith("parse:")
    assert final.run.calls[0].raw_text == cut
    assert [section.title for section in final.document.sections] == SECTION_TITLES


def test_a_truncated_stream_whose_repair_fails_raises_after_its_partials() -> None:
    cut = _cut_after_section(_answer(), "Key measures on one basis")
    client = FakeStreamingClient(cut, "still not a report")
    items: list[Any] = []
    with pytest.raises(ReportGenerationError) as caught:
        for item in stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client):
            items.append(item)
    assert all(isinstance(item, ReportPartial) for item in items)
    assert _written(items) == [1, 2]
    assert caught.value.stage == "parse"
    assert [call.kind for call in caught.value.run.calls] == ["first", "repair"]


class CeilingClient(FakeStreamingClient):
    """Thinks through the whole output ceiling and streams no text at all."""

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        self.stream_calls += 1
        usage = UsageRecord(
            provider="gemini", model="gemini-3.8-flash", input_tokens=9_000,
            output_tokens=16_000, reasoning_tokens=16_000, estimated_cost_usd=0.0668,
        )
        yield ProviderRunResult(usage=usage, raw_text="", output_truncated=True)


def test_a_stream_that_thinks_through_the_ceiling_fails_as_truncated_without_a_repair() -> None:
    client = CeilingClient([], "never asked")
    with pytest.raises(ProviderOutputTruncated) as caught:
        list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client))
    assert client.generate_calls == 0, "a repair would hit the same ceiling and bill again"
    assert "16000 of 16000 output tokens went to reasoning" in str(caught.value)
    assert "Send less material" in str(caught.value)
    # The billed call travels with the error, so it can still be counted.
    assert caught.value.usage is not None and caught.value.usage.estimated_cost_usd == 0.0668


def test_a_cut_stream_that_fails_the_checks_ends_at_the_ceiling_without_a_repair() -> None:
    """A repair would write as much again and hit the same ceiling (live-model design 4)."""
    cut = _cut_after_section(_answer(), "What looks unusual in paid ads")

    class CutClient(FakeStreamingClient):
        def stream_text(
            self, developer_prompt: str, user_prompt: str
        ) -> Iterator[str | ProviderRunResult]:
            self.stream_calls += 1
            yield cut
            yield ProviderRunResult(usage=_usage(), raw_text=cut, output_truncated=True)

    client = CutClient([], _answer())
    partials: list[Any] = []
    with pytest.raises(ProviderOutputTruncated, match="before finishing the report") as raised:
        for item in stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client):
            partials.append(item)
    # The one piece shows every section that ended in it.
    assert _written(partials) == [4]
    assert client.generate_calls == 0, "no repair"
    assert raised.value.usage == _usage(), "the cut call was billed"


def test_a_provider_failure_mid_stream_propagates_after_the_partials() -> None:
    client = FakeStreamingClient(_answer(), seed=3, fail_after=150)
    items: list[Any] = []
    with pytest.raises(TimeoutError):
        for item in stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client):
            items.append(item)
    assert items, "the sections finished before the failure were shown"
    assert all(isinstance(item, ReportPartial) for item in items)
    assert client.generate_calls == 0


# --- Each section is checked once ---------------------------------------------------------
#
# A partial checks the section it adds on its own, and the root's layer (its list of
# sections); a section already shown is never compiled or checked again (decided
# 2026-10-10). The final answer keeps the whole check.


def test_sections_checked_one_by_one_compile_to_the_whole_body() -> None:
    """``prepare_section`` and ``nodes_before`` give each section the whole body's ids and values."""
    from littlepress_atlas import atlas_core_icon_names
    from littlepress_generation.report.offline import offline_answer
    from littlepress_generation.report.workflow import (
        compile_report_body,
        prepare_body,
        prepare_section,
        read_answer,
        report_settings,
    )

    sample = offline_sample_request(SAMPLE_ID)
    other = sample.model_copy(update={"question": "What changed on the 24th?"})
    settings = report_settings(_model())
    icons = tuple(atlas_core_icon_names())
    for request, text, offline in ((sample, _answer(), False), (other, offline_answer(other)[0], True)):
        whole, _ = read_answer(text, request)
        assert isinstance(whole, ReportMarkup)
        body = prepare_body(whole, request, offline=offline)
        _compiled, fields = compile_report_body(
            request, whole.title, body.data, body.lpml, settings, icons,
            report_id="report.whole", sections=body.sections, issues=[],
        )
        expected = _components(fields)
        expected.pop("root")
        expected_views = _views(fields)

        sections, _ = read_answer(text, request)
        assert isinstance(sections, ReportMarkup)
        assert len(sections.root) >= 2
        components: dict[str, dict[str, Any]] = {}
        views: dict[str, Any] = {}
        tables: list[Any] = []
        before = 0
        for index, section in enumerate(sections.root):
            prepared = prepare_section(
                sections.title, section, index + 1, request,
                tables=tables, offline=offline,
            )
            tables += prepared.tables
            _compiled, part = compile_report_body(
                request, sections.title, prepared.data, prepared.lpml, settings, icons,
                report_id="report.part", sections=prepared.sections, issues=[], nodes_before=before,
            )
            own = {key: value for key, value in _components(part).items() if key != "root"}
            components.update(own)
            views.update(_views(part))
            templates = {
                component["children"]["componentId"]
                for component in own.values()
                if isinstance(component.get("children"), dict)
            }
            before += sum(1 for component_id in own if component_id not in templates)
        assert components == expected
        assert views == expected_views


STREAMING = "littlepress_generation.report.streaming"


class _Recorder:
    """Wraps a function and records the section ids each call was given."""

    def __init__(self, function: Callable[..., Any], read: Callable[..., list[str]]) -> None:
        self.function = function
        self.read = read
        self.calls: list[list[str]] = []

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        result = self.function(*args, **kwargs)
        self.calls.append(self.read(args, kwargs, result))
        return result


def test_each_section_is_checked_once_while_the_answer_streams(monkeypatch: pytest.MonkeyPatch) -> None:
    from littlepress_generation.report import workflow

    prepared = _Recorder(
        workflow.prepare_section, lambda args, kwargs, result: [i for i, _t in result.sections]
    )
    compiled = _Recorder(
        workflow.compile_report_body, lambda args, kwargs, result: [i for i, _t in kwargs["sections"]]
    )
    monkeypatch.setattr(f"{STREAMING}.prepare_section", prepared)
    monkeypatch.setattr(f"{STREAMING}.compile_report_body", compiled)
    client = FakeStreamingClient(_answer(), seed=5)
    partials, final = _split(list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client)))
    shown = [section["id"] for section in partials[-1].document["sections"]]
    assert len(shown) >= 4
    # Every partial section went through the checks and the compiler once, alone.
    assert prepared.calls == [[section_id] for section_id in shown]
    assert compiled.calls == [[section_id] for section_id in shown]
    _assert_partials_grow_under_the_final(partials, final)


THREE_SECTIONS = (
    SMALL_HEAD
    + SUMMARY
    + '<ui-column><ui-title id="north" value="North" role="title" />'
    '<ui-stat label="North" value="{$/stores/0/sales}" /></ui-column>'
    '<ui-column><ui-title id="south" value="South" role="title" />'
    '<ui-stat label="South" value="{$/stores/1/sales}" /></ui-column>'
    + STORES_HEADING
    + STORES_REST
)


def test_a_later_section_without_a_sentence_still_streams() -> None:
    """Only the first section must say something in a ``ui-text``; the others are checked
    alone, so the first stands in front of them for that rule."""
    client = FakeStreamingClient(_chunks(THREE_SECTIONS, 3, high=12))
    partials, final = _split(list(stream_report(_small_request(), _model(), client=client)))
    assert _written(partials) == [1, 2, 3]
    assert final.run.repair_count == 0
    _assert_partials_grow_under_the_final(partials, final)


@pytest.mark.parametrize(
    ("change", "said"),
    [
        # A repeated id is renamed instead (test_a_renumbered_section_id_...); a title is read.
        (('value="South" role', 'value="North" role'), "section title 'North' is used more than once"),
    ],
    ids=["title"],
)
def test_a_section_repeating_an_earlier_one_stops_the_partials(change: tuple[str, str], said: str) -> None:
    """The third section repeats the second, not the first: only the root's layer can see it."""
    text = THREE_SECTIONS.replace(*change)
    client = FakeStreamingClient(_chunks(text, 3, high=12), THREE_SECTIONS)
    partials, final = _split(list(stream_report(_small_request(), _model(), client=client)))
    assert _written(partials) == [1, 2]
    for partial in partials:
        validate_report_document(partial.document)
    assert final.run.repair_count == 1 and said in (final.run.repair_error or "")


def test_each_partial_is_its_own_copy() -> None:
    client = FakeStreamingClient(_answer(), seed=2)
    partials, _final = _split(list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client)))
    first, second = partials[0].document, partials[1].document
    heading = first["sections"][0]["target"]["component_id"]
    _components(first)[heading]["text"] = "changed"
    _views(first).clear()
    first["sections"][0]["title"] = "changed"
    assert _components(second)[heading]["text"] == "Summary"
    assert _views(second)
    assert second["sections"][0]["title"] == "Summary"


def test_a_snapshot_without_another_section_is_not_read_again(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sections at depth 3 give a snapshot at every element; only a new section is read."""
    from littlepress_generation.report.normalize import normalize_markup

    reads: list[int] = []

    def counted(markup: str, data: Any) -> Any:
        reads.append(1)
        return normalize_markup(markup, data)

    monkeypatch.setattr(f"{STREAMING}.normalize_markup", counted)
    text = _answer()
    no_issues = "\n".join(line for line in text.splitlines() if not line.startswith("<report-issue"))
    client = FakeStreamingClient(list(no_issues), seed=1)
    partials, final = _split(list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client)))
    assert _written(partials) == [1, 2, 3, 4]
    assert final.run.repair_count == 0
    # One read per section that starts (five), not one per element (over sixty).
    assert len(reads) <= 5 + 1  # the final answer reads it once more


def test_sections_wrapped_in_one_extra_column_still_stream() -> None:
    """The reader removes the extra column, so every snapshot is read, and sections appear."""
    head, rest = _answer().split("\n", 1)
    sections = "\n".join(line for line in rest.splitlines() if not line.startswith("<report-issue"))
    wrapped = head + "<ui-column>" + sections.removesuffix("</ui-surface>").rstrip() + "</ui-column></ui-surface>"
    client = FakeStreamingClient(wrapped, seed=4)
    partials, final = _split(list(stream_report(offline_sample_request(SAMPLE_ID), _model(), client=client)))
    assert _written(partials) == [1, 2, 3, 4]
    assert final.run.repair_count == 0 and any("extra ui-column" in note for note in final.run.warnings)
    _assert_partials_grow_under_the_final(partials, final)


# --- What a partial checks on its own ------------------------------------------------------

_SALES = {"stores": [{"name": "North", "sales": 5, "sales_last_week": 4}, {"name": "South", "sales": 3, "sales_last_week": 4}]}


def _section(section_id: str, title: str, text: str) -> str:
    return f'<ui-column><ui-title id="{section_id}" value="{title}" role="title" /><ui-text value="{text}" /></ui-column>'


_PLAIN = (
    '<ui-surface title="North sold more than South">'
    + _section("summary", "Summary", "North sold more than South.")
    + _section("detail", "Detail", "South fell.")
    + "</ui-surface>"
)


def _partials_of(answer: str, data: dict[str, Any] = _SALES) -> list[ReportPartial]:
    request = ReportRequest.model_validate({"question": "How did sales go?", "locale": "en", "data": data})
    client = FakeStreamingClient([answer[i : i + 7] for i in range(0, len(answer), 7)], _PLAIN)
    return [item for item in stream_report(request, _model(), client=client) if isinstance(item, ReportPartial)]


def test_an_issue_with_an_internal_word_is_never_shown_in_a_partial() -> None:
    """A new issue gets the word checks once, as a section does; the final check would send it back."""
    answer = (
        '<ui-surface title="North sold more than South">' + _section("summary", "Summary", "North sold more than South.")
        + '<report-issue kind="conflict" message="The sales_last_week field disagrees with the answer." />'
        + _section("detail", "Detail", "South fell.") + "</ui-surface>"
    )
    partials = _partials_of(answer)
    assert partials and all(partial.document["issues"] == [] for partial in partials)


def test_a_wrapper_that_stops_applying_stops_the_partials() -> None:
    """The extra column is removed only while it holds nothing but sections; once it does not,
    the shown sections read differently and no partial repeats or builds on them."""
    answer = (
        '<ui-surface title="North sold more than South"><ui-column>'
        + _section("summary", "Summary", "North sold more than South.") + _section("detail", "Detail", "South fell.")
        + _section("more", "More", "More text.") + '<ui-text value="A closing line inside the wrapper." /></ui-column>'
        + '<report-issue kind="missing_context" message="No costs by store." />'
        + _section("last", "Last", "Last text.") + "</ui-surface>"
    )
    assert _written(_partials_of(answer)) == [1, 2]


def test_list_templates_keep_the_ids_the_whole_body_gives_them() -> None:
    data = {
        "items": [{"id": "a", "title": "First"}, {"id": "b", "title": "Second"}],
        "events": [{"title": "Launch", "detail": "Day one", "state": "done"}, {"title": "Review", "detail": "Day two", "state": "pending"}],
    }
    request = ReportRequest.model_validate({"question": "What happened?", "locale": "en", "data": data})
    answer = (
        '<ui-surface title="What happened this week in the launch log">'
        '<ui-column><ui-title id="summary" value="Summary" role="title" /><ui-text value="Two things happened." />'
        '<ui-result-list source="{$/items}" id-path="id" title-path="title" /></ui-column>'
        '<ui-column><ui-title id="timeline" value="Timeline" role="title" /><ui-text value="In order." />'
        '<ui-timeline source="{$/events}" /></ui-column>'
        '<ui-column><ui-title id="next" value="Next" role="title" /><ui-text value="Then more." />'
        '<ui-result-list source="{$/items}" id-path="id" title-path="title" /></ui-column></ui-surface>'
    )
    client = FakeStreamingClient([answer[i : i + 9] for i in range(0, len(answer), 9)])
    partials, final = _split(list(stream_report(request, _model(), client=client)))
    assert _written(partials) == [1, 2]
    _assert_partials_grow_under_the_final(partials, final)
