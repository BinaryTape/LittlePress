"""Flow Report text checks: ranking claims and internal words (design 10.4).

A superlative about one row is checked against every row the table or chart it names
compares, and words from the data's plumbing (``null``, field names, raw codes, source ids)
must not reach a reader. Every check has a case it must catch and cases it must leave alone.
Unit cases build the compared rows (``CheckTable``) directly; the others read them from a
small body with ``project()``, as ``prepare_body`` does. No test calls a model: the repair
case uses a fake client.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.checks import section_headings
from littlepress_generation.report.markup import ReportMarkup, parse_report_markup
from littlepress_generation.report.models import ReportOutput, ReportRequest
from littlepress_generation.report.narrative import (
    internal_word_errors,
    narrative_errors,
    ranking_errors,
)
from littlepress_generation.report.projection import (
    CheckTable,
    Projection,
    project,
)
from littlepress_generation.report.workflow import create_report


def _table(name: str, fields: list[str], rows: list[tuple[Any, ...]]) -> CheckTable:
    """The rows one component compares, in the shape ``project()`` hands to the check."""
    return CheckTable(
        name=name,
        label="label",
        rows=[dict(zip(["label", *fields], row, strict=True)) for row in rows],
        numbers=fields,
    )


def _check(body: str, request: ReportRequest) -> tuple[Projection, list[str]]:
    """Read a body's values from the request, then check its words, as ``prepare_body`` does."""
    markup = parse_report_markup(body)
    assert isinstance(markup, ReportMarkup)
    section_ids = [section_id for section_id, _title in section_headings(markup.root)]
    projection = project(markup.root, request, markup.title)
    assert projection.errors == []
    return projection, narrative_errors(
        projection.root,
        markup.title,
        section_ids,
        request,
        projection.tables,
        issues=[issue.message for issue in markup.issues],
        labels=projection.labels,
    )


# --- Ranking claims --------------------------------------------------------------------

# The permits-1 shape: SunCoast leads on permits, Angeles on declared value.
CONTRACTOR_TABLE = "section 2: <ui-comparison> (s2_1)"
CONTRACTOR_FIELDS = [
    "permitsQ2", "jobValueQ2Usd", "avgJobValueUsd", "permitChangePct", "permitChange"
]
CONTRACTOR_ROWS = [
    ("SunCoast Residential Solar (mock)", 220, 6_600_000, 30_000, 22.2, 40),
    ("Pacific Rooftop Energy (mock)", 190, 4_750_000, 25_000, -5, -10),
    ("Valley Home Power Co. (mock)", 150, 3_000_000, 25_000, 66.7, 60),
    ("BrightDay Solar (mock)", 118, 2_950_000, 25_000, -1.7, -2),
    ("Canyon Battery & Solar (mock)", 60, 2_100_000, 35_000, 100, 30),
    ("Angeles Commercial Solar Builders (mock)", 45, 9_000_000, 200_000, 12.5, 5),
    ("Mission Solar Services (mock)", 35, 875_000, 25_000, -30, -15),
]


def _rank(text: str, table: CheckTable | None = None) -> list[str]:
    compared = table or _table(CONTRACTOR_TABLE, CONTRACTOR_FIELDS, CONTRACTOR_ROWS)
    return ranking_errors([("section 'answer'", text)], [compared])


def test_a_superlative_about_the_wrong_row_is_refused_without_repeating_the_data() -> None:
    """SunCoast's own value is quoted right, but Angeles has the highest. The error names the
    row and the field the sentence used, never the Host's values: the model has the data."""
    [error] = _rank("Angeles 的平均单件金额 200,000 美元最高，SunCoast 的申报金额 6,600,000 美元最高。")
    assert error.startswith(
        "section 'answer': \"SunCoast 的申报金额 6,600,000 美元最高\" ranks SunCoast first"
    )
    assert f"not the highest 'jobValueQ2Usd' in {CONTRACTOR_TABLE}; another row is." in error
    assert "Angeles Commercial" not in error and "9000000" not in error


