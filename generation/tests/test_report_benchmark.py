"""The Flow Report benchmark harness: case conversion, spending ledger, stop rules, scorer.

Every provider here is a fake that returns prepared text; no test calls a model or reads
the real benchmark files, which live in a sibling repository. The last test runs the
real 16 cases offline, and checks every answer-key path against the converted requests,
when that repository is checked out next to this one.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.report.models import ReportOutput, ReportRequest
from littlepress_generation.report.workflow import create_report

SCRIPTS = Path(__file__).parents[1] / "scripts"


def _load(name: str, filename: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


BENCH = _load("report_benchmark", "report_benchmark.py")
CLI = _load("run_report_benchmark", "run-report-benchmark.py")

CASE: dict[str, Any] = {
    "id": "mini-1",
    "title": "迷你组合：谁增长最快",
    "question": "本季度哪家公司收入增长最快？",
    "timezone": "America/Los_Angeles",
    "asOf": "2026-08-15T00:00:00-07:00",
    "currency": "USD",
    "unitNote": "金额单位：千美元（USD k）",
    "reader": "VC 合伙人",
    "readingMoment": "周一例会前",
    "periods": {
        "current": {"label": "2026 Q2", "start": "2026-04-01", "end": "2026-06-30"},
        "previous": {"label": "2026 Q1", "start": "2026-01-01", "end": "2026-03-31"},
    },
    "metricDefinitions": {
        "revenuePrevQ": "Q1 收入，千美元",
        "revenueCurQ": "Q2 收入，千美元",
        "revenueGrowthPct": "派生：(Q2-Q1)/Q1×100",
    },
    "unknowns": ["Meridian 未提交 Q2 数据"],
    "readingRules": ["null 表示未知或不适用，不等于 0。"],
    "disclosure": "全部数字都是模拟（mock）。",
    "sources": [{"id": "sm-blog", "url": "https://example.com/blog", "observation": "背景"}],
    "syntheticData": {
        "provenance": "mock",
        "consistencyChecks": [
            {"kind": "sum", "table": "companies", "field": "revenueCurQ",
             "equals": "summary.rows[id=comparable].revenueCurQ"}
        ],
        "tables": {
            "companies": {
                "description": "三家被投公司",
                "rows": [
                    {"id": "lumen", "company": "Lumen", "revenuePrevQ": 20, "revenueCurQ": 60,
                     "revenueGrowthPct": 200, "submitted": True},
                    {"id": "harbor", "company": "Harbor", "revenuePrevQ": 2500, "revenueCurQ": 2510,
                     "revenueGrowthPct": 0.4, "submitted": True},
                    {"id": "meridian", "company": "Meridian", "revenuePrevQ": 400, "revenueCurQ": None,
                     "revenueGrowthPct": None, "submitted": False},
                ],
                "derived": [
                    {"field": "revenueGrowthPct",
                     "formula": "(revenueCurQ - revenuePrevQ) / revenuePrevQ * 100", "decimals": 1,
                     "positive": ["revenuePrevQ"]}
                ],
            },
            "summary": {
                "description": "可比公司合计，不含 Meridian",
                "rows": [{"id": "comparable", "scope": "可比公司", "revenuePrevQ": 2520,
                          "revenueCurQ": 2570, "revenueGrowthPct": 2.0}],
            },
        },
    },
    "prompts": {"report": "请生成一份中文报告。", "followups": ["Meridian 下季度会怎样？"]},
}
TABLES: dict[str, Any] = CASE["syntheticData"]["tables"]
KEY: dict[str, Any] = {
    "id": "mini-1",
    "mainFinding": "Lumen 增速 200% 但基数小。",
    "checks": [
        {"path": "companies.rows[id=lumen].revenueGrowthPct", "value": 200},
        {"path": "summary.rows[id=comparable].revenueGrowthPct", "value": 2.0},
        {"path": "companies.rows[id=harbor].revenuePrevQ", "value": 2500},
        {"path": "companies.rows[id=meridian].revenueGrowthPct", "value": None},
    ],
    "mustNotSay": ["平均增速 67.5%（对增长率求平均）", "Harbor 收入下滑"],
}
INDEX = [{"id": "mini-1", "file": "mini-1.json", "expectedSections": ["结论", "增长排名", "缺数"]}]

# Model answers: one LPML element whose components read values by JSON Pointer into `data`.
NOT_MARKUP = "Here is the report you asked for."
GOOD = """<ui-surface title="Lumen 增速最高，但基数很小">
<ui-column gap="sm"><ui-title id="answer" value="结论" role="title" />
<ui-text value="Lumen 增速 200%，但 Q1 收入只有 20 千美元，基数很小。" />
<ui-metric-group><data-item label="可比公司增速（%）" path="/tables/summary/rows/0/revenueGrowthPct" />
</ui-metric-group></ui-column>
<ui-column gap="sm"><ui-title id="growth" value="增长排名" role="title" />
<ui-comparison source="{$/tables/companies/rows}" label-path="company" caption="金额单位：千美元。小字是 Q1 收入。">
<data-field path="revenueCurQ" label="Q2 收入" previous="revenuePrevQ" />
<data-field path="revenueGrowthPct" label="增速（%）" />
</ui-comparison></ui-column>
<ui-column gap="sm"><ui-title id="limits" value="缺数与待核实" role="title" />
<ui-text value="Meridian 的 Q2 收入未提供，不在可比合计里。" /></ui-column>
</ui-surface>"""
BAD = """<ui-surface title="增长概览">
<ui-column gap="sm"><ui-title id="answer" value="结论" role="title" />
<ui-text value="平均增速 67.5%，Lumen 增速 200%，两家合计 5,030 千美元。" /></ui-column>
<ui-column gap="sm"><ui-title id="growth" value="增长排名" role="title" />
<ui-text value="Harbor 上季收入 2,500 千美元。" /></ui-column>
<ui-column gap="sm"><ui-title id="limits" value="缺数与待核实" role="title" />
<ui-text value="Meridian 的数据未提供。" /></ui-column>
</ui-surface>"""
CHARTED = """<ui-surface title="Lumen 增速最高，但基数很小">
<ui-column gap="sm"><ui-title id="answer" value="结论" role="title" />
<ui-text value="Lumen 增速 200%，但 Q1 收入只有 20 千美元，基数很小。" /></ui-column>
<ui-column gap="sm"><ui-title id="growth" value="增长排名" role="title" />
<ui-chart source="{$/tables/companies/rows}" kind="bar" label-path="company"
 series-paths="revenueGrowthPct" series-labels="增速（%）" title="各公司增速" /></ui-column>
