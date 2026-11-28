#!/usr/bin/env python3
"""Run the Aegis UI benchmark: models x scenarios x repeats, plus one change round.

For each run the model writes a program for one scenario from ``aegis-scenarios.json``
with the Aegis UI authoring guide as its instructions. The program is checked with
``ui-check.mjs`` (JSX compile, then a trial run in QuickJS); a program the checker calls
``invalid`` gets one repair with the checker's diagnostics, as production generation
does. The first repeat of every scenario then gets the scenario's ``change_request`` on
top of its program, to see whether the model edits or rewrites.

Every call streams, so the harness records when the first text arrived and how the text
grew, next to tokens, time and cost. Everything is written under
``build/aegis-benchmark/<run-id>/<model>/<scenario>/r<N>/``; ``summary.md`` has the
tables. ``ui-foundation/aegis/runtime/scripts/benchmark-browser.mjs`` then
renders the programs that passed and builds the review gallery.

Paid calls are guarded as in the Report benchmark: ``--yes-spend`` is required; the
ledger (``build/aegis-benchmark/ledger.json``) counts every call across invocations; and
a call is refused before it starts when it would take the ledger past ``--max-calls`` or,
at its worst-case price, past ``--max-usd`` (default 10.00). Calls run in parallel, and a
running call's worst-case price counts against the limit until it settles.

Run from ``generation``. Offline, no model and no cost (a canned program)::

    uv run python scripts/run-aegis-benchmark.py --dry-run --scenario projectile

Paid run, only with authorization::

    uv run python scripts/run-aegis-benchmark.py --all --repeats 3 --yes-spend
"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime
import hashlib
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import threading
from typing import Any
from uuid import uuid4
import json

sys.path.insert(0, str(Path(__file__).resolve().parent))

from littlepress_generation.config import InferenceSettings  # noqa: E402
from littlepress_generation.harness.models import UsageRecord  # noqa: E402
from littlepress_generation.providers.model_client import ProviderRunResult  # noqa: E402
from littlepress_generation.providers.registry import build_surface_authoring_client  # noqa: E402

from aegis_benchmark import (  # noqa: E402
    DEFAULT_CHECKER,
    DEFAULT_GUIDE,
    DEFAULT_OUTPUT_ROOT,
    DEFAULT_SCENARIOS,
    PLACEHOLDER_GUIDE,
    BudgetedClient,
    Checker,
    SharedBudget,
    change_prompt,
    change_similarity,
    command_checker,
    extract_source,
    load_scenarios,
    no_checker,
    run_cell,
    summarize,
    summary_markdown,
    write_json,
)
from report_benchmark import REPO_ROOT, BudgetExceeded, Ledger, ledger_lock  # noqa: E402

DRY_RUN_MODEL = "dry-run:canned"
CANNED_PROGRAM = """```jsx
function App() {
  const [value, setValue] = useState(40);
  return (
    <div>
      <input type="range" min="0" max="90" value={value} onInput={(event) => setValue(Number(event.target.value))} />
      <svg viewBox="0 0 200 100"><circle cx={value * 2} cy="50" r="10" fill="tomato" /></svg>
      <p>{value}</p>
    </div>
  );
}
```"""

ClientFactory = Callable[[InferenceSettings], Any]


class CannedClient:
    """The --dry-run model: the same small program for every prompt, at no cost."""

    def stream_text(self, developer_prompt: str, user_prompt: str) -> Any:
        for start in range(0, len(CANNED_PROGRAM), 40):
            yield CANNED_PROGRAM[start:start + 40]
        yield ProviderRunResult(usage=UsageRecord(provider="dry-run", model="canned", input_tokens=0, output_tokens=0))


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the Aegis UI benchmark with a spending ledger.")
    parser.add_argument("--scenarios-file", type=Path, default=DEFAULT_SCENARIOS)
    parser.add_argument("--scenario", action="append", dest="scenarios", default=[], help="Scenario id; repeat for more.")
    parser.add_argument("--all", action="store_true", help="Every scenario in the file.")
    parser.add_argument("--model", action="append", dest="models", default=[],
                        help="Model ID at the configured endpoint. Repeat to compare models.")
    parser.add_argument("--dry-run", action="store_true", help="No model: a canned program, no cost, no --yes-spend.")
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--no-change-round", action="store_true", help="Skip the change-one-thing round.")
    parser.add_argument("--no-repair", action="store_true", help="Do not give an invalid program its one repair.")
    parser.add_argument("--guide", type=Path, default=DEFAULT_GUIDE, help="The authoring guide sent as instructions.")
    parser.add_argument("--allow-placeholder-guide", action="store_true",
                        help="Use the built-in placeholder when --guide does not exist (paid runs refuse it otherwise).")
    parser.add_argument("--checker", default=None,
                        help=f"Checker command; the source file is appended. Default: node {DEFAULT_CHECKER.relative_to(REPO_ROOT)} when it exists.")
    parser.add_argument("--no-check", action="store_true", help="Record programs without checking them.")
    parser.add_argument("--checker-timeout", type=float, default=60.0)
    parser.add_argument("--max-output-tokens", type=int, default=16_000,
                        help="Output ceiling per call for every model (reasoning included).")
    parser.add_argument("--concurrency", type=int, default=4, help="Calls in flight per model.")
    parser.add_argument("--max-calls", type=int, default=400, help="Total provider calls the ledger may reach.")
    parser.add_argument("--max-usd", type=float, default=10.0, help="Total USD the ledger may reach.")
    parser.add_argument("--ledger", type=Path, default=DEFAULT_OUTPUT_ROOT / "ledger.json")
    parser.add_argument("--output-root", type=Path, default=DEFAULT_OUTPUT_ROOT)
    parser.add_argument("--run-id", default=None)
    parser.add_argument("--yes-spend", action="store_true", help="Required for any paid provider.")
    parser.add_argument("--recheck", metavar="RUN_ID", default=None,
                        help="No model: check the programs a finished run wrote again with the current checker, "
                             "into outcomes-recheck.json and summary-recheck.md next to the first results.")
    return parser.parse_args(argv)


def settings_for(model: str, max_output_tokens: int) -> InferenceSettings:
    settings = InferenceSettings()
    if settings.base_url is None:
        raise ValueError("Configure LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL for live runs.")
    return settings.model_copy(update={"model": model, "max_output_tokens": max_output_tokens})


def effective_settings(settings: InferenceSettings) -> dict[str, Any]:
    """Record the model and limits without credentials or endpoint URLs."""
    return {
        "provider": settings.provider,
        "model": settings.model,
        "max_output_tokens": settings.max_output_tokens,
        "timeout_seconds": settings.timeout_seconds,
        "reasoning": settings.reasoning_effort,
    }


def code_version() -> dict[str, Any] | None:
    try:
        commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=True).stdout.strip()
        changes = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], cwd=REPO_ROOT,
                                 capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return {"commit": commit, "uncommitted_changes": bool(changes)}


def load_guide(args: argparse.Namespace, *, paid: bool) -> tuple[str, dict[str, Any]]:
    if args.guide.is_file():
        text = args.guide.read_text(encoding="utf-8")
        placeholder = False
        shown = str(args.guide.resolve().relative_to(REPO_ROOT)) if args.guide.resolve().is_relative_to(REPO_ROOT) else str(args.guide)
    else:
        if paid and not args.allow_placeholder_guide:
            raise ValueError(
                f"No authoring guide at {args.guide}. A paid run against the placeholder says nothing about the "
                "real guide; pass --guide, or --allow-placeholder-guide on purpose."
            )
        text, placeholder, shown = PLACEHOLDER_GUIDE, True, "(placeholder)"
    return text, {"path": shown, "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(), "placeholder": placeholder}


def choose_checker(args: argparse.Namespace) -> tuple[Checker, str | None]:
    if args.no_check:
        return no_checker, None
    if args.checker:
        command = shlex.split(args.checker)
    elif DEFAULT_CHECKER.is_file():
        command = ["node", str(DEFAULT_CHECKER), "{source}", "--out", "{out}", "--state", "{state}"]
    else:
        print(f"No checker at {DEFAULT_CHECKER}; programs are recorded unchecked. Pass --checker or --no-check.")
        return no_checker, None
    return command_checker(command, timeout_seconds=args.checker_timeout), " ".join(command)


def preflight_checker(checker: Checker) -> None:
    """Check the canned program once; refuse to go on when the checker gives no verdict.

    A checker that cannot run (an unbuilt ``typescript/dist``, no ``node``) would otherwise
    fail every program and, before any spending, that is cheaper to find out here.
    """
    source = extract_source(CANNED_PROGRAM)
    assert source is not None
    with tempfile.TemporaryDirectory(prefix="aegis-checker-preflight-") as folder:
        path = Path(folder) / "preflight.jsx"
        path.write_text(source + "\n", encoding="utf-8")
        try:
            check = checker(path, None)
        except OSError as error:
            raise ValueError(f"The checker cannot run: {error}. Fix --checker (or build the checker) first.") from error
    if check["status"] == "error":
        raise ValueError(
            f"The checker gave no verdict on a known program: {check.get('error')}. "
            f"stderr: {check.get('stderr') or '(empty)'}. Build generation/aegis-check or fix --checker first."
        )


def scenario_record(path: Path, scenarios: list[dict[str, Any]]) -> dict[str, Any]:
    """The scenarios one run used, as written to ``<run>/scenarios.json``: later readers
    (the browser step, a human reviewer) see the text the models were given, even after
    the scenario file changes, and do not read Generation Core's source tree."""
    raw = path.read_bytes()
    shown = str(path.resolve().relative_to(REPO_ROOT)) if path.resolve().is_relative_to(REPO_ROOT) else str(path)
    return {"version": 1, "source": shown, "sha256": hashlib.sha256(raw).hexdigest(), "scenarios": scenarios}