def test_english_low_and_either_direction_claims_are_checked() -> None:
    """A "fewest" claim needs the lowest row; "fastest" either end, whose direction depends
    on the measure."""
    # 25,000 is the lowest average, shared by four rows, so Mission is lowest too.
    assert _rank("Mission had the lowest average job value at 25,000 USD.") == []
    [fastest] = _rank("Valley grew fastest at 66.7%.")
    assert "neither the highest nor the lowest 'permitChangePct'" in fastest
    assert "Canyon" not in fastest and "Mission" not in fastest
    [wrong_low] = _rank("Pacific issued the fewest permits (190).")
    assert "not the lowest 'permitsQ2'" in wrong_low and "another row is." in wrong_low
    assert "Mission" not in wrong_low


@pytest.mark.parametrize(
    "text",
    [
        # Right row.
        "Angeles 的平均单件金额 200,000 美元最高。",
        "SunCoast issued the most permits: 220.",
        # A negative value can be the largest drop, and the smallest decline is near zero.
        "Mission fell the most (-30%).",
        "BrightDay had the smallest decline (-1.7%).",
        # Two rows in one clause, or no number.
        "SunCoast (220) and Pacific (190) issued the most permits.",
        "Valley 增长最快。",
        # Top-N, second place, negation, scope, "the first quarter": each would be a wrong
        # ranking if it meant "this row is first".
        "件数最多的三家是 Pacific（190 件）。",
        "Pacific is in the top 3 with 190 permits.",
        "Pacific has the second most permits (190).",
        "Pacific's 190 permits are not the most.",
        "除 Canyon 之外，Valley 增长最快（66.7%）。",
        "Pacific has the highest value among the rows with declared value (4,750,000 USD).",
        # The scope and negation words are read in any case: a sentence may open with them.
        "Among the rows with declared value, Pacific has the highest value (4,750,000 USD).",
        "Except for SunCoast, Pacific has the highest value (4,750,000 USD).",
        "Not the highest: Pacific (4,750,000 USD).",
        "第一季度 Pacific 有 190 件。",
    ],
)
def test_claims_the_check_cannot_read_for_sure_are_left_alone(text: str) -> None:
    """Right claims, and claims that may mean something other than "this row is first"."""
    assert _rank(text) == []


def test_a_number_that_fits_two_fields_is_ambiguous() -> None:
    """Pacific had 190 permits in both quarters, so the claim could be about either field."""
    rows = [
        ("SunCoast Residential Solar (mock)", 200, 220),
        ("Pacific Rooftop Energy (mock)", 190, 190),
        ("Mission Solar Services (mock)", 40, 35),
    ]
    claim = "Pacific 的件数最多（190 件）。"
    assert _rank(claim, _table(CONTRACTOR_TABLE, ["permitsQ1", "permitsQ2"], rows)) == []
    # Either field alone is read for sure, and SunCoast leads in both.
    for index, field in enumerate(["permitsQ1", "permitsQ2"], start=1):
        alone = _table(CONTRACTOR_TABLE, [field], [(row[0], row[index]) for row in rows])
        [error] = _rank(claim, alone)
        assert f"not the highest {field!r} in {CONTRACTOR_TABLE}; another row is." in error


SEGMENT_CHART = "section 1: <ui-chart> (s1_1)"


def _segments(rows: list[tuple[str, float]]) -> CheckTable:
    """One revenue split with its year-on-year growth, the tencent-2026-q2 headline shape."""
    return _table(SEGMENT_CHART, ["yoy_change_pct"], rows)


# The tencent-2026-q2 rows the 2026-10-02 run failed on: "Others" grew 37%, faster than
# every business, because it is a small remainder.
TENCENT_EN = [
    ("Value-added Services (VAS)", 8),
    ("Domestic Games", 17),
    ("International Games", -0.8),
    ("Social Networks", 0.8),
    ("Marketing Services", 22),
    ("FinTech and Business Services", 9),
    ("Others", 37),
]
TENCENT_ZH = [
    ("增值服务", 8),
    ("本土市场游戏", 17),
    ("国际市场游戏", -0.8),
    ("社交网络", 0.8),
    ("营销服务", 22),
    ("金融科技及企业服务", 9),
    ("其他", 37),
]


