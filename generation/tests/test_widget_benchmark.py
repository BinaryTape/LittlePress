"""The Generation Core Widget benchmark summary and offline execution."""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

SCRIPT = Path(__file__).parents[1] / "scripts" / "run-widget-benchmark.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("run_widget_benchmark", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["run_widget_benchmark"] = module
    spec.loader.exec_module(module)
    return module


BENCH = _load()


def _run(provider: str, usage: dict[str, Any]) -> dict[str, Any]:
    return {
        "scenario_id": "flight-status",
        "provider": provider,
        "ok": True,
        "elapsed_ms": 900,
        "result": {"timings_ms": {"total": 900}, "repair_count": 0, "trace": {"usage": usage}},
    }


def test_the_summary_keeps_reasoning_tokens_apart_from_not_reported() -> None:
    runs = [
        _run("gemini", {"input_tokens": 50, "output_tokens": 112, "reasoning_tokens": 89}),
        _run("gemini", {"input_tokens": 50, "output_tokens": 365, "reasoning_tokens": 342}),
        _run("deepseek", {"input_tokens": 4199, "output_tokens": 274, "reasoning_tokens": None}),
        _run("openai_responses", {"input_tokens": 3409, "output_tokens": 681, "reasoning_tokens": 0}),
    ]
    summary = BENCH.summarize(runs, ["gemini", "deepseek", "openai_responses"])["by_provider"]
    assert summary["gemini"]["tokens"] == {"input": 100, "output": 477, "reasoning": 431}
    assert summary["deepseek"]["tokens"]["reasoning"] is None
    assert summary["openai_responses"]["tokens"]["reasoning"] == 0


def test_the_offline_benchmark_runs_from_generation_core(tmp_path: Path) -> None:
    output = tmp_path / "widget-benchmark"
    args = argparse.Namespace(
        output_dir=output,
        providers=["deterministic"],
        scenario_ids=["flight-status"],
        all=False,
        workers=1,
        min_interval_seconds=0.0,
        quota_retries=0,
        resume_successes=False,
    )

    assert asyncio.run(BENCH.async_main(args)) == 0
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["execution_mode"] == "generation_core"
    assert manifest["summary"]["by_provider"]["deterministic"]["succeeded"] == 1
    result = json.loads(
        (output / "results/deterministic/flight-status.json").read_text(encoding="utf-8")
    )
    assert result["result"]["publish_policy"]["status"] == "publishable"
