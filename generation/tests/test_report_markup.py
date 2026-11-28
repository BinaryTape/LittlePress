"""Reading the model's answer: one report.

The model returns one XML element and nothing else (generation output design, section 3).
These tests pin what is read, what one-way mistakes are fixed without a repair, and what
goes back to the model.
"""

from __future__ import annotations

import re

import pytest

from littlepress_generation.report.markup import (
    ReportMarkup,
    ReportMarkupError,
    ReportMarkupIncomplete,
    extract_report_markup,
    parse_report_markup,
)
from littlepress_generation.report.normalize import normalize_markup

REPORT = (
    '<ui-surface title="Sales rose, profit fell">'
    '<report-issue kind="conflict" message="The answer says profit rose; the data shows it fell." />'
    '<ui-column><ui-title id="summary" value="Summary" role="title" /><ui-text value="Sales rose." /></ui-column>'
    '<report-issue kind="missing_context">No breakdown by store.</report-issue>'
    "</ui-surface>"
)


def test_the_root_element_is_taken_out_of_fences_and_commentary() -> None:
    text = f"Here is the report:\n```xml\n{REPORT}\n```\nThat is all."
    assert extract_report_markup(text) == REPORT


def test_an_answer_with_no_root_or_a_root_that_never_closes_is_named() -> None:
    with pytest.raises(ReportMarkupError, match="Return exactly one <ui-surface"):
        extract_report_markup('{"report_plan": {}, "report_lpml": "..."}')
    with pytest.raises(ReportMarkupIncomplete, match="never closes"):
        extract_report_markup(REPORT[:-20])


def test_a_report_keeps_its_title_and_every_issue_in_order_and_compiles_only_sections() -> None:
    parsed = parse_report_markup(REPORT)
    assert isinstance(parsed, ReportMarkup)
    assert parsed.title == "Sales rose, profit fell"
    assert [(issue.kind, issue.message) for issue in parsed.issues] == [
        ("conflict", "The answer says profit rose; the data shows it fell."),
        ("missing_context", "No breakdown by store."),
    ]
    assert [child.tag for child in parsed.root] == ["ui-column"]


@pytest.mark.parametrize(
    ("markup", "reason"),
    [
        ("<ui-surface><ui-column /></ui-surface>", 'needs title="..."'),
        ('<ui-surface title="{$/title}"><ui-column /></ui-surface>', "never a binding"),
        ('<ui-surface title="T" state="success"><ui-column /></ui-surface>', "takes only title"),
        ('<ui-surface title="T"><ui-text value="x" /></ui-surface>', "Put it inside a section"),
        ('<ui-surface title="T"></ui-surface>', "at least one <ui-column>"),
        ('<ui-surface title="T"><report-issue kind="risk" message="x" /><ui-column /></ui-surface>', "kind is conflict or missing_context"),
        ('<ui-surface title="T"><report-issue kind="conflict" /><ui-column /></ui-surface>', "needs message"),
        ("<ui-card />", "must be <ui-surface>"),
        ('<?xml version="1.0"?><ui-surface title="T"><ui-column /></ui-surface>', "processing instructions"),
    ],
)
def test_what_the_parser_refuses_is_named_for_the_repair(markup: str, reason: str) -> None:
    with pytest.raises(ReportMarkupError, match=re.escape(reason)):
        parse_report_markup(markup)


def test_a_bare_ampersand_and_one_extra_wrapping_column_are_fixed_without_a_repair() -> None:
    wrapped = (
        '<ui-surface title="R&D spend"><report-issue kind="conflict" message="x" /><ui-column>'
        '<ui-column><ui-title id="a" value="A" role="title" /><ui-text value="R&D rose." /></ui-column>'
        '<ui-column><ui-title id="b" value="B" role="title" /><ui-text value="b" /></ui-column>'
        "</ui-column></ui-surface>"
    )
    fixed, notes = normalize_markup(wrapped, None)
    parsed = parse_report_markup(fixed)
    assert isinstance(parsed, ReportMarkup) and parsed.title == "R&D spend"
    assert len(parsed.root) == 2 and len(parsed.issues) == 1
    assert len(notes) == 2


def test_a_less_than_sign_in_an_attribute_is_escaped_without_a_repair() -> None:
    """The prompt itself writes op="<="; XML allows no "<" in an attribute value, and a whole
    answer failed to parse on it twice (2026-10-10)."""
    markup = (
        '<ui-surface title="T"><ui-column><ui-title id="a" value="A" role="title" /><ui-text value="Under 5% & falling" />'
        '<ui-comparison source="{$/rows}" label-path="name"><data-filter path="sales" op="<=" value="6" />'
        '<data-highlight path="sales" op=\'<\' value="6" /><data-field path="sales" label="Sales" /></ui-comparison>'
        "</ui-column></ui-surface>"
    )
    fixed, notes = normalize_markup(markup, None)
    parsed = parse_report_markup(fixed)
    assert isinstance(parsed, ReportMarkup)
    [table] = parsed.root.iter("ui-comparison")
    assert [child.get("op") for child in table] == ["<=", "<", None]
    assert "An attribute value held a '<'; LittlePress escaped it as &lt;." in notes