def test_a_ranking_among_businesses_leaves_the_residual_others_row_out() -> None:
    """Gemini's first answers on tencent-2026-q2 (2026-10-02) were right and were refused."""
    english = _segments(TENCENT_EN)
    assert _rank("Marketing Services grew fastest at 22% year-on-year.", english) == []
    assert _rank("营销服务增速最快（同比22%）。", _segments(TENCENT_ZH)) == []


def test_a_wrong_ranking_among_the_named_rows_still_fails() -> None:
    """Leaving the residual row out does not leave the named rows unchecked."""
    [error] = _rank("Domestic Games grew fastest at 17%.", _segments(TENCENT_EN))
    assert f"neither the highest nor the lowest 'yoy_change_pct' in {SEGMENT_CHART}" in error
    assert "Marketing Services" not in error and "Others" not in error
    [error] = _rank("本土市场游戏增速最快（同比17%）。", _segments(TENCENT_ZH))
    assert "neither the highest nor the lowest" in error
    assert "营销服务" not in error and "其他" not in error


def test_a_claim_about_the_residual_row_itself_is_checked_against_every_row() -> None:
    """The residual row is only left out as a rival; a claim about it meets every row."""
    table = _segments(TENCENT_EN)
    assert _rank("Others grew fastest at 37%.", table) == []
    [error] = _rank("Others grew the least at 37%.", table)
    assert "not the lowest 'yoy_change_pct'" in error and "another row is." in error


@pytest.mark.parametrize(
    "label",
    [
        "Other", "others", " OTHERS ", "All other", "All others", "其它", "其余",
        "Others (incl. cloud)", "其他（含云服务）",
    ],
)
def test_every_listed_residual_label_is_left_out(label: str) -> None:
    """A label that only means "everything else", in any case, with or without a note."""
    table = _segments([("North", 10), ("South", 20), (label, 50)])
    assert _rank("South grew fastest at 20%.", table) == []


@pytest.mark.parametrize(
    "label", ["Rest of World", "Other Americas", "其他地区", "Others and adjustments"]
)
def test_a_remainder_with_its_own_name_stays_in_the_ranking(label: str) -> None:
    """A remainder that says what it holds is a real row, ranked like any other."""
    table = _segments([("North", 10), ("South", 20), (label, 50)])
    # Without the remainder South would be the highest; with it, South is in the middle.
    [error] = _rank("South grew fastest at 20%.", table)
    assert "neither the highest nor the lowest 'yoy_change_pct'" in error


def test_with_one_named_row_beside_the_residual_there_is_nothing_to_rank() -> None:
    table = _segments([("North", 10), ("Other", 50)])
    assert _rank("North grew the most at 10%.", table) == []


CHANNELS: dict[str, Any] = {
    "result": {
        "channels": [
            {"channel": "Web", "region": "EU", "revenue": 100, "growth_pct": 5},
            {"channel": "App", "region": "EU", "revenue": 90, "growth_pct": 8},
            {"channel": "Retail", "region": "EU", "revenue": 80, "growth_pct": 3},
            {"channel": "Partners", "region": "EU", "revenue": 10, "growth_pct": 40},
            {"channel": "Marketplace", "region": "US", "revenue": 50, "growth_pct": 99},
        ]
    }
}


def _top_three(sentence: str) -> str:
    """A sentence, then the 3 European channels with the most revenue and their growth."""
    return f"""<ui-surface title="Web brings in the most revenue in Europe">
<ui-column gap="sm">
<ui-title id="channels" value="European channels" role="title" />
<ui-text value="{sentence}" />
<ui-comparison source="{{$/result/channels}}" label-path="channel"
  caption="The 3 European channels with the most revenue.">
<data-field path="revenue" label="Revenue" />
<data-field path="growth_pct" label="Growth (%)" />
<data-filter path="region" op="in"><data-option value="EU" /></data-filter>
<data-sort path="revenue" order="desc" />
<data-limit count="3" />
</ui-comparison>
</ui-column>
</ui-surface>"""