def recheck(args: argparse.Namespace) -> int:
    """Check every attempt of a finished run again, with no model call.

    A first attempt that now passes stands on its own, so its repair (made because the old
    checker failed it) no longer counts; otherwise the repair, checked again, is the result.
    The first results stay where they were, as the numbers before the fix.
    """
    root = args.output_root / args.recheck
    checker, checker_label = choose_checker(args)
    if checker_label is None:
        raise ValueError("--recheck needs a checker.")
    preflight_checker(checker)
    outcomes = json.loads((root / "outcomes.json").read_text(encoding="utf-8"))
    rechecked: list[dict[str, Any]] = []
    for outcome in outcomes:
        directory = root / outcome["model"].replace(":", "__") / outcome["scenario"] / f"r{outcome['repeat']}"
        state = directory / "host-state.json"
        attempts = []
        for attempt in outcome["attempts"]:
            source = directory / f"{attempt['kind']}.jsx"
            if not source.is_file():
                attempts.append(attempt)
                continue
            copy = directory / f"{attempt['kind']}.recheck.jsx"
            copy.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
            check = checker(copy, state if state.is_file() else None)
            compiled = check.pop("compiled", None)
            if isinstance(compiled, str):
                (directory / f"{attempt['kind']}.recheck.compiled.js").write_text(compiled, encoding="utf-8")
            write_json(directory / f"{attempt['kind']}.recheck.check.json", check)
            attempts.append({**attempt, "status": check["status"], "diagnostics": check.get("diagnostics", []),
                             "smoke": check.get("smoke"), "unsupported": check.get("unsupported")})
            if check["status"] == "ok":
                break  # a later repair answered a failure that no longer happens
        final = attempts[-1]
        compiled_file = f"{final['kind']}.recheck.compiled.js"
        rechecked.append({
            **outcome,
            "first_status": attempts[0]["status"],
            "final_status": final["status"],
            "repaired": len(attempts) > 1,
            "final_compiled_file": compiled_file if (directory / compiled_file).is_file() else None,
            "attempts": attempts,
        })
        print(f"{outcome['model']} {outcome['scenario']} r{outcome['repeat']} {outcome['round']}: "
              f"{outcome['first_status']} -> {attempts[0]['status']}")
    plan = json.loads((root / "plan.json").read_text(encoding="utf-8"))
    plan = {**plan, "checker": checker_label, "rechecked_at": datetime.now(UTC).isoformat(), "code_version": code_version()}
    summary = summarize(rechecked)
    write_json(root / "outcomes-recheck.json", rechecked)
    write_json(root / "summary-recheck.json", summary)
    table = summary_markdown(summary, plan)
    (root / "summary-recheck.md").write_text(table, encoding="utf-8")
    print(table)
    return 0


