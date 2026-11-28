#!/usr/bin/env python3
"""Run the cross-domain Widget benchmark through Generation Core."""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers.errors import ProviderRateLimited
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.workflow import create_widget_surface

# Beside this script: Python puts a script's own directory first on the import path.
from widget_scenarios import list_widget_scenarios


DEFAULT_SCENARIO_IDS = (
    "flight-status",
    "package-tracking",
    "hotel-results",
    "revenue-snapshot",
    "task-queue",
    "onboarding-progress",
    "export-progress",
    "plan-recommendation",
    "multi-select-handoff",
    "quick-feedback",
    "profile-form-handoff",
    "meeting-slot-handoff",
    "model-comparison",
    "pricing-comparison",
    "retention-trend",
    "spend-breakdown",
    "purchase-review",
    "production-approval",
    "incident-status",
    "meeting-brief",
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate real LittlePress Widget artifacts and retain auditable results."
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        required=True,
        help="Directory for manifest.json and per-run JSON artifacts.",
    )
    parser.add_argument(
        "--providers",
        nargs="+",
        choices=["deterministic", "chat_completions"],
        default=["deterministic"],
    )
    parser.add_argument(
        "--scenario",
        action="append",
        dest="scenario_ids",
        help="Scenario id to run. Repeat to select more than one.",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Run every Generation Core scenario instead of the default set of 20.",
    )
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument(
        "--min-interval-seconds",
        type=float,
        default=0.0,
        help="Minimum interval between request starts. Useful for a provider's free-tier quota.",
    )
    parser.add_argument(
        "--quota-retries",
        type=int,
        default=0,
        help="Retry upstream quota failures this many times using the provider retry hint.",
    )
    parser.add_argument(
        "--resume-successes",
        action="store_true",
        help="Keep successful result files and rerun only missing or failed matrix cells.",
    )
    return parser.parse_args()


def load_scenarios() -> list[dict[str, Any]]:
    """Read the benchmark fixtures from their Generation Core owner."""

    return [scenario.model_dump(mode="json") for scenario in list_widget_scenarios()]


class RequestPacer:
    def __init__(self, min_interval_seconds: float) -> None:
        self._min_interval_seconds = min_interval_seconds
        self._last_started = 0.0
        self._lock = asyncio.Lock()

    async def wait_for_turn(self) -> None:
        async with self._lock:
            now = time.monotonic()
            delay = self._min_interval_seconds - (now - self._last_started)
            if delay > 0:
                await asyncio.sleep(delay)
            self._last_started = time.monotonic()


def quota_retry_delay(error: BaseException) -> float | None:
    """Return a provider's retry delay only for a temporary rate limit."""

    if not isinstance(error, ProviderRateLimited):
        return None
    return max(error.retry_after_seconds or 15.0, 1.0)


async def run_one(
    *,
    semaphore: asyncio.Semaphore,
    pacer: RequestPacer,
    provider: str,
    settings: InferenceSettings,
    scenario: dict[str, Any],
    quota_retries: int,
) -> dict[str, Any]:
    scenario_id = str(scenario["id"])
    wall_started = time.perf_counter()
    attempt_errors: list[dict[str, Any]] = []
    for attempt in range(quota_retries + 1):
        try:
            async with semaphore:
                await pacer.wait_for_turn()
                request_started = time.perf_counter()
                output = await asyncio.to_thread(
                    create_widget_surface,
                    WidgetSurfaceRequest.model_validate(scenario["request"]),
                    settings,
                )
                elapsed_ms = round((time.perf_counter() - request_started) * 1_000)
            return {
                "scenario_id": scenario_id,
                "provider": provider,
                "ok": True,
                "status_code": None,
                "attempts": attempt + 1,
                "elapsed_ms": elapsed_ms,
                "wall_elapsed_ms": round((time.perf_counter() - wall_started) * 1_000),
                "attempt_errors": attempt_errors,
                "result": output.model_dump(mode="json"),
            }
        except Exception as exc:  # Keep the matrix running for an auditable failure set.
            elapsed_ms = round((time.perf_counter() - request_started) * 1_000)
            retry_delay = quota_retry_delay(exc)
            attempt_errors.append(
                {
                    "attempt": attempt + 1,
                    "status_code": None,
                    "elapsed_ms": elapsed_ms,
                    "error": f"{type(exc).__name__}: {exc}"[:4_000],
                }
            )
            if retry_delay is not None and attempt < quota_retries:
                await asyncio.sleep(retry_delay + 1.0)
                continue
            return {
                "scenario_id": scenario_id,
                "provider": provider,
                "ok": False,
                "status_code": None,
                "attempts": attempt + 1,
                "elapsed_ms": elapsed_ms,
                "wall_elapsed_ms": round((time.perf_counter() - wall_started) * 1_000),
                "attempt_errors": attempt_errors,
                "error": f"{type(exc).__name__}: {exc}"[:4_000],
            }
    raise AssertionError("Unreachable benchmark retry state.")