def test_a_less_than_sign_is_escaped_whatever_the_layout_of_the_attributes() -> None:
    layouts = ['<data-filter\n  path="sales"\n  op="<"\n  value="6"\n/>', '<data-filter path="sales"  op="<="  value="6" />']
    for filter_tag in layouts:
        markup = (
            '<ui-surface title="T"><ui-column><ui-title id="a" value="A" role="title" /><ui-text value="x" />'
            f'<ui-comparison source="{{$/rows}}" label-path="name">{filter_tag}<data-field path="sales" label="Sales" />'
            "</ui-comparison></ui-column></ui-surface>"
        )
        fixed, _notes = normalize_markup(markup, None)
        assert isinstance(parse_report_markup(fixed), ReportMarkup), filter_tag


def test_only_section_headings_keep_an_id() -> None:
    """Only section headings keep an id; a column's or any other element's is dropped."""
    markup = (
        '<ui-surface title="T"><ui-column id="summary-column"><ui-title id="summary" value="A" role="title" /><ui-text id="lead" value="x" />'
        '<ui-title id="aside" value="More" role="heading" /></ui-column>'
        '<ui-column><ui-title id="b" value="B" role="title" /><ui-text value="y" /></ui-column></ui-surface>'
    )
    fixed, notes = normalize_markup(markup, None)
    parsed = parse_report_markup(fixed)
    assert isinstance(parsed, ReportMarkup)
    ids = [(element.tag, element.get("id")) for element in parsed.root.iter() if element.get("id") is not None]
    assert ids == [("ui-title", "summary"), ("ui-title", "b")]
    assert notes == ["3 element(s) other than section headings had an id; LittlePress dropped it."]


def test_a_section_heading_without_an_id_gets_one_numbered_as_the_checks_number_sections() -> None:
    """An issue is not a section, so the first column is section 1; spaces around a valid id
    are the same id and leave no note."""
    markup = (
        '<ui-surface title="T"><report-issue kind="conflict" message="x" /><ui-column><ui-title value="A" role="title" />'
        '<ui-text value="x" /></ui-column><ui-column><ui-title id=" b " value="B" role="title" /><ui-text value="y" />'
        "</ui-column></ui-surface>"
    )
    fixed, notes = normalize_markup(markup, None)
    parsed = parse_report_markup(fixed)
    assert isinstance(parsed, ReportMarkup)
    assert [column[0].get("id") for column in parsed.root] == ["section-1", "b"]
    assert notes == [
        "1 section id(s) were missing, not a-z, 0-9 and hyphens, or repeated an earlier one; "
        "LittlePress renamed them section-<n>."
    ]


def test_sections_without_ids_inside_one_extra_column_are_unwrapped_and_numbered() -> None:
    """Review, 2026-10-13: without ids the wrapper stayed and the answer cost a repair. An id on
    an inner column (not on its heading) is dropped, and the heading is numbered."""
    markup = (
        '<ui-surface title="T"><ui-column>'
        '<ui-column><ui-title value="A" role="title" /><ui-text value="x" /></ui-column>'
        '<ui-column id="b"><ui-title value="B" role="title" /><ui-text value="y" /></ui-column>'
        "</ui-column></ui-surface>"
    )
    fixed, notes = normalize_markup(markup, None)
    parsed = parse_report_markup(fixed)
    assert isinstance(parsed, ReportMarkup)
    assert [column[0].get("id") for column in parsed.root] == ["section-1", "section-2"]
    assert "The sections sat inside one extra ui-column; LittlePress removed the wrapper." in notes
    assert any("renamed them section-<n>" in note for note in notes)


def test_a_lone_section_column_is_not_mistaken_for_a_wrapper() -> None:
    single = '<ui-surface title="T"><ui-column><ui-title id="a" value="A" role="title" /><ui-text value="x" /></ui-column></ui-surface>'
    fixed, notes = normalize_markup(single, None)
    assert notes == [] and fixed == single


def test_slips_are_read_against_the_hosts_data() -> None:
    fixed, _notes = normalize_markup(
        '<ui-surface title="T"><ui-column><ui-title id="a" value="A" role="title" />'
        '<ui-text>Sales rose.</ui-text><ui-stat label="Sales" value="$/total/sales" /></ui-column></ui-surface>',
        {"total": {"sales": 5}},
    )
    assert 'value="Sales rose."' in fixed and 'value="{$/total/sales}"' in fixed


@pytest.mark.parametrize(
    ("markup", "reason"),
    [
        (
            '<ui-surface title="T"><report-issue kind="conflict" message="\u3000" />'
            '<ui-column><ui-title id="a" value="A" role="title" /></ui-column></ui-surface>',
            "needs message",
        ),
    ],
)
def test_an_issue_the_document_would_refuse_is_sent_back_for_repair(markup: str, reason: str) -> None:
    """A message of only wide spaces is a rule the repair can follow, never an
    unhandled validation error."""
    with pytest.raises(ReportMarkupError, match=re.escape(reason)):
        parse_report_markup(markup)
