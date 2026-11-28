#!/usr/bin/env python3
"""Run the Flow Report benchmark: chosen models x cases x repeats, with a spending ledger.

Each case is converted to a ``ReportRequest`` (the question plus the case's mock query
results in ``data``; the answer key stays out) and sent through Generation Core's
``create_report``. A run ends ``ok`` (a report), ``failed`` at a named stage, or
``stopped_by_budget``. For every run the harness writes the request, each provider call
(raw output, usage, cost, time), the result (a ``ReportOutput``) or the failed run record,
and a score against the answer key, under ``build/report-benchmark/<run-id>/``.

``--request FILE`` also runs a ``ReportRequest`` saved as JSON, as it is: no conversion
and no answer key, so its score lists no key values. Its case id is the file's folder
name and the request's locale, for example ``tencent-2026-q2.zh-CN``.

Paid calls are guarded three ways: ``--yes-spend`` is required; a persistent ledger
(``build/report-benchmark/ledger.json``) counts every provider call, repairs included,
across invocations; and a call is refused before it starts when it would take the ledger
past ``--max-calls`` (default 100) or, at its worst-case price, past ``--max-usd``
(default 10.00). Each paid run needs explicit authorization for that run.

``plan.json`` and every ``outcome.json`` also record what the run ran with: the commit
under test (and whether the tree had uncommitted changes) and, per model, the output
ceiling, timeout and reasoning level in effect after ``report_settings``. Two runs of the
same model and prompt can then be compared on the same conditions. Only those fields are
written, never the whole settings: the provider keys live there too.

Run from ``generation``. Dry run, no model and no cost::

    uv run python scripts/run-report-benchmark.py --provider deterministic --all --sample \\
        --cases-dir <benchmark cases directory>

Paid run, only with authorization::

    uv run python scripts/run-report-benchmark.py --model gemini:gemini-3.8-flash \\
        --sample --max-usd 1 --yes-spend
"""

from __future__ import annotations

import argparse
from datetime import UTC, datetime
import json
from pathlib import Path
import subprocess
import sys
from typing import Any
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))

from littlepress_generation.config import InferenceSettings  # noqa: E402
from littlepress_generation.providers.registry import build_surface_authoring_client  # noqa: E402
from littlepress_generation.report.models import ReportRequest  # noqa: E402
from littlepress_generation.report.offline import (  # noqa: E402
    offline_sample_request,
)
from littlepress_generation.report.workflow import (  # noqa: E402
    ReportGenerationError,
    create_report,
    report_settings,
)
from report_benchmark import (  # noqa: E402
    DEFAULT_CASES_DIR,
    DEFAULT_OUTPUT_ROOT,
    REPO_ROOT,
    BudgetExceeded,
    ClientFactory,
    Ledger,
    LedgerClient,
    case_to_request,
    ledger_lock,
    load_answer_keys,
    load_cases,
    score_report,
    summarize,
    summary_markdown,
    write_json,
)

SAMPLE_CASE = "marketing-profit-conflict"



def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the Flow Report benchmark with a spending ledger.")
    parser.add_argument("--cases-dir", type=Path, default=DEFAULT_CASES_DIR)
    parser.add_argument("--case", action="append", dest="cases", default=[], help="Benchmark case id; repeat for more.")
    parser.add_argument("--all", action="store_true", help="Every case in the benchmark index.")
    parser.add_argument("--sample", action="store_true", help=f"Also run the Report A sample ({SAMPLE_CASE}).")
    parser.add_argument(
        "--request",
        action="append",
        dest="request_files",
        type=Path,
        default=[],
        help="A ReportRequest JSON file, run as it is; repeat for more.",
    )
    parser.add_argument(
        "--model",
        action="append",
        dest="models",
        default=[],
        help="Model ID at the configured endpoint. Repeat to compare models.",
    )
    parser.add_argument(
        "--provider",
        choices=["deterministic"],
        help="Run offline with the deterministic provider: no model call, no cost, no ledger entry.",
    )
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--max-calls", type=int, default=100, help="Total provider calls the ledger may reach.")
    parser.add_argument("--max-usd", type=float, default=10.0, help="Total USD the ledger may reach.")
    parser.add_argument("--ledger", type=Path, default=DEFAULT_OUTPUT_ROOT / "ledger.json")
    parser.add_argument("--output-root", type=Path, default=DEFAULT_OUTPUT_ROOT)
    parser.add_argument("--run-id")
    parser.add_argument("--yes-spend", action="store_true", help="Required for any paid provider.")
    return parser.parse_args(argv)