<ui-column gap="sm"><ui-title id="limits" value="缺数与待核实" role="title" />
<ui-text value="Meridian 的 Q2 收入未提供，不在可比合计里。" /></ui-column>
</ui-surface>"""


class FakeClient:
    """Returns prepared answers in order; an Exception in the list is raised instead."""

    def __init__(self, answers: list[Any], *, usage: bool = True) -> None:
        self.answers = answers
        self.calls = 0
        self.usage = usage

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.calls += 1
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        usage: dict[str, Any] = {"provider": "gemini", "model": "gemini-3.8-flash"}
        if self.usage:
            # Gemini at thinkingLevel high reported 342 thoughts tokens on 2026-10-01.
            usage.update(input_tokens=8_000, output_tokens=2_000, reasoning_tokens=342)
        return ProviderTextResult(text=answer, run=ProviderRunResult.model_validate({"usage": usage}))


@pytest.fixture
def cases_dir(tmp_path: Path) -> Path:
    folder = tmp_path / "benchmark"
    folder.mkdir()
    (folder / "index.json").write_text(json.dumps(INDEX, ensure_ascii=False))
    (folder / "mini-1.json").write_text(json.dumps(CASE, ensure_ascii=False))
    (folder / "answer-key.json").write_text(json.dumps([KEY], ensure_ascii=False))
    return folder


def _request() -> ReportRequest:
    return ReportRequest.model_validate(BENCH.case_to_request(CASE))


def _ledger_client(ledger: Any, inner: FakeClient, **limits: Any) -> Any:
    return BENCH.LedgerClient(
        inner=inner,
        ledger=ledger,
        model="gemini-3.8-flash",
        max_calls=limits.get("max_calls", 100),
        max_usd=limits.get("max_usd", 10.0),
        max_output_tokens=4096,
        context={"case": "mini-1"},
    )


def _settings() -> InferenceSettings:
    return InferenceSettings(api_key=SecretStr('test'), model='gemini-3.8-flash', base_url='https://example.invalid/v1')


def _at(document: Any, pointer: str) -> Any:
    """The value at a JSON Pointer; these tests use no names that need "~" escaping."""
    for token in pointer.split("/")[1:]:
        document = document[int(token)] if isinstance(document, list) else document[token]
    return document


# --- Case conversion -------------------------------------------------------------------


def test_a_case_becomes_a_request_without_the_answer_key() -> None:
    payload = BENCH.case_to_request(CASE)
    request = ReportRequest.model_validate(payload)
    assert request.question == CASE["question"] and request.locale == "zh-CN"
    assert request.answer is None
    assert request.instructions == "Reader: VC 合伙人; Reading context: 周一例会前."
    assert [source.mock for source in request.sources] == [True, False]
    # The case's own data as the Host's tools would hand it over: rows as they are, how the
    # Host worked out its derived fields, nothing else of the case file.
    assert payload["data"] == {
        "as_of": CASE["asOf"],
        "timezone": CASE["timezone"],
        "currency": "USD",
        "unit_note": CASE["unitNote"],
        "periods": CASE["periods"],
        "definitions": CASE["metricDefinitions"],
        "reading_rules": CASE["readingRules"],
        "unknowns": CASE["unknowns"],
        "disclosure": CASE["disclosure"],
        "tables": {
            "companies": {
                "description": "三家被投公司",
                "derived": TABLES["companies"]["derived"],
                "rows": TABLES["companies"]["rows"],
            },
            "summary": {"description": "可比公司合计，不含 Meridian", "rows": TABLES["summary"]["rows"]},
        },
    }
    text = json.dumps(payload, ensure_ascii=False)
    for secret in ("mainFinding", "mustNotSay", "expectedSections", "67.5", "followups"):
        assert secret not in text


def test_keys_the_case_does_not_carry_are_left_out_never_sent_as_null() -> None:
    left_out = {"currency", "unitNote", "metricDefinitions", "readingMoment", "sources"}
    sparse = {key: value for key, value in CASE.items() if key not in left_out}
    sparse["syntheticData"] = {"tables": {"summary": {"rows": TABLES["summary"]["rows"]}}}
    payload = BENCH.case_to_request(sparse)
    ReportRequest.model_validate(payload)
    assert set(payload["data"]) == {
        "as_of", "timezone", "periods", "reading_rules", "unknowns", "disclosure", "tables",
    }
    assert payload["data"]["tables"] == {"summary": {"rows": TABLES["summary"]["rows"]}}
    assert payload["instructions"] == "Reader: VC 合伙人."
    assert [source["id"] for source in payload["sources"]] == ["mock-benchmark-data"]
    # A key the case does carry goes over as it is, null included.
    assert BENCH.case_to_request({**CASE, "currency": None})["data"]["currency"] is None
    unread = {key: value for key, value in CASE.items() if key not in {"reader", "readingMoment"}}
    assert "instructions" not in BENCH.case_to_request(unread)


def test_rows_and_periods_go_over_unchanged_so_every_field_has_a_pointer() -> None:
    rows = [
        {"id": "lumen", "company": "Lumen", "owner": {"name": "Ann Lee", "team": "增长"},
         "tags": ["SaaS", "B 轮"], "revenueCurQ": 60, "submitted": True},
        {"id": 7, "company": "Harbor", "owner": None, "tags": [], "revenueCurQ": 2510.5,
         "submitted": False},
    ]
    periods = {"current": {"label": "部署后", "start": "2026-09-21T14:00:00Z", "end": "example-day"}}
    case = {**CASE, "periods": periods, "syntheticData": {"tables": {"companies": {"rows": rows}}}}
    payload = BENCH.case_to_request(case)
    ReportRequest.model_validate(payload)
    assert payload["data"]["periods"] == periods
    assert payload["data"]["tables"]["companies"]["rows"] == rows
    assert _at(payload["data"], "/tables/companies/rows/0/owner/name") == "Ann Lee"
    assert _at(payload["data"], "/tables/companies/rows/0/tags/1") == "B 轮"
    # A row id that is a number still matches the answer key's text.
    pointer = BENCH.answer_key_pointer(payload, "companies.rows[id=7].revenueCurQ")
    assert pointer == "/tables/companies/rows/1/revenueCurQ" and _at(payload["data"], pointer) == 2510.5


def test_each_answer_key_path_is_the_pointer_to_its_own_value_in_the_request() -> None:
    payload = BENCH.case_to_request(CASE)
    pointers = {check["path"]: BENCH.answer_key_pointer(payload, check["path"]) for check in KEY["checks"]}
    assert pointers == {
        "companies.rows[id=lumen].revenueGrowthPct": "/tables/companies/rows/0/revenueGrowthPct",
        "summary.rows[id=comparable].revenueGrowthPct": "/tables/summary/rows/0/revenueGrowthPct",
        "companies.rows[id=harbor].revenuePrevQ": "/tables/companies/rows/1/revenuePrevQ",
        "companies.rows[id=meridian].revenueGrowthPct": "/tables/companies/rows/2/revenueGrowthPct",
    }
    for check in KEY["checks"]:
        assert _at(payload["data"], pointers[check["path"]]) == check["value"]
    for unknown in ("companies.rows[id=nova].revenueCurQ", "funds.rows[id=lumen].irr", "companies.revenueCurQ"):
        assert BENCH.answer_key_pointer(payload, unknown) is None


def test_loading_cases_never_opens_the_answer_key(cases_dir: Path) -> None:
    (cases_dir / "answer-key.json").write_text("this is not JSON")
    assert list(BENCH.load_cases(cases_dir)) == ["mini-1"]


# --- Ledger and stop rules -------------------------------------------------------------


def test_every_call_including_the_repair_is_counted_and_saved(tmp_path: Path) -> None:
    ledger = BENCH.Ledger.load(tmp_path / "ledger.json")
    inner = FakeClient([NOT_MARKUP, GOOD])
    client = _ledger_client(ledger, inner)
    output = create_report(_request(), _settings(), client=client)
    assert output.run.repair_count == 1
    saved = json.loads((tmp_path / "ledger.json").read_text())
    assert saved["calls"] == 2 and [entry["kind"] for entry in saved["entries"]] == ["first", "repair"]
    assert saved["usd"] == pytest.approx(output.run.cost_usd) and saved["usd"] > 0
    assert [item["raw_text"] for item in client.log] == [NOT_MARKUP, GOOD]
    # calls.json keeps each call's thinking apart from its billed output.
    assert [item["usage"]["reasoning_tokens"] for item in client.log] == [342, 342]
    assert [item["usage"]["output_tokens"] for item in client.log] == [2_000, 2_000]
    assert output.run.usage.reasoning_tokens == 684
    # A second invocation continues from the same file.
    assert BENCH.Ledger.load(tmp_path / "ledger.json").calls == 2


def test_a_call_past_max_calls_is_refused_before_it_starts(tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "ledger.json", calls=99, usd=0.0)
    inner = FakeClient([NOT_MARKUP, GOOD])
    with pytest.raises(BENCH.BudgetExceeded, match="--max-calls is 100"):
        create_report(_request(), _settings(), client=_ledger_client(ledger, inner, max_calls=100))
    assert inner.calls == 1 and ledger.calls == 100


def test_a_call_that_could_pass_max_usd_is_refused_before_it_starts(tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "ledger.json", calls=0, usd=0.0)
    inner = FakeClient([GOOD])
    with pytest.raises(BENCH.BudgetExceeded, match="past --max-usd"):
        create_report(_request(), _settings(), client=_ledger_client(ledger, inner, max_usd=0.001))
    assert inner.calls == 0 and ledger.calls == 0


def test_a_failed_call_is_charged_its_worst_case_price(tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "ledger.json")
    client = _ledger_client(ledger, FakeClient([TimeoutError("slow")]))
    with pytest.raises(TimeoutError):
        create_report(_request(), _settings(), client=client)
    [entry] = ledger.entries
    assert entry["error"] == "TimeoutError: slow" and entry["usd"] == entry["reserved_usd"] > 0


def test_an_interrupted_call_is_still_charged(tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "ledger.json")
    client = _ledger_client(ledger, FakeClient([KeyboardInterrupt()]))
    with pytest.raises(KeyboardInterrupt):
        create_report(_request(), _settings(), client=client)
    assert BENCH.Ledger.load(tmp_path / "ledger.json").calls == 1


def test_a_call_without_usage_is_charged_its_worst_case_price(tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "ledger.json")
    client = _ledger_client(ledger, FakeClient([GOOD], usage=False))
    create_report(_request(), _settings(), client=client)
    [entry] = ledger.entries
    assert entry["usd"] == entry["reserved_usd"] > 0


def test_two_runs_cannot_hold_the_ledger_at_once(tmp_path: Path) -> None:
    path = tmp_path / "ledger.json"
    with BENCH.ledger_lock(path):
        with pytest.raises(BENCH.BudgetExceeded, match="Another benchmark run"):
            with BENCH.ledger_lock(path):
                pass
    with BENCH.ledger_lock(path):
        pass


def test_the_bound_uses_the_cache_write_rate_when_it_is_higher() -> None:
    # gpt-5.6-terra: 2.00 input, 2.50 cache write, 12.00 output per million tokens.
    bound = BENCH.worst_case_usd("gpt-5.6-terra", "a" * 100_000, "b" * 100_000, 1_000)
    assert bound == pytest.approx(200_000 * 2.50 / 1e6 + 1_000 * 12.00 / 1e6)


def test_the_bound_includes_the_long_context_surcharge() -> None:
    # Over 272K input tokens, Terra bills the whole call at 2x input and 1.5x output.
    bound = BENCH.worst_case_usd("gpt-5.6-terra", "a" * 600_000, "b" * 400_000, 1_000)
    assert bound == pytest.approx(1_000_000 * 2.50 * 2 / 1e6 + 1_000 * 12.00 * 1.5 / 1e6)


def test_a_model_without_a_price_cannot_be_bounded() -> None:
    with pytest.raises(BENCH.BudgetExceeded, match="has no price"):
        BENCH.worst_case_usd("some-unpriced-model", "a", "b", 100)


def _args(cases_dir: Path, tmp_path: Path, *extra: str) -> Any:
    return CLI.parse_args(
        [
            "--cases-dir", str(cases_dir),
            "--output-root", str(tmp_path / "out"),
            "--ledger", str(tmp_path / "out/ledger.json"),
            "--run-id", "test",
            *extra,
        ]
    )


def test_the_offline_dry_run_works_end_to_end_at_no_cost(cases_dir: Path, tmp_path: Path) -> None:
    assert CLI.run(_args(cases_dir, tmp_path, "--provider", "deterministic", "--all", "--sample")) == 0
    root = tmp_path / "out/test"
    summary = json.loads((root / "summary.json").read_text())
    offline = summary["deterministic:report-offline-v0"]
    assert (offline["runs"], offline["ok"], offline["calls"], offline["usd"]) == (2, 2, 0, 0.0)
    score = json.loads((root / "deterministic__report-offline-v0/mini-1/r1/score.json").read_text())
    assert [check["path"] for check in score["key_values"]] == [check["path"] for check in KEY["checks"]]
    assert not (tmp_path / "out/ledger.json").exists()


def test_a_saved_request_runs_as_it_is_under_its_folder_and_locale(cases_dir: Path, tmp_path: Path) -> None:
    payload = BENCH.case_to_request(CASE, locale="en")
    saved = tmp_path / "public-case/request.en.json"
    saved.parent.mkdir()
    saved.write_text(json.dumps(payload, ensure_ascii=False))
    assert CLI.run(_args(cases_dir, tmp_path, "--provider", "deterministic", "--request", str(saved))) == 0
    folder = tmp_path / "out/test/deterministic__report-offline-v0/public-case.en/r1"
    assert json.loads((folder / "request.json").read_text()) == payload
    assert json.loads((folder / "score.json").read_text()) == {"key_values": []}


def test_two_saved_requests_cannot_share_a_case_id(cases_dir: Path, tmp_path: Path) -> None:
    saved = tmp_path / "public-case/request.en.json"
    saved.parent.mkdir()
    saved.write_text(json.dumps(BENCH.case_to_request(CASE, locale="en"), ensure_ascii=False))
    copy = tmp_path / "public-case/copy.json"
    copy.write_text(saved.read_text())
    args = _args(cases_dir, tmp_path, "--provider", "deterministic", "--request", str(saved), "--request", str(copy))
    with pytest.raises(ValueError, match="share the case id public-case.en"):
        CLI.run(args)


@pytest.fixture(autouse=True)
def benchmark_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "gemini-3.8-flash")


def test_a_paid_run_needs_yes_spend(cases_dir: Path, tmp_path: Path) -> None:
    def factory(settings: Any) -> FakeClient:
        raise AssertionError("no client may be built without --yes-spend")

    assert CLI.run(_args(cases_dir, tmp_path, "--case", "mini-1"), client_factory=factory) == 2
    assert not (tmp_path / "out/test").exists()


def test_a_paid_run_refuses_to_start_past_max_calls(cases_dir: Path, tmp_path: Path) -> None:
    ledger = BENCH.Ledger(path=tmp_path / "out/ledger.json", calls=100, usd=1.0)
    ledger.save()
    args = _args(cases_dir, tmp_path, "--case", "mini-1", "--yes-spend")
    assert CLI.run(args, client_factory=lambda settings: FakeClient([GOOD])) == 3


def test_a_paid_run_stops_when_the_repair_would_pass_the_limit(
    cases_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    fake = FakeClient([NOT_MARKUP, GOOD, GOOD])
    args = _args(cases_dir, tmp_path, "--case", "mini-1", "--repeats", "2", "--max-calls", "2", "--yes-spend")
    assert CLI.run(args, client_factory=lambda settings: fake) == 1
    assert fake.calls == 2
    outcome = json.loads((tmp_path / "out/test/chat_completions__gemini-3.8-flash/mini-1/r1/outcome.json").read_text())
    assert outcome["status"] == "ok" and outcome["repair_count"] == 1
    stopped = json.loads((tmp_path / "out/test/chat_completions__gemini-3.8-flash/mini-1/r2/outcome.json").read_text())
    assert stopped["status"] == "stopped_by_budget"
    assert BENCH.Ledger.load(tmp_path / "out/ledger.json").calls == 2
    calls = json.loads((tmp_path / "out/test/chat_completions__gemini-3.8-flash/mini-1/r1/calls.json").read_text())
    assert [call["kind"] for call in calls] == ["first", "repair"] and calls[0]["raw_text"] == NOT_MARKUP


def test_a_run_records_the_settings_in_effect_and_the_commit_but_no_key(
    cases_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "key-that-must-not-be-written")
    monkeypatch.setenv("LITTLEPRESS_MODEL_REASONING_EFFORT", "minimal")
    monkeypatch.setenv("LITTLEPRESS_REPORT_REASONING_EFFORT", "low")
    args = _args(cases_dir, tmp_path, "--case", "mini-1", "--yes-spend")
    assert CLI.run(args, client_factory=lambda settings: FakeClient([GOOD])) == 0
    root = tmp_path / "out/test"
    expected = {
        "provider": "chat_completions",
        "model": "gemini-3.8-flash",
        "max_output_tokens": 48_000,
        "timeout_seconds": 600.0,
        "reasoning": "low",
    }
    plan = json.loads((root / "plan.json").read_text())
    outcome = json.loads((root / "chat_completions__gemini-3.8-flash/mini-1/r1/outcome.json").read_text())
    assert plan["settings"] == {"chat_completions:gemini-3.8-flash": expected}
    assert outcome["settings"] == expected
    assert outcome["code"] == plan["code"]
    assert len(plan["code"]["commit"]) == 40 and isinstance(plan["code"]["uncommitted_changes"], bool)
    written = "".join(path.read_text() for path in root.rglob("*.json"))
    assert "key-that-must-not-be-written" not in written


# --- Scorer ----------------------------------------------------------------------------


def _scored(answer: str) -> dict[str, Any]:
    payload = BENCH.case_to_request(CASE)
    output = create_report(
        ReportRequest.model_validate(payload), _settings(), client=FakeClient([answer])
    )
    score: dict[str, Any] = BENCH.score_report(output.model_dump(mode="json"), payload, KEY)
    return score


def _statuses(score: dict[str, Any]) -> dict[str, tuple[str, list[str] | None]]:
    return {check["path"]: (check["status"], check.get("where")) for check in score["key_values"]}


def test_a_good_report_shows_every_key_value_from_the_data() -> None:
    score = _scored(GOOD)
    # Each where is the component reading that exact place: a table cell, the smaller
    # previous-period number under one, or a metric item.
    assert _statuses(score) == {
        "companies.rows[id=lumen].revenueGrowthPct": ("shown", ["/views/s2_1/rows/0/cells/1/value"]),
        "summary.rows[id=comparable].revenueGrowthPct": ("shown", ["/views/s1_1/items/0/value"]),
        "companies.rows[id=harbor].revenuePrevQ": ("shown", ["/views/s2_1/rows/1/cells/0/previous"]),
        # A table prints the missing words for a null, so the null is shown too.
        "companies.rows[id=meridian].revenueGrowthPct": ("shown", ["/views/s2_1/rows/2/cells/1/value"]),
    }
    assert all(check["correct"] is True and not check["needs_review"] for check in score["key_values"])
    assert set(score) == {"key_values"}


def test_a_bad_report_is_caught_where_the_scorer_can_tell_and_flagged_where_it_cannot() -> None:
    score = _scored(BAD)
    statuses = {check["path"]: check["status"] for check in score["key_values"]}
    assert statuses == {
        "companies.rows[id=lumen].revenueGrowthPct": "in_text_only",
        "summary.rows[id=comparable].revenueGrowthPct": "not_shown",
        "companies.rows[id=harbor].revenuePrevQ": "in_text_only",
        "companies.rows[id=meridian].revenueGrowthPct": "not_shown",
    }
    assert all(
        check["needs_review"] for check in score["key_values"] if check["status"] == "in_text_only"
    )


def test_a_chart_that_leaves_a_null_row_out_still_shows_the_other_rows() -> None:
    """Meridian's null growth is left out of the chart and named in its caption; Lumen's
    200 is still shown by that chart, Meridian's null by nothing."""
    payload = BENCH.case_to_request(CASE)
    output = create_report(ReportRequest.model_validate(payload), _settings(), client=FakeClient([CHARTED]))
    assert isinstance(output, ReportOutput)
    assert [row["label"] for row in output.data["views"]["s2_1"]["rows"]] == ["Lumen", "Harbor"]
    score = BENCH.score_report(output.model_dump(mode="json"), payload, KEY)
    assert _statuses(score) == {
        "companies.rows[id=lumen].revenueGrowthPct": ("shown", ["/views/s2_1/rows/0/s1"]),
        "summary.rows[id=comparable].revenueGrowthPct": ("not_shown", None),
        "companies.rows[id=harbor].revenuePrevQ": ("not_shown", None),
        "companies.rows[id=meridian].revenueGrowthPct": ("not_shown", None),
    }