def test_a_limited_table_is_ranked_against_every_row_its_filter_kept() -> None:
    """App leads the 3 rows the table shows, but "grew the most" is checked against every
    European channel, Partners included, and never against the channel the filter dropped."""
    request = ReportRequest.model_validate(
        {"question": "Which European channel grew the most?", "locale": "en", "data": CHANNELS}
    )
    projection, errors = _check(_top_three("App grew the most (8%)."), request)
    shown = projection.data["views"]["s1_1"]["rows"]
    assert [row["label"] for row in shown] == ["Web", "App", "Retail"]
    [error] = errors
    # App leads the rows shown, but Partners, cut by the limit, is still compared.
    assert "ranks App first, but it is not the highest 'growth_pct'" in error
    # Partners leads every European channel; Marketplace (99) is not EU and is never compared.
    assert _check(_top_three("Partners grew the most (40%)."), request)[1] == []


PORTFOLIO: dict[str, Any] = {
    "companies": [
        {"company": "Lumen", "revenue_prev": 20, "revenue_cur": 60, "growth_pct": 200},
        {"company": "Harbor", "revenue_prev": 2500, "revenue_cur": 2510, "growth_pct": 0.4},
        {"company": "Meridian", "revenue_prev": 400, "revenue_cur": None, "growth_pct": None},
    ]
}


def _portfolio(**fields: Any) -> ReportRequest:
    return ReportRequest.model_validate(
        {"question": "Which companies grew fastest?", "locale": "en", "data": PORTFOLIO, **fields}
    )


def _growth_report(*sentences: str) -> str:
    """Two sections: the sentences, then a table of every company's revenue and growth."""
    texts = "\n".join(f'<ui-text value="{sentence}" />' for sentence in sentences)
    return f"""<ui-surface title="Lumen grew fastest, from a small base">
<ui-column gap="sm">
<ui-title id="answer" value="Answer" role="title" />
{texts}
</ui-column>
<ui-column gap="sm">
<ui-title id="growth" value="Growth by company" role="title" />
<ui-comparison source="{{$/companies}}" label-path="company" caption="Sorted by growth.">
<data-field path="revenue_cur" label="Q2 revenue" previous="revenue_prev" />
<data-field path="growth_pct" label="Growth (%)" />
<data-sort path="growth_pct" order="desc" />
</ui-comparison>
</ui-column>
</ui-surface>"""


def test_text_quoted_word_for_word_from_the_hosts_answer_is_not_checked() -> None:
    """The Host's own words are the Host's to check (a conflict goes to the report's issues);
    the same claims reworded, or with no such answer, are the report's own and are checked."""
    answer = "Harbor grew the most at 0.4%. Meridian's growth is null."
    quoted = _growth_report("Harbor grew the most at 0.4%.", "Meridian's growth is null.")
    assert _check(quoted, _portfolio(answer=answer))[1] == []
    reworded = _growth_report("Harbor grew the most (0.4%).", "Meridian's growth was null.")
    for body, request in ((reworded, _portfolio(answer=answer)), (quoted, _portfolio())):
        ranking, word = _check(body, request)[1]
        assert "ranks Harbor first, but it is not the highest 'growth_pct'" in ranking
        assert "shows 'null' (an internal word)" in word


class FakeClient:
    """Returns prepared answers in order and keeps every prompt it was sent."""

    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.prompts: list[tuple[str, str]] = []

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append((developer_prompt, user_prompt))
        text = self.answers.pop(0)
        return ProviderTextResult(text=text, run=ProviderRunResult(raw_text=text))


