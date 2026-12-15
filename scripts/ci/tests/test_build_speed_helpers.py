"""Regression tests for build freshness stamps, Android prebuilt reuse, and CI cache wiring."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys

import yaml  # type: ignore[import-untyped]

REPO_ROOT = Path(__file__).resolve().parents[3]
STAMP_TOOL = REPO_ROOT / "scripts/ci/check-build-stamp.py"
WORKFLOW_FILE = REPO_ROOT / ".github/workflows/checks.yml"
BUILD_ANDROID_SCRIPT = REPO_ROOT / "generation/answer-core/scripts/build-android.sh"


def _run_stamp(action: str, stamp: Path, inputs: list[Path], outputs: list[Path], extra_keys: list[str] | None = None) -> int:
    cmd = [sys.executable, str(STAMP_TOOL), action, "--stamp", str(stamp)]
    for path in inputs:
        cmd.extend(["--input", str(path)])
    for path in outputs:
        cmd.extend(["--output", str(path)])
    for key in extra_keys or []:
        cmd.extend(["--extra-key", key])
    return subprocess.run(cmd, capture_output=True, text=True, check=False).returncode


def test_build_stamp_detects_input_output_and_toolchain_changes(tmp_path: Path) -> None:
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.txt").write_text("v1\n", encoding="utf-8")
    (src / "node_modules").mkdir()
    (src / "node_modules" / "ignored.js").write_text("1", encoding="utf-8")
    out = tmp_path / "out.tgz"
    out.write_bytes(b"artifact-v1")
    stamp = tmp_path / "build.stamp"

    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]) == 0
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 0

    # Excluded directories do not invalidate the stamp.
    (src / "node_modules" / "ignored.js").write_text("2", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 0

    # Extra key (compiler/toolchain version) change invalidates the stamp.
    assert _run_stamp("check", stamp, [src], [out], ["tool-2"]) == 1

    # Editing an input file invalidates the stamp.
    (src / "a.txt").write_text("v2\n", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]) == 0
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 0

    # Adding a new input file invalidates the stamp.
    (src / "b.txt").write_text("new\n", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]) == 0

    # Corrupting or deleting an output file invalidates the stamp.
    out.write_bytes(b"tampered")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 1
    out.unlink()
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]) == 1


def test_build_android_reuses_prebuilt_jnilibs_only_when_complete(tmp_path: Path) -> None:
    core_root = tmp_path / "generation/answer-core"
    scripts_dir = core_root / "scripts"
    scripts_dir.mkdir(parents=True)
    script_copy = scripts_dir / "build-android.sh"
    shutil.copy2(BUILD_ANDROID_SCRIPT, script_copy)

    jni_dir = core_root / "android/local-answers/build/jniLibs"
    for abi in ("arm64-v8a", "x86_64"):
        abi_dir = jni_dir / abi
        abi_dir.mkdir(parents=True)
        (abi_dir / "liblittlepress_answer_android.so").write_bytes(b"ELF")

    env = {**os.environ, "ANSWER_ANDROID_PREBUILT": "true", "CARGO": "false"}
    result = subprocess.run(
        ["bash", str(script_copy), "--jni-only"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Reusing the prebuilt" in result.stdout

    # Removing one ABI forces a rebuild (which fails here because CARGO=false).
    (jni_dir / "x86_64/liblittlepress_answer_android.so").unlink()
    missing = subprocess.run(
        ["bash", str(script_copy), "--jni-only"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert missing.returncode != 0


def test_checks_workflow_configures_uv_mypy_pnpm_playwright_android_and_image_caches() -> None:
    workflow = yaml.safe_load(WORKFLOW_FILE.read_text(encoding="utf-8"))

    core_steps = workflow["jobs"]["core"]["steps"]
    core_uv = next(step for step in core_steps if step.get("name") == "Install uv")
    assert core_uv["with"]["cache-dependency-glob"] == "**/uv.lock"

    mypy_restore = next(step for step in core_steps if step.get("name") == "Restore mypy caches")
    assert "mypy-${{ runner.os }}-" in mypy_restore["with"]["restore-keys"]
    example_mypy_restore = next(
        step for step in core_steps if step.get("name") == "Restore example mypy cache"
    )
    assert "mypy-example-${{ runner.os }}-" in example_mypy_restore["with"]["restore-keys"]

    core_names = {step.get("name") for step in core_steps}
    assert "Restore pnpm store cache" in core_names
    assert "Restore Playwright browser cache" in core_names
    assert "Restore answer-core WASM package cache" in core_names

    android_steps = workflow["jobs"]["android"]["steps"]
    android_uv = next(step for step in android_steps if step.get("name") == "Install uv")
    assert android_uv["with"]["cache-dependency-glob"] == "**/uv.lock"
    android_names = {step.get("name") for step in android_steps}
    assert "Restore Android cargo-ndk tool cache" in android_names
    assert "Restore Android answer JNI cache" in android_names
    assert "Save Android answer JNI cache" in android_names

    image_steps = workflow["jobs"]["image"]["steps"]
    image_names = {step.get("name") for step in image_steps}
    assert "Restore Cloud API image Docker cache" in image_names
    assert "Save Cloud API image Docker cache (main only)" in image_names


def test_run_pytest_parallel_shards_and_propagates_failures(tmp_path: Path) -> None:
    runner = REPO_ROOT / "scripts/ci/run-pytest-parallel.py"
    suite = tmp_path / "suite"
    suite.mkdir()
    (suite / "test_sample.py").write_text(
        "import pytest\n"
        "@pytest.mark.parametrize('n', [1, 2, 3, 4])\n"
        "def test_ok(n):\n"
        "    assert n > 0\n",
        encoding="utf-8",
    )
    ok = subprocess.run(
        [sys.executable, str(runner), "--workers", "2", "--", str(suite)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert "4 tests passed across 2 workers" in ok.stdout

    (suite / "test_fail.py").write_text("def test_boom():\n    assert False\n", encoding="utf-8")
    bad = subprocess.run(
        [sys.executable, str(runner), "--workers", "2", "--", str(suite)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 1
    assert "test_boom" in bad.stderr