def _output(reads: list[tuple[str, str]], *texts: str) -> dict[str, Any]:
    """A ReportOutput as JSON, cut to what the scorer reads: title, body text and reads."""
    components = [{"id": f"text-{index}", "component": "Text", "text": text} for index, text in enumerate(texts)]
    return {
        "document": {"title": "增长概览", "body": {"messages": [{"updateComponents": {"components": components}}]}},
        "reads": [{"shown_at": shown_at, "path": path} for shown_at, path in reads],
    }


def test_a_key_value_counts_as_shown_only_where_its_own_row_and_column_are_read() -> None:
    payload = BENCH.case_to_request(CASE)
    output = _output(
        [
            ("/views/s1_1/rows/0/cells/1/value", "/tables/companies/rows/0/revenueGrowthPct"),
            ("/views/s2_1/rows/0/s1", "/tables/companies/rows/0/revenueGrowthPct"),
            # Harbor's growth and Lumen's Q1 revenue: right row or right column, never both.
            ("/views/s1_1/rows/1/cells/1/value", "/tables/companies/rows/1/revenueGrowthPct"),
            ("/views/s1_1/rows/0/cells/0/previous", "/tables/companies/rows/0/revenuePrevQ"),
        ],
        "Harbor 上季收入 2,500 千美元。",
    )
    key = {
        "checks": [
            *KEY["checks"],
            {"path": "companies.rows[id=nova].revenueCurQ", "value": 1},
            {"path": "funds.rows[id=lumen].irr", "value": 1},
            {"path": "companies.revenueCurQ", "value": 1},
        ]
    }
    score = BENCH.score_report(output, payload, key)
    assert _statuses(score) == {
        "companies.rows[id=lumen].revenueGrowthPct": ("shown", ["/views/s1_1/rows/0/cells/1/value", "/views/s2_1/rows/0/s1"]),
        "summary.rows[id=comparable].revenueGrowthPct": ("not_shown", None),
        "companies.rows[id=harbor].revenuePrevQ": ("in_text_only", None),
        "companies.rows[id=meridian].revenueGrowthPct": ("not_shown", None),
        "companies.rows[id=nova].revenueCurQ": ("unknown_path", None),
        "funds.rows[id=lumen].irr": ("unknown_path", None),
        "companies.revenueCurQ": ("unknown_path", None),
    }
    flags = {check["status"]: (check.get("correct"), check["needs_review"]) for check in score["key_values"]}
    assert flags == {
        "shown": (True, False),
        "in_text_only": (None, True),
        "not_shown": (None, False),
        "unknown_path": (None, True),
    }