def test_a_wrong_ranking_is_sent_back_for_repair() -> None:
    """The ranking error goes to the model as repair input, and the repaired answer passes."""
    wrong = _growth_report("Harbor grew the most at 0.4%; Lumen grew 200% from a small base.")
    right = _growth_report("Lumen grew 200%, from a small base.")
    client = FakeClient(wrong, right)
    defaults = InferenceSettings(_env_file=None)  # type: ignore[call-arg]
    output = create_report(
        _portfolio(), defaults.model_copy(update={"provider": "gemini"}), client=client
    )
    assert isinstance(output, ReportOutput) and output.run.repair_count == 1
    message = (
        "section 'answer': \"Harbor grew the most at 0.4%\" ranks Harbor first, but it is "
        "not the highest 'growth_pct' in section 2: <ui-comparison> (s2_1); another row is."
    )
    assert output.run.repair_error is not None and message in output.run.repair_error
    assert len(client.prompts) == 2 and message in client.prompts[1][1]


# --- Internal words --------------------------------------------------------------------


def _words(text: str, request: ReportRequest) -> list[str]:
    return internal_word_errors([("section 'limits'", text)], request)


def _flagged(errors: list[str]) -> list[str]:
    """The word each error says a reader would see."""
    return re.findall(r" shows '([^']+)' \(", "\n".join(errors))


def _statuses(locale: str, **fields: Any) -> ReportRequest:
    """August status replies as one tool returned them, with the days late keyed by service."""
    rows = [
        ("checkout-api", "submitted", 70),
        ("search-gateway", "missing", None),
        ("auth-service", "submitted", 64),
    ]
    return ReportRequest.model_validate({
        "question": "Which companies have not sent their August status?",
        "locale": locale,
        "sources": [{"id": "mock-benchmark-data", "label": "Mock portfolio data", "mock": True}],
        "data": {
            "fundQuarters": [
                {"service": service, "status": status, "scope": "All", "grossMarginPct": margin}
                for service, status, margin in rows
            ],
            "daysLate": {"search-gateway": 12},
        },
        **fields,
    })


@pytest.mark.parametrize(
    ("text", "word", "what"),
    [
        ("null 表示未知，不等于 0。", "null", "an internal word"),
        ("未提供的值显示为 Not provided。", "Not provided", "English words"),
        ("scope：全部 8 家。", "scope", "a field name in the data"),
        ("毛利率见 grossMarginPct 一列。", "grossMarginPct", "a field name in the data"),
        ("NAV 来自 fundQuarters。", "fundQuarters", "a field name in the data"),
        ("来源：mock-benchmark-data。", "mock-benchmark-data", "a source id"),
        ("状态为 submitted 的公司已交。", "submitted", "a raw value of field 'status'"),
    ],
)
def test_internal_words_in_a_chinese_report_are_named(text: str, word: str, what: str) -> None:
    """Each error names the word, what it is in the data and the section it is in."""
    [error] = _words(text, _statuses("zh-CN"))
    assert f"shows {word!r} ({what}), which readers do not know." in error
    assert error.startswith("section 'limits': ")


def test_words_that_are_names_or_ordinary_english_are_left_alone() -> None:
    """A row's name is how readers know the row, even where the data also keys a field by it;
    in an English report plain words may be ordinary words."""
    assert _words("search-gateway 晚交了 12 天。", _statuses("zh-CN")) == []
    en = _statuses("en")
    # "Not provided" is the table's own text in English; identifiers and source ids are not.
    assert _words("Two companies submitted; the scope is all companies. Not provided.", en) == []
    errors = _words("See grossMarginPct and null values from mock-benchmark-data.", en)
    assert _flagged(errors) == ["null", "grossMarginPct", "mock-benchmark-data"]


