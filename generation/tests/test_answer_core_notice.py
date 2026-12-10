"""The NOTICE files list every third-party Rust crate linked into the answer core's binaries."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from collections.abc import Mapping
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / "generation/answer-core"
# The Python extension is built for the Cloud API image (Linux) and for development on macOS; the
# WebAssembly module is used by generation/answer and ships in the DeepSeek Harness plugin.
PYTHON_TARGETS = (
    "x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu",
    "aarch64-apple-darwin", "x86_64-apple-darwin",
)
WASM_TARGET = "wasm32-unknown-unknown"
ROOT_HEADER = "  Third-party Rust crates linked into those binaries"
WHEEL_HEADER = "It statically links the following third-party Rust crates"
CRATE_LINE = re.compile(r"^ {2,4}(\S+) (\d\S*): (.+?)(?: \[(python|wasm) only\])?$")

pytestmark = pytest.mark.skipif(
    shutil.which("cargo") is None and os.environ.get("CI") != "true",
    reason="needs cargo (generation/scripts/check.sh puts the pinned toolchain on PATH)",
)


def _linked_crates(target: str, root: str) -> dict[tuple[str, str], str]:
    """Registry crates `root` links for `target`: normal dependencies, not through proc macros.

    Proc-macro crates (and what only they use) run at build time and are not in the binary.
    """
    meta = json.loads(subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", target],
        cwd=CORE, check=True, capture_output=True, text=True,
    ).stdout)
    packages = {package["id"]: package for package in meta["packages"]}
    nodes = {node["id"]: node for node in meta["resolve"]["nodes"]}
    start = next(package["id"] for package in meta["packages"] if package["name"] == root)
    seen: set[str] = set()
    stack = [start]
    while stack:
        package_id = stack.pop()
        kinds = {kind for target_ in packages[package_id]["targets"] for kind in target_["kind"]}
        if package_id in seen or "proc-macro" in kinds:
            continue
        seen.add(package_id)
        stack.extend(dep["pkg"] for dep in nodes[package_id]["deps"]
                     if any(kind["kind"] is None for kind in dep["dep_kinds"]))
    crates = {}
    for package_id in seen:
        package = packages[package_id]
        if package["source"] is not None:  # skip the workspace's own crates
            license_ = (package["license"] or "").replace("/", " OR ")
            assert license_, f"{package['name']} {package['version']} declares no licence"
            crates[(package["name"], package["version"])] = license_
    return crates


def _expected() -> dict[tuple[str, str], tuple[str, str | None]]:
    python: dict[tuple[str, str], str] = {}
    for target in PYTHON_TARGETS:
        python |= _linked_crates(target, "littlepress-answer-py")
    wasm = _linked_crates(WASM_TARGET, "littlepress-answer-wasm")
    return {
        key: ((python | wasm)[key],
              None if key in python and key in wasm else "python" if key in python else "wasm")
        for key in python.keys() | wasm.keys()
    }


def _listed(path: Path, header: str) -> dict[tuple[str, str], tuple[str, str | None]]:
    lines = path.read_text(encoding="utf-8").splitlines()
    start = next(index for index, line in enumerate(lines) if header in line)
    start = next(index for index in range(start, len(lines)) if CRATE_LINE.match(lines[index]))
    listed = {}
    for line in lines[start:]:
        match = CRATE_LINE.match(line)
        if match is None:
            break
        listed[(match[1], match[2])] = (match[3], match[4])
    return listed


def _block(crates: Mapping[tuple[str, str], tuple[str, str | None]], indent: str, tags: bool) -> str:
    return "\n".join(
        f"{indent}{name} {version}: {license_}" + (f" [{only} only]" if tags and only else "")
        for (name, version), (license_, only) in sorted(crates.items())
    )


def test_the_repository_notice_lists_every_linked_crate() -> None:
    expected = _expected()
    assert _listed(ROOT / "NOTICE", ROOT_HEADER) == expected, (
        "Update the crate list in NOTICE to:\n" + _block(expected, "    ", tags=True))


def test_the_wheel_notice_lists_every_crate_in_the_python_extension() -> None:
    expected = {key: (license_, None) for key, (license_, only) in _expected().items()
                if only != "wasm"}
    assert _listed(CORE / "NOTICE", WHEEL_HEADER) == expected, (
        "Update the crate list in generation/answer-core/NOTICE to:\n"
        + _block(expected, "  ", tags=False))
