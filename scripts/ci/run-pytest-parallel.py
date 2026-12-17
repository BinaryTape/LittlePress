#!/usr/bin/env python3
"""Run a pytest suite across parallel worker subprocesses without external plugins.

Collects test node IDs once via `pytest --collect-only -q`, shards them across N independent
pytest processes (each with its own pytest cache_dir), and forwards full output on any failure.
Suites up to 600 items shard per test node (so heavy parametrized files spread across workers);
larger suites shard per test file balanced by collected test count.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

OPTIONS_WITH_VALUE = frozenset(
    {
        "-k",
        "-m",
        "-o",
        "-c",
        "-W",
        "-p",
        "--rootdir",
        "--confcutdir",
        "--ignore",
        "--ignore-glob",
        "--deselect",
        "--maxfail",
        "--durations",
        "--tb",
        "-r",
        "--import-mode",
        "--cov",
        "--junitxml",
        "--basetemp",
    }
)

_SUMMARY_COUNT_RE = re.compile(
    r"\b(\d+)\s+(passed|skipped|xfailed|xpassed|failed|errors?|warnings?|deselected)\b"
)
_OUTCOME_KEYS = ("passed", "skipped", "xfailed", "xpassed", "failed", "error")


def _parse_summary_counts(summary_line: str) -> dict[str, int]:
    counts: dict[str, int] = defaultdict(int)
    for raw_count, label in _SUMMARY_COUNT_RE.findall(summary_line):
        key = label.rstrip("s") if label in ("errors", "warnings") else label
        counts[key] += int(raw_count)
    return counts


def _parse_node_ids(stdout: str) -> list[str]:
    node_ids: list[str] = []
    for raw in stdout.splitlines():
        line = raw.strip()
        if not line or "::" not in line:
            continue
        if line.startswith(("=", "-", "<")):
            continue
        node_ids.append(line)
    return node_ids


def _resolve_node_path(node_id: str, search_roots: list[Path]) -> str:
    file_part, rest = node_id.split("::", 1)
    for root in search_roots:
        resolved = root / file_part
        if resolved.exists():
            return f"{resolved}::{rest}"
    return node_id


def _split_round_robin(items: list[str], workers: int) -> list[list[str]]:
    buckets: list[list[str]] = [[] for _ in range(min(workers, len(items)))]
    for index, item in enumerate(items):
        buckets[index % len(buckets)].append(item)
    return [bucket for bucket in buckets if bucket]


def _split_by_file_weight(node_ids: list[str], workers: int) -> list[list[str]]:
    counts: dict[str, int] = defaultdict(int)
    for node_id in node_ids:
        counts[node_id.split("::", 1)[0]] += 1
    weighted_files = sorted(counts.items(), key=lambda pair: (-pair[1], pair[0]))
    bucket_count = min(workers, len(weighted_files))
    buckets: list[list[str]] = [[] for _ in range(bucket_count)]
    loads = [0] * bucket_count
    for file_path, weight in weighted_files:
        target = min(range(bucket_count), key=lambda idx: loads[idx])
        buckets[target].append(file_path)
        loads[target] += weight
    return [bucket for bucket in buckets if bucket]


def _run_shard(
    index: int,
    pytest_prefix: list[str],
    extra_args: list[str],
    targets: list[str],
    cache_root: Path,
) -> tuple[int, int, str, float]:
    shard_cache = cache_root / f"shard-{index}"
    started = time.monotonic()
    result = subprocess.run(
        [*pytest_prefix, "--color=no", "-o", f"cache_dir={shard_cache}", *extra_args, *targets],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    return index, result.returncode, result.stdout, time.monotonic() - started


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--workers",
        type=int,
        default=min(4, max(1, os.cpu_count() or 2)),
        help="Maximum number of parallel pytest workers (default: min(4, cpu_count)).",
    )
    parser.add_argument(
        "--pytest-cmd",
        action="append",
        default=None,
        help="Repeatable command tokens to invoke pytest (default: current python -m pytest).",
    )
    parser.add_argument("pytest_args", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)

    pytest_args = list(args.pytest_args)
    if pytest_args[:1] == ["--"]:
        pytest_args = pytest_args[1:]
    pytest_prefix = args.pytest_cmd if args.pytest_cmd else [sys.executable, "-m", "pytest"]
    workers = max(1, args.workers)

    cwd = Path.cwd().resolve()
    with tempfile.TemporaryDirectory(prefix="lp-pytest-parallel-") as tmp:
        cache_root = Path(tmp)
        if workers == 1:
            return subprocess.run(
                [*pytest_prefix, "-o", f"cache_dir={cache_root / 'single'}", *pytest_args],
                check=False,
            ).returncode

        collect = subprocess.run(
            [
                *pytest_prefix,
                "--collect-only",
                "-q",
                "--no-header",
                "--color=no",
                "-o",
                f"cache_dir={cache_root / 'collect'}",
                *pytest_args,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        if collect.returncode != 0:
            sys.stdout.write(collect.stdout)
            sys.stderr.write(collect.stderr)
            return collect.returncode

        flag_args: list[str] = []
        positional_roots: list[Path] = []
        skip_next = False
        for token in pytest_args:
            if skip_next:
                flag_args.append(token)
                skip_next = False
                continue
            if token in OPTIONS_WITH_VALUE:
                flag_args.append(token)
                skip_next = True
                continue
            if token.startswith("-"):
                flag_args.append(token)
            else:
                target_path = Path(token.split("::", 1)[0]).resolve()
                positional_roots.append(target_path if target_path.is_dir() else target_path.parent)

        search_roots = [cwd, *positional_roots, *cwd.parents]
        node_ids = [_resolve_node_path(nid, search_roots) for nid in _parse_node_ids(collect.stdout)]
        if len(node_ids) < 2:
            return subprocess.run(
                [*pytest_prefix, "-o", f"cache_dir={cache_root / 'single'}", *pytest_args],
                check=False,
            ).returncode

        if len(node_ids) <= 600:
            shards = _split_round_robin(node_ids, workers)
        else:
            shards = _split_by_file_weight(node_ids, workers)

        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=len(shards)) as pool:
            futures = [
                pool.submit(_run_shard, idx, pytest_prefix, flag_args, shard, cache_root)
                for idx, shard in enumerate(shards, start=1)
            ]
            results = [future.result() for future in futures]

        failed = [row for row in results if row[1] != 0]
        elapsed = time.monotonic() - started
        if failed:
            for idx, code, output, duration in failed:
                sys.stderr.write(f"\n--- pytest shard {idx} failed (exit {code}, {duration:.1f}s) ---\n")
                sys.stderr.write(output)
            return failed[0][1]

        summaries = []
        totals: dict[str, int] = defaultdict(int)
        for idx, _code, output, duration in results:
            last_line = next((line.strip() for line in reversed(output.splitlines()) if line.strip()), "ok")
            for key, count in _parse_summary_counts(last_line).items():
                totals[key] += count
            summaries.append(f"shard {idx} ({duration:.1f}s): {last_line}")

        executed = sum(totals[key] for key in _OUTCOME_KEYS)
        if executed != len(node_ids):
            sys.stderr.write(
                f"[pytest-parallel] count mismatch: executed {executed} outcomes vs "
                f"{len(node_ids)} collected tests\n"
            )
            for idx, _code, output, duration in results:
                sys.stderr.write(f"\n--- pytest shard {idx} output ({duration:.1f}s) ---\n")
                sys.stderr.write(output)
            return 1

        breakdown_parts = [f"{totals['passed']} passed"]
        for key, label in (
            ("skipped", "skipped"),
            ("xfailed", "xfailed"),
            ("xpassed", "xpassed"),
            ("warning", "warnings"),
        ):
            if totals[key]:
                noun = "warning" if key == "warning" and totals[key] == 1 else label
                breakdown_parts.append(f"{totals[key]} {noun}")
        breakdown = ", ".join(breakdown_parts)
        print(
            f"[pytest-parallel] {breakdown} ({len(node_ids)} collected) "
            f"across {len(shards)} workers in {elapsed:.2f}s"
        )
        for line in summaries:
            print(f"  {line}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