@pytest.mark.parametrize(
    "fields",
    [
        {"question": "Which companies in scope have not sent their August status?"},
        {"answer": "scope 内有一家公司还没交。"},
        {"instructions": "沿用 scope 这个说法。"},
        {"sources": [{"id": "mock-benchmark-data", "label": "Mock scope list", "mock": True}]},
    ],
)
def test_a_word_the_host_wrote_is_the_readers_own(fields: dict[str, Any]) -> None:
    """A field name the question, the Host's answer or instructions, or a source label uses
    is a word the reader already has."""
    text = "scope：全部 8 家。"
    assert _flagged(_words(text, _statuses("zh-CN"))) == ["scope"]
    assert _words(text, _statuses("zh-CN", **fields)) == []


def _tool_calls(locale: str) -> ReportRequest:
    """Tool calls passed on as the Host's agent made them, the measures several levels down."""
    return ReportRequest.model_validate({
        "question": "How did the fund's NAV move this quarter?",
        "locale": locale,
        "data": [
            {
                "tool": "get_fund_nav",
                "arguments": {"fund": "Northwind Growth I", "quarter": "2026-Q2"},
                "result": {
                    "funds": [
                        {
                            "name": "Northwind Growth I",
                            "nav": {"bridge": {"navBridgeUsd": 1_200_000, "fees": 30_000}},
                        }
                    ]
                },
            }
        ],
    })


@pytest.mark.parametrize(
    ("locale", "text", "word"),
    [
        # Identifier-shaped: internal in any language; "bridge" in the same text is plain English.
        ("en", "The NAV bridge (navBridgeUsd) was 1,200,000 USD.", "navBridgeUsd"),
        # A plain English field name can only have leaked into a Chinese report.
        ("zh-CN", "fees 为 30,000 美元。", "fees"),
    ],
)
def test_field_names_deep_in_nested_tool_results_are_internal_words(
    locale: str, text: str, word: str
) -> None:
    """Every object in the data is read for field names, not only the top level."""
    [error] = _words(text, _tool_calls(locale))
    assert f"shows {word!r} (a field name in the data)" in error


def test_a_row_named_by_its_key_in_the_data_is_a_name_the_reader_sees() -> None:
    """Rows read from an object keyed by name take the key as their name, not a field name."""
    request = ReportRequest.model_validate(
        {
            "question": "Which service has the best margin?",
            "locale": "en",
            "data": {"by_name": {"checkout-api": {"margin_pct": 70}, "auth-service": {"margin_pct": 64}}},
        }
    )
    body = (
        '<ui-surface title="Margins by service"><ui-column><ui-title id="margins" value="Margins" role="title" />'
        '<ui-text value="checkout-api has the best margin (70%)." />'
        '<ui-comparison source="{$/by_name}"><data-field path="margin_pct" label="Margin (%)" /></ui-comparison>'
        "</ui-column></ui-surface>"
    )
    _projection, errors = _check(body, request)
    assert errors == []
    # A key of a map of records is a name even where no table shows it.
    hidden = body.replace(
        '<ui-comparison source="{$/by_name}"><data-field path="margin_pct" label="Margin (%)" /></ui-comparison>',
        '<ui-stat label="Best margin (%)" value="{$/by_name/checkout-api/margin_pct}" />',
    )
    assert _check(hidden, request)[1] == []


@pytest.mark.parametrize(
    ("data", "text"),
    [
        ({"quarters": {"Q2": {"sales": 100}, "Q3": {"sales": 120}}}, "Sales rose in Q3."),
        ({"sales_by_quarter": {"Q2": 100, "Q3": 120}}, "Sales rose in Q3."),
        ({"products": {"iPhone": {"units": 5}, "iPad": {"units": 3}}}, "iPhone units rose."),
    ],
)
def test_a_key_that_is_a_name_may_appear_in_a_sentence(data: dict[str, Any], text: str) -> None:
    """Map keys that name things (a quarter, a product) are words readers know, in a map of
    records or of plain values; only a key shaped like a field name is plumbing."""
    request = ReportRequest.model_validate({"question": "How did sales go?", "locale": "en", "data": data})
    body = (
        '<ui-surface title="Sales"><ui-column><ui-title id="sales" value="Sales" role="title" />'
        f'<ui-text value="{text}" /></ui-column></ui-surface>'
    )
    assert _check(body, request)[1] == []


