"""The Aegis UI benchmark harness: scenarios, source extraction, idiom scan, the shared
budget, one run with its repair, and the command line.

Every model here is a fake that returns prepared text and every checker is a small
script in a temporary folder; no test calls a model or runs the real checker.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import threading
from types import ModuleType
from typing import Any

import pytest

from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult

SCRIPTS = Path(__file__).parents[1] / "scripts"


def _load(name: str, filename: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


BENCH = _load("aegis_benchmark", "aegis_benchmark.py")
CLI = _load("run_aegis_benchmark", "run-aegis-benchmark.py")
REPORT = sys.modules["report_benchmark"]

GOOD = "Here it is.\n```jsx\nfunction App() {\n  const [n, setN] = useState(0);\n  return <button onClick={() => setN(n + 1)}>{n}</button>;\n}\n```\n"
BETTER = "```jsx\nfunction App() {\n  const [n, setN] = useState(1);\n  return <button onClick={() => setN(n + 1)}>{n}</button>;\n}\n```"


class FakeStream:
    """Streams prepared answers in order, in small pieces, with token counts."""

    def __init__(self, answers: list[str], *, output_tokens: int = 200) -> None:
        self.answers = list(answers)
        self.output_tokens = output_tokens
        self.prompts: list[str] = []
        self.lock = threading.Lock()

    def stream_text(self, developer_prompt: str, user_prompt: str) -> Any:
        with self.lock:
            self.prompts.append(user_prompt)
            answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        for start in range(0, len(answer), 16):
            yield answer[start:start + 16]
        yield ProviderRunResult(usage=UsageRecord(provider="deepseek", model="deepseek-flash", input_tokens=1_000, output_tokens=self.output_tokens))


def _checker(tmp_path: Path, script: str) -> str:
    path = tmp_path / "checker.py"
    path.write_text(script, encoding="utf-8")
    return f"{sys.executable} {path}"


# A checker that rejects the first program and accepts its repair and the change round.
REJECT_FIRST = """import json, sys
path = sys.argv[1]
if path.endswith("/generate.jsx"):
    print(json.dumps({"status": "invalid", "diagnostics": [{"phase": "smoke", "code": "first_render", "line": 2, "column": 5, "message": "no first frame"}]}))
    sys.exit(1)