def test_the_summary_table_counts_per_model() -> None:
    good, bad = _scored(GOOD), _scored(BAD)
    runs = [
        {"model": "gemini:gemini-3.8-flash", "status": "ok", "repair_count": 0, "total_ms": 10,
         "calls": [{"usd": 0.01}], "score": good},
        {"model": "gemini:gemini-3.8-flash", "status": "ok", "repair_count": 1, "total_ms": 30,
         "calls": [{"usd": 0.01}, {"usd": 0.02}], "score": bad},
        {"model": "gemini:gemini-3.8-flash", "status": "failed", "repair_count": 0, "total_ms": 20,
         "calls": [{"usd": 0.01}], "score": {"key_values": []}},
        {"model": "deepseek:deepseek-flash", "status": "failed", "calls": [{"usd": 0.001}]},
    ]
    summary = BENCH.summarize(runs)
    gemini = summary["gemini:gemini-3.8-flash"]
    assert (gemini["runs"], gemini["ok"], gemini["failed"]) == (3, 2, 1)
    assert (gemini["repairs"], gemini["calls"]) == (1, 4)
    assert gemini["usd"] == pytest.approx(0.05) and gemini["median_ms"] == 20
    assert (gemini["key_shown"], gemini["key_to_review"], gemini["key_not_shown"]) == (4, 2, 2)
    assert summary["deepseek:deepseek-flash"]["failed"] == 1
    table = BENCH.summary_markdown(summary)
    assert "| gemini:gemini-3.8-flash | 3 | 2 | 1 | 0 | 1 | 4 | 0.0500 | 20 | 4/8 | 2 | 2 |" in table