def test_a_snake_case_key_is_flagged_unless_a_table_shows_it_as_a_name() -> None:
    """A key like svc_search reads as an internal id, even as the key of a map of records."""
    request = ReportRequest.model_validate(
        {
            "question": "Which service has the best margin?",
            "locale": "en",
            "data": {"by_id": {"svc_search": {"margin_pct": 55}, "svc_auth": {"margin_pct": 64}}},
        }
    )
    stat = (
        '<ui-surface title="Margins by service"><ui-column><ui-title id="margins" value="Margins" role="title" />'
        '<ui-text value="svc_search has a margin of 55%." />'
        '<ui-stat label="Search margin (%)" value="{$/by_id/svc_search/margin_pct}" /></ui-column></ui-surface>'
    )
    _projection, errors = _check(stat, request)
    assert any("'svc_search' (a field name in the data)" in error for error in errors)
    table = stat.replace(
        '<ui-stat label="Search margin (%)" value="{$/by_id/svc_search/margin_pct}" />',
        '<ui-comparison source="{$/by_id}"><data-field path="margin_pct" label="Margin (%)" /></ui-comparison>',
    )
    assert _check(table, request)[1] == []


def test_a_claim_about_a_calculated_column_is_checked_against_every_rows_result() -> None:
    """"North grew the most (+20.0%)" is wrong when South's worked-out rate is +50.0%."""
    request = ReportRequest.model_validate(
        {
            "question": "Which region grew the most?",
            "locale": "en",
            "data": {
                "regions": [
                    {"region": "North", "sales": 120, "sales_last_week": 100},
                    {"region": "South", "sales": 150, "sales_last_week": 100},
                    {"region": "West", "sales": 90, "sales_last_week": 100},
                ]
            },
        }
    )
    table = (
        '<ui-comparison source="{$/regions}" label-path="region">'
        '<data-field path="sales" label="Sales" />'
        '<data-field op="change_rate" current="sales" baseline="sales_last_week" label="Change" /></ui-comparison>'
    )
    body = (
        '<ui-surface title="Regional growth"><ui-column><ui-title id="growth" value="Growth" role="title" />'
        '<ui-text value="{text}" />' + table + "</ui-column></ui-surface>"
    )
    _projection, errors = _check(body.replace("{text}", "North grew the most (+20.0%)."), request)
    assert len(errors) == 1 and "is not the highest 'Change'" in errors[0] and "another row is." in errors[0]
    _projection, errors = _check(body.replace("{text}", "South grew the most (+50.0%)."), request)
    assert errors == []
    # A fall the most is the most negative rate.
    _projection, errors = _check(body.replace("{text}", "West fell the most (-10.0%)."), request)
    assert errors == []


def test_a_field_name_quoted_in_a_formula_of_the_data_is_still_an_internal_word() -> None:
    """A Host often explains derived fields; the names inside its formulas stay internal."""
    request = ReportRequest.model_validate(
        {
            "question": "Which company grew the most?",
            "locale": "zh-CN",
            "data": {
                "derived": [{"field": "revenueGrowthPct", "formula": "(revenueQ2 - revenueQ1) / revenueQ1 * 100"}],
                "companies": [{"name": "Lumen", "revenueGrowthPct": 200}, {"name": "Harbor", "revenueGrowthPct": 12}],
            },
        }
    )
    body = (
        '<ui-surface title="增长最快的公司"><ui-column><ui-title id="growth" value="增长" role="title" />'
        '<ui-text value="{text}" /></ui-column></ui-surface>'
    )
    _projection, errors = _check(body.replace("{text}", "Lumen 的 revenueGrowthPct 最高。"), request)
    assert any("'revenueGrowthPct' (a field name in the data)" in error for error in errors)
    # A plain word from the data's text is still a word readers know.
    _projection, errors = _check(body.replace("{text}", "Lumen 与 Harbor 都有增长。"), request)
    assert errors == []


