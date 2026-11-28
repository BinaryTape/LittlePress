#!/usr/bin/env python3
"""Verify local Playground packages and the artifact-mode source checkout."""

from __future__ import annotations

import argparse
import base64
import hashlib
from pathlib import Path
import subprocess


SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]


def _lock_key_value(line: str) -> str | None:
    trimmed = line.strip()
    if not trimmed.endswith(":"):
        return None
    value = trimmed[:-1]
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        value = value[1:-1]
    return value


def _is_package_key(line: str) -> bool:
    return len(line) > 2 and line.startswith("  ") and not line[2].isspace()


def _locked_integrity(lock_text: str, package_name: str, archive_reference: str) -> str:
    wanted_key = f"{package_name}@file:{archive_reference}"
    lines = lock_text.splitlines()
    start = next(
        (
            index
            for index, line in enumerate(lines)
            if _is_package_key(line) and _lock_key_value(line) == wanted_key
        ),
        None,
    )
    if start is None:
        raise ValueError(f"the lock has no package entry for {wanted_key}")
    for line in lines[start + 1 :]:
        if _is_package_key(line):
            break
        marker = "integrity:"
        marker_index = line.find(marker)
        if marker_index < 0:
            continue
        remainder = line[marker_index + len(marker) :].lstrip()
        end = next(
            (index for index, character in enumerate(remainder) if character in ",} \t"),
            len(remainder),
        )
        if end:
            return remainder[:end]
    raise ValueError(f"the lock has no integrity for {wanted_key}")


def _sha512_integrity(archive_path: Path) -> str:
    digest = hashlib.sha512(archive_path.read_bytes()).digest()
    return "sha512-" + base64.b64encode(digest).decode("ascii")


def verify_package_lock(*, lock_path: Path, packages: list[tuple[str, Path]]) -> None:
    lock_path = lock_path.resolve()
    lock_text = lock_path.read_text(encoding="utf-8")
    failures: list[str] = []
    for package_name, archive_path in packages:
        archive_path = archive_path.resolve()
        archive_reference = archive_path.relative_to(lock_path.parent, walk_up=True).as_posix()
        actual = _sha512_integrity(archive_path)
        try:
            expected = _locked_integrity(lock_text, package_name, archive_reference)
        except ValueError as exc:
            failures.append(f"{package_name}: {exc}")
            continue
        if actual != expected:
            failures.append(f"{package_name}: lock has {expected}, archive has {actual}")
    if failures:
        detail = "\n".join(f"- {failure}" for failure in failures)
        raise ValueError(
            "Playground package lock does not match the current package bytes:\n"
            f"{detail}\n"
            "When a local package changes, pack and normalize the current source, then "
            "update the Playground lock intentionally:\n"
            '  tool_python="$(uv python find "$(cat .python-version)")"\n'
            '  "$tool_python" scripts/release/normalize-npm-archive.py '
            "build/packages/littlepress-renderer-web-1.0.0.tgz "
            "build/packages/littlepress-ui-foundation-contracts-1.0.0.tgz\n"
            "  ./scripts/release/pack-aegis-runtime.sh\n"
            "  CI=false corepack pnpm --dir playground/web install --lockfile-only --force\n"
            "Then commit playground/web/pnpm-lock.yaml with the source change and rerun the command."
        )


def _git(repo_path: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo_path), *arguments],
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or f"git {' '.join(arguments)} failed")
    return result.stdout.strip()


def verify_runtime_source(*, repo_path: Path, source_commit: str) -> None:
    runtime_head = _git(repo_path, "rev-parse", "HEAD")
    dirty = _git(repo_path, "status", "--porcelain", "--untracked-files=normal")
    if dirty:
        raise ValueError(
            "Artifact mode requires the actual Playground runtime checkout to be clean before "
            "packages are installed or services start."
        )
    if runtime_head != source_commit:
        raise ValueError(
            f"Artifact mode requires the runtime checkout HEAD {runtime_head} to equal the "
            f"manifest source commit {source_commit}."
        )


def verify_default_package_lock() -> None:
    verify_package_lock(
        lock_path=REPO_ROOT / "playground/web/pnpm-lock.yaml",
        packages=[
            (
                "@littlepress/renderer-web",
                REPO_ROOT / "build/packages/littlepress-renderer-web-1.0.0.tgz",
            ),
            (
                "@littlepress/ui-foundation-contracts",
                REPO_ROOT / "build/packages/littlepress-ui-foundation-contracts-1.0.0.tgz",
            ),
            (
                "@littlepress/ui-foundation-aegis",
                REPO_ROOT / "build/packages/littlepress-ui-foundation-aegis-1.0.0.tgz",
            ),
        ],
    )


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-repo", type=Path)
    parser.add_argument("--source-commit")
    args = parser.parse_args(arguments)
    if (args.runtime_repo is None) != (args.source_commit is None):
        parser.error("--runtime-repo and --source-commit must be supplied together")
    try:
        if args.runtime_repo is None:
            verify_default_package_lock()
        else:
            verify_runtime_source(
                repo_path=args.runtime_repo,
                source_commit=args.source_commit,
            )
    except (OSError, RuntimeError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