def component_types(run: dict[str, Any]) -> list[str]:
    if not run["ok"]:
        return []
    result = run["result"]
    messages = result.get("a2ui", {}).get("messages", [])
    types: list[str] = []
    for message in messages:
        operation = message.get("createSurface") or message.get("updateComponents") or {}
        components = operation.get("components")
        if not isinstance(components, list):
            components = []
        for component in components:
            component_type = component.get("component")
            if isinstance(component_type, str):
                types.append(component_type)
    return types


def summarize(runs: list[dict[str, Any]], providers: list[str]) -> dict[str, Any]:
    by_provider: dict[str, Any] = {}
    for provider in providers:
        selected = [run for run in runs if run["provider"] == provider]
        successes = [run for run in selected if run["ok"]]
        latencies = [
            int(run["result"].get("timings_ms", {}).get("total", run["elapsed_ms"]))
            for run in successes
        ]
        repairs = [int(run["result"].get("repair_count", 0)) for run in successes]
        publishable = [
            run
            for run in successes
            if run["result"].get("publish_policy", {}).get("status") == "publishable"
        ]
        usage = [run["result"].get("trace", {}).get("usage", {}) for run in successes]
        reasoning = [
            item["reasoning_tokens"]
            for item in usage
            if isinstance(item.get("reasoning_tokens"), int)
        ]
        components = Counter(
            component for run in successes for component in component_types(run)
        )
        by_provider[provider] = {
            "requested": len(selected),
            "succeeded": len(successes),
            "failed": len(selected) - len(successes),
            "publishable": len(publishable),
            "repair_count": sum(repairs),
            "repair_rate": round(sum(value > 0 for value in repairs) / len(successes), 4)
            if successes
            else None,
            "latency_ms": {
                "median": round(statistics.median(latencies)) if latencies else None,
                "mean": round(statistics.fmean(latencies)) if latencies else None,
                "max": max(latencies) if latencies else None,
            },
            "tokens": {
                "input": sum(int(item.get("input_tokens", 0)) for item in usage),
                "output": sum(int(item.get("output_tokens", 0)) for item in usage),
                # Already counted in "output"; None when no run reported a count.
                "reasoning": sum(reasoning) if reasoning else None,
            },
            "component_frequency": dict(components.most_common()),
            "failures": [
                {
                    "scenario_id": run["scenario_id"],
                    "error": run.get("error", "Unknown failure"),
                }
                for run in selected
                if not run["ok"]
            ],
        }
    return {"by_provider": by_provider}


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