# --- Names and issues readers see ------------------------------------------------------------


SALES_REQUEST = ReportRequest.model_validate(
    {
        "question": "How did each store do?",
        "locale": "en",
        "data": {"stores": [{"store": "North", "sales": 120, "sales_last_week": 100}]},
    }
)


def _one_section(*parts: str) -> str:
    return (
        '<ui-surface title="Store sales"><ui-column><ui-title id="sales" value="Sales" role="title" />'
        '<ui-text value="North sold more this week." />' + "".join(parts) + "</ui-column></ui-surface>"
    )


@pytest.mark.parametrize(
    ("component", "word"),
    [
        (
            '<ui-comparison source="{$/stores}" label-path="store">'
            '<data-field path="sales" label="sales_last_week" /></ui-comparison>',
            "sales_last_week",
        ),
        ('<ui-metric-group><data-item label="Sales null" path="/stores/0/sales" /></ui-metric-group>', "null"),
        (
            '<ui-comparison source="{$/stores}" label-path="store">'
            '<data-field path="sales" label="Sales" unit="sales_last_week" /></ui-comparison>',
            "sales_last_week",
        ),
    ],
)
def test_a_name_a_declaration_gives_readers_is_checked_like_the_body(component: str, word: str) -> None:
    """Column and item names and units live in the data model, not in the markup the body
    checks read, so the projection hands them over; a field name or null there is refused."""
    _projection, errors = _check(_one_section(component), SALES_REQUEST)
    assert any(f"shows {word!r}" in error for error in errors), errors


def test_an_issue_message_is_checked_like_the_body() -> None:
    """Issues describe gaps in the data, so a field name is especially likely there."""
    body = _one_section().replace(
        '<ui-column>', '<report-issue kind="missing_context" message="sales_last_week is missing for some rows." /><ui-column>', 1
    )
    _projection, errors = _check(body, SALES_REQUEST)
    assert any(error.startswith("issue 1:") and "'sales_last_week'" in error for error in errors), errors


def test_a_ranking_claim_on_a_percent_column_is_checked_on_the_percent_readers_see() -> None:
    """The table shows 12% and 18%, so "12%" is matched to North's 0.12."""
    request = ReportRequest.model_validate(
        {
            "question": "Which region has the best margin?",
            "locale": "en",
            "data": {"regions": [{"region": "North", "margin": 0.12}, {"region": "South", "margin": 0.18}]},
        }
    )
    table = (
        '<ui-comparison source="{$/regions}" label-path="region">'
        '<data-field path="margin" label="Margin" format="percent" /></ui-comparison>'
    )
    body = _one_section(table).replace("North sold more this week.", "North had the highest margin at 12%.")
    _projection, errors = _check(body, request)
    assert len(errors) == 1 and "ranks North first, but it is not the highest 'margin'" in errors[0]
    right = body.replace("North had the highest margin at 12%.", "South had the highest margin at 18%.")
    assert _check(right, request)[1] == []


def test_names_and_issues_go_through_the_word_checks_in_a_real_run() -> None:
    """create_report hands the declaration names and the issue messages to the checks."""
    column = _one_section(
        '<ui-comparison source="{$/stores}" label-path="store"><data-field path="sales" label="sales_last_week" />'
        "</ui-comparison>"
    )
    issue = _one_section().replace(
        "<ui-column>", '<report-issue kind="conflict" message="sales_last_week disagrees with the answer." /><ui-column>', 1
    )
    right = _one_section()
    defaults = InferenceSettings(_env_file=None)  # type: ignore[call-arg]
    for wrong, where in ((column, "column 1"), (issue, "issue 1")):
        output = create_report(
            SALES_REQUEST, defaults.model_copy(update={"provider": "gemini"}), client=FakeClient(wrong, right)
        )
        assert isinstance(output, ReportOutput) and output.run.repair_error is not None
        assert where in output.run.repair_error and "'sales_last_week'" in output.run.repair_error