def run(args: argparse.Namespace, *, client_factory: ClientFactory | None = None) -> int:
    if args.recheck:
        return recheck(args)
    if args.repeats < 1:
        raise ValueError("--repeats must be at least 1.")
    scenarios = load_scenarios(args.scenarios_file)
    by_id = {scenario["id"]: scenario for scenario in scenarios}
    chosen = list(by_id) if args.all else list(args.scenarios)
    unknown = [item for item in chosen if item not in by_id]
    if unknown:
        raise ValueError(f"Unknown scenario ids: {', '.join(unknown)}")
    if not chosen:
        raise ValueError("Choose scenarios: --scenario <id> or --all.")
    if args.dry_run and args.models:
        raise ValueError("--dry-run calls no model; drop --model.")
    paid = not args.dry_run
    models = []
    if paid:
        model_ids = args.models or [InferenceSettings().model or ""]
        models = [("chat_completions", model) for model in model_ids]
    guide, guide_info = load_guide(args, paid=paid)
    checker, checker_label = choose_checker(args)
    if checker_label is not None:
        preflight_checker(checker)
    change_round = not args.no_change_round
    first_calls = max(len(models), 1) * len(chosen) * (args.repeats + (1 if change_round else 0))
    ledger = Ledger.load(args.ledger)
    print(
        f"Plan: {max(len(models), 1)} model(s) x {len(chosen)} scenario(s) x {args.repeats} repeat(s)"
        f"{' + 1 change round' if change_round else ''} = {first_calls} call(s), up to {first_calls * 2} with repairs."
    )
    if paid:
        print(f"Ledger {args.ledger}: {ledger.calls} call(s), ${ledger.usd:.4f} so far; "
              f"limits --max-calls {args.max_calls}, --max-usd {args.max_usd:.2f}.")
        if not args.yes_spend:
            print("Not started: a paid run needs --yes-spend and explicit authorization for this run.")
            return 2
        if ledger.calls + first_calls > args.max_calls:
            print(f"Not started: {first_calls} planned call(s) would take the ledger past --max-calls {args.max_calls}.")
            return 3
        with ledger_lock(args.ledger):
            ledger = Ledger.load(args.ledger)  # another run may have finished since the plan
            return _run_matrix(args, [by_id[item] for item in chosen], models, ledger, guide, guide_info,
                               checker, checker_label, change_round, client_factory)
    dry_ledger = Ledger(path=args.output_root / "dry-run-ledger.json")
    return _run_matrix(args, [by_id[item] for item in chosen], models, dry_ledger, guide, guide_info,
                       checker, checker_label, change_round, client_factory)