async def async_main(args: argparse.Namespace) -> int:
    if args.workers < 1:
        raise ValueError("--workers must be at least 1.")
    if args.min_interval_seconds < 0:
        raise ValueError("--min-interval-seconds cannot be negative.")
    if args.quota_retries < 0:
        raise ValueError("--quota-retries cannot be negative.")

    scenarios = load_scenarios()
    settings_by_provider = {
        provider: InferenceSettings.model_construct()
        if provider == "deterministic" else InferenceSettings()
        for provider in args.providers
    }
    live_settings = settings_by_provider.get("chat_completions")
    if live_settings is not None and live_settings.base_url is None:
        raise ValueError("Configure LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL for live runs.")

    by_id = {str(scenario["id"]): scenario for scenario in scenarios}
    selected_ids = list(by_id) if args.all else list(args.scenario_ids or DEFAULT_SCENARIO_IDS)
    unknown = [scenario_id for scenario_id in selected_ids if scenario_id not in by_id]
    if unknown:
        raise ValueError(f"Unknown scenario ids: {', '.join(unknown)}")

    selected = [by_id[scenario_id] for scenario_id in selected_ids]
    semaphore = asyncio.Semaphore(args.workers)
    pacer = RequestPacer(args.min_interval_seconds)
    output_dir = args.output_dir.resolve()
    previous_manifest_path = output_dir / "manifest.json"
    previous_manifest: dict[str, Any] = {}
    if args.resume_successes and previous_manifest_path.exists():
        previous_manifest = json.loads(previous_manifest_path.read_text(encoding="utf-8"))
    pending: list[tuple[str, dict[str, Any]]] = []
    resumed_runs: list[dict[str, Any]] = []
    for provider in args.providers:
        for scenario in selected:
            result_path = output_dir / "results" / provider / f"{scenario['id']}.json"
            if args.resume_successes and result_path.exists():
                previous = json.loads(result_path.read_text(encoding="utf-8"))
                if previous.get("ok") is True:
                    previous["resumed"] = True
                    resumed_runs.append(previous)
                    continue
            pending.append((provider, scenario))
    runs = await asyncio.gather(
        *(
            run_one(
                semaphore=semaphore,
                pacer=pacer,
                provider=provider,
                settings=settings_by_provider[provider],
                scenario=scenario,
                quota_retries=args.quota_retries,
            )
            for provider, scenario in pending
        )
    )
    runs = [*resumed_runs, *runs]

    generated_at = datetime.now(UTC).isoformat()
    for run in runs:
        if run.get("resumed"):
            continue
        write_json(
            output_dir / "results" / run["provider"] / f"{run['scenario_id']}.json",
            run,
        )

    manifest_providers = list(
        dict.fromkeys([*previous_manifest.get("providers", []), *args.providers])
    )
    manifest_scenario_ids = list(
        dict.fromkeys([*previous_manifest.get("scenario_ids", []), *selected_ids])
    )
    summary_runs: list[dict[str, Any]] = []
    for provider in manifest_providers:
        for scenario_id in manifest_scenario_ids:
            result_path = output_dir / "results" / provider / f"{scenario_id}.json"
            if result_path.exists():
                summary_runs.append(json.loads(result_path.read_text(encoding="utf-8")))

    definitions = {
        str(item["id"]): item
        for item in previous_manifest.get("scenario_definitions", [])
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    definitions.update({str(item["id"]): item for item in selected})

    manifest = {
        "benchmark_version": "widget-cross-domain-v1",
        "generated_at": generated_at,
        "execution_mode": "generation_core",
        "scenario_ids": manifest_scenario_ids,
        "providers": manifest_providers,
        "workers": args.workers,
        "min_interval_seconds": args.min_interval_seconds,
        "quota_retries": args.quota_retries,
        "scenario_definitions": [definitions[scenario_id] for scenario_id in manifest_scenario_ids],
        "summary": summarize(summary_runs, manifest_providers),
    }
    write_json(output_dir / "manifest.json", manifest)

    print(json.dumps(manifest["summary"], ensure_ascii=False, indent=2))
    print(f"Wrote benchmark artifacts to {output_dir}")
    return 0 if all(run["ok"] for run in summary_runs) else 1


def main() -> int:
    return asyncio.run(async_main(parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