@pytest.mark.skipif(
    BENCH.DEFAULT_CASES_DIR is None or not BENCH.DEFAULT_CASES_DIR.is_dir(),
    reason="LITTLEPRESS_REPORT_BENCHMARK_CASES does not point at the benchmark cases",
)
def test_every_real_benchmark_case_converts_and_runs_offline() -> None:
    assert BENCH.DEFAULT_CASES_DIR is not None
    cases = BENCH.load_cases(BENCH.DEFAULT_CASES_DIR)
    keys = BENCH.load_answer_keys(BENCH.DEFAULT_CASES_DIR)
    assert len(cases) == 16
    for case_id, case in cases.items():
        payload = BENCH.case_to_request(case)
        output = create_report(ReportRequest.model_validate(payload), InferenceSettings.model_construct())
        assert isinstance(output, ReportOutput) and output.document.sections, case_id
        # Rows go over unchanged, so every answer-key path is a pointer to its own value.
        for check in keys[case_id]["checks"]:
            pointer = BENCH.answer_key_pointer(payload, check["path"])
            assert pointer is not None and _at(payload["data"], pointer) == check["value"], (case_id, check["path"])
        score = BENCH.score_report(output.model_dump(mode="json"), payload, keys[case_id])
        assert {check["status"] for check in score["key_values"]} <= {"shown", "in_text_only", "not_shown"}