def _run_matrix(
    args: argparse.Namespace,
    scenarios: list[dict[str, Any]],
    models: list[tuple[str, str]],
    ledger: Ledger,
    guide: str,
    guide_info: dict[str, Any],
    checker: Checker,
    checker_label: str | None,
    change_round: bool,
    client_factory: ClientFactory | None,
) -> int:
    scenario_info = scenario_record(args.scenarios_file, scenarios)
    run_id = args.run_id or f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}-{uuid4().hex[:6]}"
    root = args.output_root / run_id
    settings = {f"{provider}:{model}": settings_for(model, args.max_output_tokens) for provider, model in models}
    ran_with = {label: effective_settings(item) for label, item in settings.items()}
    plan = {
        "run_id": run_id,
        "code_version": code_version(),
        "models": list(settings) or [DRY_RUN_MODEL],
        "settings": ran_with,
        "scenarios": [scenario["id"] for scenario in scenarios],
        "scenarios_file": {"path": "scenarios.json", "source": scenario_info["source"], "sha256": scenario_info["sha256"]},
        "repeats": args.repeats,
        "change_round": change_round,
        "repair": not args.no_repair,
        "guide": guide_info,
        "checker": checker_label,
        "max_calls": args.max_calls,
        "max_usd": args.max_usd,
        "ledger": str(args.ledger),
    }
    write_json(root / "plan.json", plan)
    write_json(root / "scenarios.json", scenario_info)
    (root / "guide.md").write_text(guide, encoding="utf-8")
    budget = SharedBudget(ledger=ledger, max_calls=args.max_calls, max_usd=args.max_usd)
    stop = threading.Event()
    stopped_by: list[str] = []
    outcomes: list[dict[str, Any]] = []
    outcomes_lock = threading.Lock()

    def job(label: str, scenario: dict[str, Any], repeat: int) -> None:
        if stop.is_set():
            return
        if label == DRY_RUN_MODEL:
            inner: Any = CannedClient()
            price_model = "deepseek-flash"  # priced like a cheap model; the canned client reports 0 tokens
        else:
            inner = (client_factory or build_surface_authoring_client)(settings[label])
            price_model = label.partition(":")[2]
        client = BudgetedClient(
            inner=inner, budget=budget, model=price_model, max_output_tokens=args.max_output_tokens,
            context={"run_id": run_id, "model": label, "scenario": scenario["id"], "repeat": repeat},
            free=label == DRY_RUN_MODEL,
        )
        directory = root / label.replace(":", "__") / scenario["id"] / f"r{repeat}"
        base = {"model": label, "repeat": repeat}
        line = f"{label} {scenario['id']} r{repeat}:"
        try:
            generated = run_cell(client, guide, scenario, directory=directory, checker=checker,
                                 repair=not args.no_repair, extra={**base, "round": "generate"})
            source = generated.pop("_final_source")
            with outcomes_lock:
                outcomes.append(generated)
            line += f" {generated['first_status']} -> {generated['final_status']}"
            if generated["repair_refused"]:
                raise BudgetExceeded(generated["repair_refused"])
            if change_round and repeat == 1 and source and not stop.is_set():
                changed = run_cell(client, guide, scenario, directory=directory, checker=checker,
                                   repair=not args.no_repair, extra={**base, "round": "change"},
                                   first_kind="change", first_prompt=change_prompt(scenario, source))
                after = changed.pop("_final_source")
                changed["similarity"] = change_similarity(source, after) if after else None
                write_json(directory / "change.outcome.json", changed)
                with outcomes_lock:
                    outcomes.append(changed)
                line += f"; change {changed['final_status']} (kept {changed['similarity']})"
                if changed["repair_refused"]:
                    raise BudgetExceeded(changed["repair_refused"])
        except BudgetExceeded as error:
            stop.set()
            stopped_by.append(f"stopped by the budget: {error}")
            print(f"{line} stopped: {error}")
            return
        except BaseException:
            stop.set()  # before this worker takes the next queued job
            raise
        print(line)

    labels = list(settings) or [DRY_RUN_MODEL]
    for label in settings:  # a missing key fails here, before any call
        (client_factory or build_surface_authoring_client)(settings[label])
    pool = ThreadPoolExecutor(max_workers=max(1, args.concurrency) * len(labels))
    interrupted: BaseException | None = None
    try:
        futures = [pool.submit(job, label, scenario, repeat)
                   for repeat in range(1, args.repeats + 1) for scenario in scenarios for label in labels]
        for future in as_completed(futures):
            future.result()
    except BaseException as error:  # Ctrl-C or a failing job: start no new call, keep what is paid for
        interrupted = error
        stop.set()
        stopped_by.insert(0, f"interrupted by {type(error).__name__}: {error}"[:500])
        print(f"Stopping: {stopped_by[0]}; waiting for the calls already running.")
    finally:
        pool.shutdown(wait=True, cancel_futures=True)

    outcomes.sort(key=lambda item: (item["model"], item["scenario"], item["repeat"], item["round"]))
    summary = summarize(outcomes)
    summary["incomplete"] = stopped_by[0] if stopped_by else None
    write_json(root / "outcomes.json", outcomes)
    write_json(root / "summary.json", summary)
    table = summary_markdown(summary, plan)
    (root / "summary.md").write_text(table, encoding="utf-8")
    print(table)
    print(f"Ledger now: {ledger.calls} call(s), ${ledger.usd:.4f}.")
    print(f"Wrote {root}")
    if interrupted is not None:
        raise interrupted
    return 1 if stop.is_set() else 0


def main(argv: list[str] | None = None) -> int:
    try:
        return run(parse_args(argv))
    except (ValueError, BudgetExceeded) as error:
        print(error)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
