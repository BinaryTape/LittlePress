"""Time the answer compiler through its Python face, offline.

Three workloads, each compiled with ``compile_answer`` the way the Cloud API does it:

- ``markdown``: 80 sections of plain Markdown (about 96 KB).
- ``lpmdx``: the three authoring-guide examples repeated 30 times (about 46 KB of LP-MDX).
- ``parity``: the ``compile_answer`` corpus under ``answer/test/parity`` (135 short answers).

For each, the best and median wall time over ``--rounds`` runs; for the two documents, the
time of each stage (the core call, parsing its JSON, the Python ``compile_partial`` face, the
catalog validation) and the throughput of ``--threads`` threads against the same work in
sequence, which shows whether the core releases the GIL. No model is called.

    uv run --directory generation python scripts/run-answer-benchmark.py
    uv run --directory generation python scripts/run-answer-benchmark.py --json build/answer-bench.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import sys
from concurrent.futures import ThreadPoolExecutor
import time
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any

from export_answer_parity import _expected, _models
from littlepress_generation.answer.checks import AnswerCompileError
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.guide import authoring_guide
from littlepress_generation.answer.streaming import compile_partial

GENERATION = Path(__file__).resolve().parents[1]
CATALOG_ID = "https://littlepress.ai/catalogs/base"


def markdown_document() -> str:
    line = "Some *emphasis*, `code`, and a [link](https://example.com/a/b) in a line. " * 16
    return "\n\n".join(f"## Section {index}\n\n{line}" for index in range(80))


def lpmdx_document() -> str:
    blocks = re.findall(r"```(?:lp-mdx|lpmdx|xml|html)?\n(.*?)```", authoring_guide(), re.S)
    return "\n\n".join(blocks * 30)


def parity_inputs() -> list[Callable[[], None]]:
    cases = []
    for path in sorted((GENERATION / "answer/test/parity/compile_answer").glob("*.json")):
        case = json.loads(path.read_text("utf-8"))
        if _expected("compile_answer", case["input"]) != case["expected"]:
            raise ValueError(f"Parity mismatch in {path.name}")
        cases.append(partial(compile_one, _models(case["input"]), case["expected"].get("error")))
    if not cases:
        raise ValueError("No compile_answer parity fixtures found")
    return cases


def compile_one(kwargs: dict[str, Any], error: dict[str, Any] | None) -> None:
    try:
        compile_answer(**kwargs)
    except AnswerCompileError as exc:
        if error is None or type(exc).__name__ != error["type"] or str(exc) != error["message"]:
            raise
    else:
        if error is not None:
            raise ValueError("Expected compile_answer to reject the fixture")


def compile_corpus(cases: list[Callable[[], None]]) -> None:
    for run in cases:
        run()


def compile_document(text: str, fmt: str) -> None:
    compile_answer(text, surface_id="ans", catalog_id=CATALOG_ID, format=fmt)


def best_and_median(run: Callable[[], Any], rounds: int) -> tuple[float, float]:
    times: list[float] = []
    for _ in range(rounds):
        started = time.perf_counter()
        run()
        times.append(time.perf_counter() - started)
    return min(times), statistics.median(times)


def throughput(run: Callable[[], None], threads: int, rounds: int) -> tuple[float, float]:
    """Compiles per second in sequence and with ``threads`` threads doing the same count."""

    started = time.perf_counter()
    for _ in range(threads * rounds):
        run()
    sequential = threads * rounds / (time.perf_counter() - started)

    def repeat() -> None:
        for _ in range(rounds):
            run()

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=threads) as pool:
        workers = [pool.submit(repeat) for _ in range(threads)]
        for worker in workers:
            worker.result()
    threaded = threads * rounds / (time.perf_counter() - started)
    return sequential, threaded


def stages(text: str, fmt: str, rounds: int) -> dict[str, float]:
    """Milliseconds per stage of ``compile_answer`` for one document."""

    from littlepress_generation.a2ui.schema import validate_catalog_messages

    out: dict[str, float] = {}
    try:
        import _littlepress_answer_core as core
    except ModuleNotFoundError as exc:
        if exc.name != "_littlepress_answer_core":
            raise
    else:

        def raw_call() -> str:
            if fmt == "markdown":
                return str(core.compile_partial_markdown(text, True))
            return str(core.compile_partial(text, "lp-mdx", None))

        raw = raw_call()
        out["core_ms"] = best_and_median(raw_call, rounds)[0] * 1000
        out["json_loads_ms"] = best_and_median(lambda: json.loads(raw), rounds)[0] * 1000
    out["compile_partial_ms"] = (
        best_and_median(lambda: compile_partial(text, final=True, format=fmt), rounds)[0] * 1000
    )
    bundle = compile_answer(text, surface_id="ans", catalog_id=CATALOG_ID, format=fmt)
    out["validate_catalog_ms"] = (
        best_and_median(lambda: validate_catalog_messages(bundle["messages"]), rounds)[0] * 1000
    )
    return out


def host_tools_missing() -> list[str]:
    """What the LP-MDX and parity workloads need but this checkout has not built.

    A missing Aegis checker or typesetter does not raise: every script block or formula falls
    back to its text and the diagnostic goes unread, so the timings would measure failed Node
    launches instead of the compiler. Only `unavailable` means a tool is missing; an `invalid`
    verdict comes from a working checker.
    """

    from littlepress_generation.answer import _core
    from littlepress_generation.answer.scripts import default_script_checker
    from littlepress_generation.answer.typeset import default_typesetter

    missing = []
    programs = _core.rust_core.extract_script_programs(lpmdx_document(), True)
    if programs and default_script_checker().check(programs[0]).status == "unavailable":
        missing.append("the Aegis checker (set up generation/aegis-check)")
    if default_typesetter().typeset("x^2", False).status == "unavailable":
        missing.append("the math typesetter (set up generation/typeset)")
    return missing


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--rounds", type=int, default=7, help="timed runs per measurement (default 7)"
    )
    parser.add_argument(
        "--threads", type=int, default=8, help="threads for the throughput measurement (default 8)"
    )
    parser.add_argument(
        "--workload",
        choices=["markdown", "lpmdx", "parity"],
        action="append",
        help="run only these (default all)",
    )
    parser.add_argument("--json", type=Path, help="also write the results to this file")
    args = parser.parse_args()
    chosen = args.workload or ["markdown", "lpmdx", "parity"]
    if set(chosen) - {"markdown"} and (missing := host_tools_missing()):
        print("The benchmark needs " + " and ".join(missing) + ".", file=sys.stderr)
        return 2
    results: dict[str, Any] = {
        "python": sys.version.split()[0],
        "cpu_count": os.cpu_count(),
        "rounds": args.rounds,
        "threads": args.threads,
    }

    documents = {
        "markdown": (markdown_document(), "markdown"),
        "lpmdx": (lpmdx_document(), "lp-mdx"),
    }
    for name in chosen:
        if name == "parity":
            inputs = parity_inputs()
            run_all = partial(compile_corpus, inputs)
            run_all()
            best, median = best_and_median(run_all, args.rounds)
            sequential, threaded = throughput(run_all, args.threads, 1)
            results[name] = {
                "cases": len(inputs),
                "best_ms": best * 1000,
                "median_ms": median * 1000,
                "sequential_per_s": sequential * len(inputs),
                "threaded_per_s": threaded * len(inputs),
            }
            print(
                f"parity corpus, {len(inputs)} answers: best {best * 1000:.1f} ms, median {median * 1000:.1f} ms; "
                f"{args.threads} threads {threaded / sequential:.2f}x the sequential rate"
            )
            continue
        text, fmt = documents[name]
        run = partial(compile_document, text, fmt)
        run()
        best, median = best_and_median(run, args.rounds)
        sequential, threaded = throughput(run, args.threads, 4)
        stage = stages(text, fmt, args.rounds)
        results[name] = {
            "bytes": len(text),
            "best_ms": best * 1000,
            "median_ms": median * 1000,
            "sequential_per_s": sequential,
            "threaded_per_s": threaded,
            **stage,
        }
        print(
            f"{name} ({len(text) / 1024:.0f} KB): best {best * 1000:.1f} ms, median {median * 1000:.1f} ms; "
            f"{args.threads} threads {threaded / sequential:.2f}x the sequential rate"
        )
        print("    " + ", ".join(f"{key[:-3]} {value:.1f} ms" for key, value in stage.items()))
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(results, indent=2) + "\n", "utf-8")
        print(f"wrote {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