def sample_request() -> dict[str, Any]:
    """The Report A sample request owned by Generation Core."""
    return offline_sample_request(SAMPLE_CASE).model_dump(mode="json")


def settings_for(provider: str, model: str) -> InferenceSettings:
    if provider == "deterministic":
        return InferenceSettings.model_construct()
    settings = InferenceSettings()
    if settings.base_url is None:
        raise ValueError("Configure LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL for live runs.")
    return report_settings(settings.model_copy(update={"report_model": model}))


def effective_settings(settings: InferenceSettings) -> dict[str, Any]:
    """Record the model and limits without credentials or endpoint URLs."""
    if settings.provider == "deterministic":
        return {"provider": settings.provider}
    return {
        "provider": settings.provider,
        "model": settings.model,
        "max_output_tokens": settings.max_output_tokens,
        "timeout_seconds": settings.timeout_seconds,
        "reasoning": settings.reasoning_effort,
    }


def code_version() -> dict[str, Any] | None:
    """The commit under test and whether tracked files had uncommitted changes; None without git."""
    try:
        commit = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=True
        ).stdout.strip()
        changes = subprocess.run(
            ["git", "status", "--porcelain", "--untracked-files=no"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return {"commit": commit, "uncommitted_changes": bool(changes)}


def run(args: argparse.Namespace, *, client_factory: ClientFactory | None = None) -> int:
    if args.repeats < 1:
        raise ValueError("--repeats must be at least 1.")
    requests: dict[str, dict[str, Any]] = {}
    keys: dict[str, dict[str, Any]] = {}
    if args.all or args.cases:
        if args.cases_dir is None:
            raise ValueError("Benchmark cases need --cases-dir or LITTLEPRESS_REPORT_BENCHMARK_CASES.")
        cases = load_cases(args.cases_dir)
        chosen = list(cases) if args.all else list(args.cases)
        unknown = [case for case in chosen if case not in cases]
        if unknown:
            raise ValueError(f"Unknown case ids: {', '.join(unknown)}")
        requests.update({case: case_to_request(cases[case]) for case in chosen})
        keys = load_answer_keys(args.cases_dir)
    if args.sample:
        requests[SAMPLE_CASE] = sample_request()
    for path in args.request_files:
        payload = json.loads(path.read_text(encoding="utf-8"))
        case = f"{path.resolve().parent.name}.{payload.get('locale')}"
        if case in requests:
            raise ValueError(f"Two requests share the case id {case}.")
        requests[case] = payload
    if not requests:
        raise ValueError("Choose cases: --case <id>, --all, --sample and/or --request <file>.")
    for case, payload in requests.items():
        ReportRequest.model_validate(payload)  # a bad conversion fails here, before any call

    offline = args.provider == "deterministic"
    if offline and args.models:
        raise ValueError("--provider deterministic runs no model; drop --model.")
    if offline:
        models = [("deterministic", "report-offline-v0")]
    else:
        settings = InferenceSettings()
        model_ids = args.models or [settings.report_model or settings.model or ""]
        models = [("chat_completions", model) for model in model_ids]
    first_calls = 0 if offline else len(models) * len(requests) * args.repeats
    ledger = Ledger.load(args.ledger)
    print(
        f"Plan: {len(models)} model(s) x {len(requests)} case(s) x {args.repeats} repeat(s) = "
        f"{first_calls} provider call(s), up to {first_calls * 2} with repairs."
    )
    if not offline:
        print(
            f"Ledger {args.ledger}: {ledger.calls} call(s), ${ledger.usd:.4f} so far; "
            f"limits --max-calls {args.max_calls}, --max-usd {args.max_usd:.2f}."
        )
        if not args.yes_spend:
            print("Not started: a paid run needs --yes-spend and explicit authorization for this run.")
            return 2
        if ledger.calls + first_calls > args.max_calls:
            print(
                f"Not started: {first_calls} planned call(s) would take the ledger past "
                f"--max-calls {args.max_calls}. Run fewer cases or raise the limit."
            )
            return 3

    if offline:
        return _run_matrix(args, requests, keys, models, ledger, offline=True, client_factory=client_factory)
    with ledger_lock(args.ledger):
        # Re-read under the lock: another run may have finished since the plan was printed.
        ledger = Ledger.load(args.ledger)
        if ledger.calls + first_calls > args.max_calls:
            print(f"Not started: the ledger now has {ledger.calls} call(s); see --max-calls.")
            return 3
        return _run_matrix(args, requests, keys, models, ledger, offline=False, client_factory=client_factory)


def _run_matrix(
    args: argparse.Namespace,
    requests: dict[str, dict[str, Any]],
    keys: dict[str, dict[str, Any]],
    models: list[tuple[str, str]],
    ledger: Ledger,
    *,
    offline: bool,
    client_factory: ClientFactory | None,
) -> int:
    first_calls = 0 if offline else len(models) * len(requests) * args.repeats
    run_id = args.run_id or f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}-{uuid4().hex[:6]}"
    root = args.output_root / run_id
    model_settings = {f"{provider}:{model}": settings_for(provider, model) for provider, model in models}
    ran_with = {label: effective_settings(settings) for label, settings in model_settings.items()}
    code = code_version()
    write_json(
        root / "plan.json",
        {
            "run_id": run_id,
            "code": code,
            "models": [f"{provider}:{model}" for provider, model in models],
            "settings": ran_with,
            "cases": list(requests),
            "repeats": args.repeats,
            "planned_calls": first_calls,
            "max_calls": args.max_calls,
            "max_usd": args.max_usd,
            "ledger": str(args.ledger),
        },
    )
    runs: list[dict[str, Any]] = []
    stopped = False
    for provider, model in models:
        label = f"{provider}:{model}"
        settings = model_settings[label]
        for case, payload in requests.items():
            for repeat in range(1, args.repeats + 1):
                if stopped:
                    break
                folder = root / label.replace(":", "__") / case / f"r{repeat}"
                request = ReportRequest.model_validate(payload)
                write_json(folder / "request.json", payload)
                client: LedgerClient | None = None
                row: dict[str, Any] = {"model": label, "case": case, "repeat": repeat}
                try:
                    if not offline:
                        inner = (client_factory or build_surface_authoring_client)(settings)
                        client = LedgerClient(
                            inner=inner,
                            ledger=ledger,
                            model=model,
                            max_calls=args.max_calls,
                            max_usd=args.max_usd,
                            max_output_tokens=settings.max_output_tokens,
                            context={"run_id": run_id, "model": label, "case": case, "repeat": repeat},
                        )
                    output = create_report(request, settings, client=client)
                except BudgetExceeded as error:
                    row.update(status="stopped_by_budget", error=str(error))
                    stopped = True
                except ReportGenerationError as error:
                    row.update(
                        status="failed",
                        stage=error.stage,
                        error=str(error),
                        repair_count=error.run.repair_count,
                        total_ms=error.run.timings_ms.get("total"),
                    )
                    write_json(folder / "run.json", error.run.model_dump(mode="json"))
                except Exception as error:  # a provider failure; keep the rest of the matrix
                    row.update(status="failed", stage="provider", error=f"{type(error).__name__}: {error}")
                else:
                    result = output.model_dump(mode="json")
                    write_json(folder / "result.json", result)
                    score = score_report(result, payload, keys.get(case))
                    write_json(folder / "score.json", score)
                    row.update(status="ok", warnings=output.run.warnings)
                    row.update(
                        repair_count=output.run.repair_count,
                        total_ms=output.run.timings_ms.get("total"),
                        cost_usd=output.run.cost_usd,
                        score=score,
                    )
                row["calls"] = client.log if client is not None else []
                write_json(folder / "calls.json", row["calls"])
                write_json(
                    folder / "outcome.json",
                    {
                        **{key: value for key, value in row.items() if key != "calls"},
                        "code": code,
                        "settings": ran_with[label],
                    },
                )
                runs.append(row)
                print(f"{label} {case} r{repeat}: {row['status']}{' at ' + row['stage'] if 'stage' in row else ''}")
    summary = summarize(runs)
    write_json(root / "summary.json", summary)
    table = summary_markdown(summary)
    (root / "summary.md").write_text(table, encoding="utf-8")
    print(table)
    if not offline:
        print(f"Ledger now: {ledger.calls} call(s), ${ledger.usd:.4f}.")
    print(f"Wrote {root}")
    finished = all(item["status"] in ("ok",) for item in runs)
    return 0 if finished and not stopped else 1


def main(argv: list[str] | None = None) -> int:
    try:
        return run(parse_args(argv))
    except (ValueError, BudgetExceeded) as error:
        print(error)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