print(json.dumps({"status": "ok", "diagnostics": [], "compiled": "globalThis.App = 1;", "smoke": {"bootMs": 3, "firstRenderMs": 9, "nodes": 4, "wantsFrame": False}}))
"""


def test_the_twenty_scenarios_are_complete_and_numbered() -> None:
    scenarios = BENCH.load_scenarios()
    assert [item["number"] for item in scenarios] == list(range(1, 21))
    assert len({item["id"] for item in scenarios}) == 20
    for item in scenarios:
        assert 2 <= len(item["must_have"]) <= 3, item["id"]
        assert item["interaction"] and item["change_request"], item["id"]
    hosts = {item["id"]: item["host"] for item in scenarios if "host" in item}
    assert set(hosts) == {"booking-confirm", "budget-sync"}
    assert hosts["booking-confirm"]["actions"][0]["id"] == "reserve"
    assert hosts["budget-sync"]["inputs"]["total_budget"]["value"] == 8000
    assert BENCH.host_meta(next(item for item in scenarios if item["id"] == "booking-confirm")) == {
        "inputs": {}, "outputs": {}, "actions": {"reserve": "confirm"}, "state": {"revision": 0, "inputs": {}},
    }
    budget = BENCH.host_meta(next(item for item in scenarios if item["id"] == "budget-sync"))
    assert budget["inputs"]["total_budget"] == {"type": "number", "nullable": False}
    assert budget["outputs"]["allocation"] == {"type": "json", "nullable": True}
    assert budget["state"] == {"revision": 0, "inputs": {"total_budget": 8000, "currency": "CNY"}}
    assert BENCH.host_meta(next(item for item in scenarios if item["id"] == "snake")) is None


def test_the_prompt_names_what_the_host_provides() -> None:
    scenarios = {item["id"]: item for item in BENCH.load_scenarios()}
    booking = BENCH.user_prompt(scenarios["booking-confirm"])
    assert "`reserve`" in booking and "people" in booking
    budget = BENCH.user_prompt(scenarios["budget-sync"])
    assert "`total_budget` (number)" in budget and "currently 8000" in budget and "`allocation` (json)" in budget
    assert BENCH.user_prompt(scenarios["projectile"]) == scenarios["projectile"]["prompt"]


def test_extract_source_takes_the_longest_code_fence() -> None:
    text = "```js\nconst a = 1;\n```\nand\n```jsx\nfunction App() { return <div/>; }\n```"
    assert BENCH.extract_source(text) == "function App() { return <div/>; }"
    assert BENCH.extract_source("```jsx\nfunction App() {}\n") == "function App() {}"  # cut off at the end
    assert BENCH.extract_source("function App() { return null; }") == "function App() { return null; }"
    assert BENCH.extract_source("```json\n{}\n```") is None
    assert BENCH.extract_source("Sorry, I cannot help.") is None


def test_scan_idioms_flags_what_the_runtime_cannot_honour() -> None:
    source = "\n".join([
        "import React, { useState } from 'react';",
        "import * as THREE from 'three';",
        "import confetti from 'canvas-confetti';",
        "fetch('/x');",
        "const ctx = canvas.getContext('2d');",
        "const s = { background: 'url(data:image/png;base64,AA)' };",
        "const t = { background: 'url(https://example.com/a.png)' };",
        "useFrame((dt) => step(dt), running);",
        "const { camera } = useThree();",
    ])
    found = BENCH.scan_idioms(source)
    counts = BENCH.idiom_counts(found)
    assert counts == {"canvas_2d": 1, "import_other": 1, "import_three": 1, "network": 1, "r3f_hooks": 1, "url": 1}
    assert {item["code"] for item in found if item["severity"] == "notable"} == {"canvas_2d"}
    assert next(item for item in found if item["code"] == "import_other")["line"] == 3


def test_change_similarity_tells_an_edit_from_a_rewrite() -> None:
    before = "a\nb\nc\nd"
    assert BENCH.change_similarity(before, "a\nb\nc\nd\ne") > 0.8
    assert BENCH.change_similarity(before, "w\nx\ny\nz") == 0.0


def test_running_calls_count_against_the_budget(tmp_path: Path) -> None:
    budget = BENCH.SharedBudget(ledger=REPORT.Ledger(path=tmp_path / "ledger.json"), max_calls=10, max_usd=1.0)
    budget.reserve(0.6)
    with pytest.raises(REPORT.BudgetExceeded, match="reserved by running calls"):
        budget.reserve(0.6)
    budget.settle(0.6, {"usd": 0.1})
    budget.reserve(0.6)  # only $0.10 was spent
    assert budget.ledger.calls == 1 and budget.ledger.usd == pytest.approx(0.1)


def _client(tmp_path: Path, fake: FakeStream) -> Any:
    budget = BENCH.SharedBudget(ledger=REPORT.Ledger(path=tmp_path / "ledger.json"), max_calls=10, max_usd=5.0)
    return BENCH.BudgetedClient(inner=fake, budget=budget, model="deepseek-flash", max_output_tokens=8_000, context={"run_id": "t"})


def test_an_invalid_program_gets_one_repair_with_the_diagnostics(tmp_path: Path) -> None:
    fake = FakeStream([GOOD, BETTER])
    scenario = {item["id"]: item for item in BENCH.load_scenarios()}["projectile"]
    checker = BENCH.command_checker([*_checker(tmp_path, REJECT_FIRST).split()])
    outcome = BENCH.run_cell(_client(tmp_path, fake), "guide", scenario, directory=tmp_path / "r1",
                             checker=checker, repair=True, extra={"model": "m", "repeat": 1, "round": "generate"})
    assert (outcome["first_status"], outcome["final_status"], outcome["repaired"]) == ("invalid", "ok", True)
    assert "Line 2 col 5 [smoke first_render] no first frame" in fake.prompts[1]
    assert BENCH.describe_diagnostic({"line": 3, "code": "fetch", "message": "no network", "hint": "use App data"}) == "Line 3 [fetch] no network (use App data)"
    assert "useState(0)" in fake.prompts[1]  # the failed program goes back to the model
    assert outcome["final_compiled_file"] == "generate-repair.compiled.js"
    assert (tmp_path / "r1/generate-repair.compiled.js").read_text(encoding="utf-8") == "globalThis.App = 1;"
    first = outcome["attempts"][0]
    assert first["output_tokens"] == 200 and first["first_text_ms"] is not None
    assert outcome["usd"] > 0 and outcome["_final_source"].startswith("function App")
    timeline = json.loads((tmp_path / "r1/generate.timeline.json").read_text(encoding="utf-8"))
    assert timeline[-1][1] == len(GOOD)


def test_a_checker_that_contradicts_its_exit_code_is_an_error(tmp_path: Path) -> None:
    script = "import json, sys\nprint(json.dumps({'status': 'ok'}))\nsys.exit(1)\n"
    check = BENCH.command_checker(_checker(tmp_path, script).split())(tmp_path / "x.jsx", None)
    assert check["status"] == "error" and "exited 1" in check["error"]


def test_checker_placeholders_take_the_compiled_file_and_state(tmp_path: Path) -> None:
    script = """import json, pathlib, sys
args = sys.argv[1:]
out = args[args.index("--out") + 1]
pathlib.Path(out).write_text("compiled:" + pathlib.Path(args[0]).read_text())
print(json.dumps({"status": "ok", "diagnostics": [], "seen": args}))
"""
    checker = BENCH.command_checker([*_checker(tmp_path, script).split(), "{source}", "--out", "{out}", "--state", "{state}"])
    source = tmp_path / "generate.jsx"
    source.write_text("x", encoding="utf-8")
    without = checker(source, None)
    assert without["compiled"] == "compiled:x" and "--state" not in without["seen"]
    with_state = checker(source, tmp_path / "host-state.json")
    assert with_state["seen"][-2:] == ["--state", str(tmp_path / "host-state.json")]


def test_a_failed_call_is_charged_its_worst_case_and_recorded(tmp_path: Path) -> None:
    class Broken:
        def stream_text(self, developer_prompt: str, user_prompt: str) -> Any:
            yield "```jsx\nfunc"
            raise RuntimeError("connection reset")

    client = _client(tmp_path, FakeStream([GOOD]))
    client.inner = Broken()
    scenario = BENCH.load_scenarios()[0]
    outcome = BENCH.run_cell(client, "guide", scenario, directory=tmp_path / "r1", checker=BENCH.no_checker,
                             repair=True, extra={"model": "m", "repeat": 1, "round": "generate"})
    assert outcome["first_status"] == "call_failed" and not outcome["repaired"]
    assert client.budget.ledger.entries[0]["error"] == "RuntimeError: connection reset"
    assert client.budget.ledger.usd == pytest.approx(client.budget.ledger.entries[0]["reserved_usd"])


@pytest.fixture(autouse=True)
def benchmark_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "deepseek-flash")
    monkeypatch.setenv("LITTLEPRESS_MODEL_REASONING_EFFORT", "none")


def test_settings_use_configured_reasoning_and_keep_keys_out(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    settings = CLI.settings_for("deepseek-flash", 16_000)
    assert settings.reasoning_effort == "none"
    assert settings.max_output_tokens == 16_000
    shown = CLI.effective_settings(settings)
    assert set(shown) == {"provider", "model", "max_output_tokens", "timeout_seconds", "reasoning"}


def _args(tmp_path: Path, *extra: str) -> Any:
    return CLI.parse_args(["--output-root", str(tmp_path / "out"), "--ledger", str(tmp_path / "out/ledger.json"),
                           "--run-id", "t", *extra])


def test_a_paid_run_needs_yes_spend_and_a_real_guide(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    missing = tmp_path / "missing-guide.md"
    with pytest.raises(ValueError, match="No authoring guide"):
        CLI.run(_args(tmp_path, "--scenario", "projectile", "--guide", str(missing), "--yes-spend", "--no-check"))
    guide = tmp_path / "guide.md"
    guide.write_text("write a program", encoding="utf-8")
    assert CLI.run(_args(tmp_path, "--scenario", "projectile", "--guide", str(guide), "--no-check")) == 2


def test_the_matrix_runs_repairs_and_change_rounds_and_summarizes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "key-that-must-not-be-written")
    guide = tmp_path / "guide.md"
    guide.write_text("write a program", encoding="utf-8")
    fake = FakeStream([GOOD])
    args = _args(tmp_path, "--scenario", "projectile", "--scenario", "pendulum", "--repeats", "2",
                 "--model", "deepseek-flash", "--guide", str(guide), "--yes-spend",
                 "--checker", _checker(tmp_path, REJECT_FIRST))
    assert CLI.run(args, client_factory=lambda settings: fake) == 0
    root = tmp_path / "out/t"
    summary = json.loads((root / "summary.json").read_text(encoding="utf-8"))
    block = summary["models"]["chat_completions:deepseek-flash"]
    assert (block["runs"], block["first_try_ok"], block["ok_after_repair"]) == (4, 0.0, 1.0)
    assert (block["change_runs"], block["change_ok"]) == (2, 1.0)
    # 4 generations + 4 repairs + 2 changes, each change accepted first time
    assert json.loads((root / "../ledger.json").read_text(encoding="utf-8"))["calls"] == 10
    change = json.loads((root / "chat_completions__deepseek-flash/projectile/r1/change.outcome.json").read_text(encoding="utf-8"))
    assert change["round"] == "change" and change["similarity"] == 1.0
    assert not (root / "chat_completions__deepseek-flash/projectile/r2/change.outcome.json").exists()
    for path in root.rglob("*.json"):
        assert "key-that-must-not-be-written" not in path.read_text(encoding="utf-8")
    plan = json.loads((root / "plan.json").read_text(encoding="utf-8"))
    assert plan["settings"]["chat_completions:deepseek-flash"]["reasoning"] == "none"
    assert plan["guide"]["placeholder"] is False
    assert "| `chat_completions:deepseek-flash` | 4 | 0% | 100% |" in (root / "summary.md").read_text(encoding="utf-8")


def test_the_budget_stops_the_matrix_before_the_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    guide = tmp_path / "guide.md"
    guide.write_text("write a program", encoding="utf-8")
    args = _args(tmp_path, "--all", "--repeats", "1", "--model", "deepseek-flash", "--guide", str(guide),
                 "--yes-spend", "--no-check", "--max-usd", "0.05", "--concurrency", "1")
    # Each call bills 8,000 output tokens, about a cent; the limit is five cents.
    assert CLI.run(args, client_factory=lambda settings: FakeStream([GOOD], output_tokens=8_000)) == 1
    ledger = json.loads((tmp_path / "out/ledger.json").read_text(encoding="utf-8"))
    assert 0 < ledger["calls"] < 10 and ledger["usd"] <= 0.05


def test_the_dry_run_costs_nothing(tmp_path: Path) -> None:
    assert CLI.run(_args(tmp_path, "--dry-run", "--scenario", "snake", "--no-check", "--repeats", "1")) == 0
    ledger = json.loads((tmp_path / "out/dry-run-ledger.json").read_text(encoding="utf-8"))
    assert ledger["calls"] == 2 and ledger["usd"] == 0


def test_a_checker_that_crashes_is_an_error_not_an_invalid_program(tmp_path: Path) -> None:
    # Node exits 1 on an uncaught exception or a missing build, with nothing on stdout.
    crash = "import sys\nsys.stderr.write('Error [ERR_MODULE_NOT_FOUND]: dist/aegis-ui/index.js')\nsys.exit(1)\n"
    checker = BENCH.command_checker(_checker(tmp_path, crash).split())
    fake = FakeStream([GOOD, BETTER])
    scenario = {item["id"]: item for item in BENCH.load_scenarios()}["projectile"]
    outcome = BENCH.run_cell(_client(tmp_path, fake), "guide", scenario, directory=tmp_path / "r1",
                             checker=checker, repair=True, extra={"model": "m", "repeat": 1, "round": "generate"})
    assert (outcome["first_status"], outcome["final_status"], outcome["repaired"]) == ("error", "error", False)
    assert len(fake.prompts) == 1  # no repair was bought for the checker's failure
    check = json.loads((tmp_path / "r1/generate.check.json").read_text(encoding="utf-8"))
    assert "printed no result" in check["error"] and "ERR_MODULE_NOT_FOUND" in check["stderr"]
    summary = BENCH.summarize([outcome])
    assert summary["overall"]["checker_error"] == 1


def test_a_checker_exit_code_alone_is_no_verdict(tmp_path: Path) -> None:
    source = tmp_path / "x.jsx"
    source.write_text("x", encoding="utf-8")
    for script in ("import sys\nsys.exit(0)\n", "import sys\nsys.exit(2)\n", "print('not json')\n"):
        assert BENCH.command_checker(_checker(tmp_path, script).split())(source, None)["status"] == "error"


def test_a_checker_without_a_verdict_stops_the_run_before_any_call(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    guide = tmp_path / "guide.md"
    guide.write_text("write a program", encoding="utf-8")
    fake = FakeStream([GOOD])
    args = _args(tmp_path, "--scenario", "projectile", "--model", "deepseek-flash", "--guide", str(guide),
                 "--yes-spend", "--checker", _checker(tmp_path, "import sys\nsys.exit(1)\n"))
    with pytest.raises(ValueError, match="no verdict on a known program"):
        CLI.run(args, client_factory=lambda settings: fake)
    missing = _args(tmp_path, "--dry-run", "--scenario", "projectile", "--checker", str(tmp_path / "no-such-checker"))
    with pytest.raises(ValueError, match="cannot run"):
        CLI.run(missing)
    assert fake.prompts == [] and not (tmp_path / "out/ledger.json").exists()


def test_a_repair_refused_by_the_budget_keeps_the_paid_first_result(tmp_path: Path) -> None:
    fake = FakeStream([GOOD, BETTER])
    client = _client(tmp_path, fake)
    client.budget.max_calls = 1
    scenario = {item["id"]: item for item in BENCH.load_scenarios()}["projectile"]
    checker = BENCH.command_checker([*_checker(tmp_path, REJECT_FIRST).split()])
    outcome = BENCH.run_cell(client, "guide", scenario, directory=tmp_path / "r1", checker=checker, repair=True,
                             extra={"model": "m", "repeat": 1, "round": "generate"})
    assert (outcome["first_status"], outcome["final_status"], outcome["repaired"]) == ("invalid", "invalid", False)
    assert "--max-calls" in outcome["repair_refused"] and outcome["usd"] > 0
    assert BENCH.summarize([outcome])["overall"]["repair_refused"] == 1


def test_an_interrupt_cancels_queued_calls_and_still_writes_the_summary(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test")
    guide = tmp_path / "guide.md"
    guide.write_text("write a program", encoding="utf-8")

    class CtrlC(FakeStream):
        def stream_text(self, developer_prompt: str, user_prompt: str) -> Any:
            with self.lock:
                self.prompts.append(user_prompt)
                count = len(self.prompts)
            if count == 2:
                raise KeyboardInterrupt
            yield from FakeStream([GOOD]).stream_text(developer_prompt, user_prompt)

    fake = CtrlC([GOOD])
    args = _args(tmp_path, "--all", "--repeats", "1", "--no-change-round", "--model", "deepseek-flash",
                 "--guide", str(guide), "--yes-spend", "--no-check", "--concurrency", "1")
    with pytest.raises(KeyboardInterrupt):
        CLI.run(args, client_factory=lambda settings: fake)
    assert len(fake.prompts) == 2  # the 18 queued scenarios never called the model
    root = tmp_path / "out/t"
    summary = json.loads((root / "summary.json").read_text(encoding="utf-8"))
    assert "KeyboardInterrupt" in summary["incomplete"] and summary["overall"]["runs"] == 1
    assert "**Incomplete**" in (root / "summary.md").read_text(encoding="utf-8")
    ledger = json.loads((tmp_path / "out/ledger.json").read_text(encoding="utf-8"))
    assert ledger["calls"] == 2  # the interrupted call may be billed, so it is on the ledger


def test_the_run_keeps_the_scenarios_it_used(tmp_path: Path) -> None:
    assert CLI.run(_args(tmp_path, "--dry-run", "--scenario", "snake", "--no-check", "--repeats", "1")) == 0
    root = tmp_path / "out/t"
    kept = json.loads((root / "scenarios.json").read_text(encoding="utf-8"))
    plan = json.loads((root / "plan.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in kept["scenarios"]] == ["snake"] and kept["scenarios"][0]["must_have"]
    assert plan["scenarios_file"] == {"path": "scenarios.json", "source": kept["source"], "sha256": kept["sha256"]}
    assert kept["sha256"] == hashlib.sha256(BENCH.DEFAULT_SCENARIOS.read_bytes()).hexdigest()
