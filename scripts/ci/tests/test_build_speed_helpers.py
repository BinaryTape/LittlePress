"""Regression tests for build freshness stamps, Android prebuilt reuse, and CI cache wiring."""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import yaml  # type: ignore[import-untyped]

REPO_ROOT = Path(__file__).resolve().parents[3]
STAMP_TOOL = REPO_ROOT / "scripts/ci/check-build-stamp.py"
WORKFLOW_FILE = REPO_ROOT / ".github/workflows/checks.yml"
BUILD_ANDROID_SCRIPT = REPO_ROOT / "generation/answer-core/scripts/build-android.sh"


def _run_stamp(
    action: str,
    stamp: Path | None,
    inputs: list[Path],
    outputs: list[Path],
    extra_keys: list[str] | None = None,
    extra_args: list[str] | None = None,
) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, str(STAMP_TOOL), action]
    if stamp is not None:
        cmd.extend(["--stamp", str(stamp)])
    for path in inputs:
        cmd.extend(["--input", str(path)])
    for path in outputs:
        cmd.extend(["--output", str(path)])
    for key in extra_keys or []:
        cmd.extend(["--extra-key", key])
    for arg in extra_args or []:
        cmd.append(arg)
    return subprocess.run(cmd, capture_output=True, text=True, check=False)


def test_build_stamp_detects_input_output_and_toolchain_changes(tmp_path: Path) -> None:
    src = tmp_path / "src"
    src.mkdir()
    (src / "a.txt").write_text("v1\n", encoding="utf-8")
    (src / "node_modules").mkdir()
    (src / "node_modules" / "ignored.js").write_text("1", encoding="utf-8")
    out = tmp_path / "out.tgz"
    out.write_bytes(b"artifact-v1")
    stamp = tmp_path / "build.stamp"

    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]).returncode == 0
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 0

    # Excluded directories do not invalidate the stamp.
    (src / "node_modules" / "ignored.js").write_text("2", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 0

    # Extra key (compiler/toolchain version) change invalidates the stamp.
    assert _run_stamp("check", stamp, [src], [out], ["tool-2"]).returncode == 1

    # Editing an input file invalidates the stamp.
    (src / "a.txt").write_text("v2\n", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]).returncode == 0
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 0

    # Adding and deleting an input file both invalidate the stamp.
    extra_input = src / "b.txt"
    extra_input.write_text("new\n", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]).returncode == 0
    extra_input.unlink()
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]).returncode == 0

    # Corrupting the stamp file invalidates check cleanly.
    stamp.write_text("{not-json", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    stamp.write_text("[]\n", encoding="utf-8")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    assert _run_stamp("write", stamp, [src], [out], ["tool-1"]).returncode == 0

    # Corrupting or deleting an output file invalidates the stamp.
    out.write_bytes(b"tampered")
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1
    out.unlink()
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1


def test_build_stamp_missing_input_and_prebuild_digest_prevent_stale_reuse(tmp_path: Path) -> None:
    src = tmp_path / "src"
    src.mkdir()
    input_file = src / "a.txt"
    input_file.write_text("v1\n", encoding="utf-8")
    missing = tmp_path / "does-not-exist.txt"
    out = tmp_path / "out.tgz"
    out.write_bytes(b"artifact-v1")
    stamp = tmp_path / "build.stamp"

    # Missing explicit inputs fail loudly unless --allow-missing-input is opted into.
    assert _run_stamp("hash-inputs", None, [input_file, missing], []).returncode == 1
    assert _run_stamp("write", stamp, [input_file, missing], [out]).returncode == 1
    assert _run_stamp("check", stamp, [input_file, missing], [out]).returncode == 1
    assert _run_stamp(
        "write", stamp, [input_file, missing], [out], extra_args=["--allow-missing-input"]
    ).returncode == 0
    assert _run_stamp(
        "check", stamp, [input_file, missing], [out], extra_args=["--allow-missing-input"]
    ).returncode == 0

    # Pre-build hash-inputs + --input-digest prevents a mid-build edit from being stamped fresh.
    pre_hash = _run_stamp("hash-inputs", None, [src], [out], ["tool-1"])
    assert pre_hash.returncode == 0, pre_hash.stderr
    digest = pre_hash.stdout.strip()
    assert len(digest) == 64

    # Simulate editing source while the build runs; write records the pre-build digest.
    input_file.write_text("edited-mid-build\n", encoding="utf-8")
    write_res = _run_stamp(
        "write", stamp, [src], [out], ["tool-1"], extra_args=["--input-digest", digest]
    )
    assert write_res.returncode == 0, write_res.stderr
    # Next check sees the edited file != pre-build digest and forces a rebuild.
    assert _run_stamp("check", stamp, [src], [out], ["tool-1"]).returncode == 1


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


def test_checks_workflow_configures_high_value_caches_without_quota_bloat() -> None:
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
    assert "Restore answer-core WASM package cache" in core_names
    assert "Restore pnpm store cache" not in core_names
    assert "Restore Playwright browser cache" not in core_names

    android_steps = workflow["jobs"]["android"]["steps"]
    android_uv = next(step for step in android_steps if step.get("name") == "Install uv")
    assert android_uv["with"]["cache-dependency-glob"] == "**/uv.lock"
    cargo_ndk_cache = next(
        step for step in android_steps if step.get("name") == "Restore Android cargo-ndk tool cache"
    )
    assert "scripts/ci/setup-native-answer-tools.sh" in cargo_ndk_cache["with"]["key"]
    jni_restore = next(
        step for step in android_steps if step.get("name") == "Restore Android answer JNI cache"
    )
    jni_save = next(
        step for step in android_steps if step.get("name") == "Save Android answer JNI cache"
    )
    assert jni_restore["with"]["key"] == jni_save["with"]["key"]
    assert "scripts/ci/setup-native-answer-tools.sh" in jni_restore["with"]["key"]

    image_steps = workflow["jobs"]["image"]["steps"]
    image_names = {step.get("name") for step in image_steps}
    assert "Restore Cloud API image Docker cache" not in image_names
    assert "Save Cloud API image Docker cache (main only)" not in image_names


def test_core_wave_phase_fails_when_mid_phase_command_fails(tmp_path: Path) -> None:
    core_script = (REPO_ROOT / "scripts/ci/core.sh").read_text(encoding="utf-8")
    # Extract the wave runner functions verbatim so the test exercises the real implementation.
    start = core_script.index("WAVE_PIDS=()")
    end = core_script.index("print_phase_summary()")
    wave_functions = core_script[start:end]

    marker = tmp_path / "should-not-exist"
    harness = tmp_path / "run_wave.sh"
    harness.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        f'WAVE_DIR="{tmp_path / "wave"}"\n'
        'mkdir -p "$WAVE_DIR"\n'
        "PHASE_NAMES=()\n"
        "PHASE_SECONDS=()\n"
        f"{wave_functions}\n"
        "phase_mid_fail() {\n"
        "  echo before-failure\n"
        "  false\n"
        f'  touch "{marker}"\n'
        "  if false; then :; fi\n"
        "}\n"
        "phase_ok() {\n"
        "  echo sibling-ok\n"
        "}\n"
        "reset_wave\n"
        'launch_wave_phase "mid fail" phase_mid_fail\n'
        'launch_wave_phase "sibling ok" phase_ok\n'
        "finish_wave\n",
        encoding="utf-8",
    )
    bash_bin = "/bin/bash" if sys.platform == "darwin" and Path("/bin/bash").exists() else "bash"
    result = subprocess.run(
        [bash_bin, str(harness)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0, result.stdout + result.stderr
    assert not marker.exists(), "command after a failing mid-phase command must not execute"
    assert "before-failure" in result.stdout
    assert "sibling-ok" in result.stdout


def test_empty_wave_and_gradle_daemon_arrays_work_under_bash_nounset(tmp_path: Path) -> None:
    core_script = (REPO_ROOT / "scripts/ci/core.sh").read_text(encoding="utf-8")
    start = core_script.index("WAVE_PIDS=()")
    end = core_script.index("print_phase_summary()")
    wave_functions = core_script[start:end]

    harness = tmp_path / "nounset_check.sh"
    harness.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        f'WAVE_DIR="{tmp_path / "wave"}"\n'
        'mkdir -p "$WAVE_DIR"\n'
        "PHASE_NAMES=()\n"
        "PHASE_SECONDS=()\n"
        f"{wave_functions}\n"
        "reset_wave\n"
        "finish_wave\n"
        "daemon_args=()\n"
        'printf "%s\\n" ok ${daemon_args[@]+"${daemon_args[@]}"}\n',
        encoding="utf-8",
    )
    bash_bin = "/bin/bash" if sys.platform == "darwin" and Path("/bin/bash").exists() else "bash"
    result = subprocess.run(
        [bash_bin, str(harness)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr

    for rel_path in (
        "ui-foundation/android/scripts/build-widget-sample.sh",
        "playground/compose-preview/scripts/check-compose-preview.sh",
        "playground/compose-preview/scripts/build-compose-preview.sh",
    ):
        text = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
        assert re.search(r'(?<!\+)"\$\{daemon_args\[@\]\}"', text) is None, rel_path
        assert re.search(r'(?<!\+)"\$\{GRADLE_DAEMON_FLAG\[@\]\}"', text) is None, rel_path


def test_answer_core_stamp_matches_installed_extension_name() -> None:
    pyproject = (REPO_ROOT / "generation/answer-core/pyproject.toml").read_text(encoding="utf-8")
    assert 'module-name = "_littlepress_answer_core"' in pyproject
    for rel_path in ("scripts/ci/core.sh", "generation/scripts/check.sh"):
        text = (REPO_ROOT / rel_path).read_text(encoding="utf-8")
        assert "site-packages/_littlepress_answer_core*" in text, rel_path
        assert "site-packages/littlepress_answer_core*" not in text, rel_path


def test_pack_aegis_runtime_keeps_reproducibility_check_on_rebuild() -> None:
    text = (REPO_ROOT / "scripts/release/pack-aegis-runtime.sh").read_text(encoding="utf-8")
    assert 'pack --pack-destination "$PACK_WORK/second"' in text
    assert 'cmp "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"' in text
    assert 'if [ "$IF_STALE" = 1 ]; then\n  "$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py"' not in text


def test_dockerfile_prod_reinstall_prefers_offline_without_requiring_cache_mount() -> None:
    dockerfile = (REPO_ROOT / "server/api/Dockerfile").read_text(encoding="utf-8")
    assert "--prod --offline" not in dockerfile
    assert dockerfile.count("--prod --prefer-offline") == 2


def test_pack_renderer_web_gates_install_skip_on_if_stale_and_tracks_workspace_members() -> None:
    text = (REPO_ROOT / "scripts/release/pack-renderer-web.sh").read_text(encoding="utf-8")
    assert '[ "$IF_STALE" != 1 ] || [ ! -f "$STAMP_TOOL" ]' in text
    assert 'packages/contracts/package.json' in text
    assert 'packages/renderer-web/package.json' in text
    assert 'ui-foundation/aegis/runtime/package.json' in text
    assert 'NODE_KEY="node=$(node -v)"' in text


def test_run_pytest_parallel_shards_aggregates_counts_and_propagates_failures(tmp_path: Path) -> None:
    runner = REPO_ROOT / "scripts/ci/run-pytest-parallel.py"
    suite = tmp_path / "suite"
    suite.mkdir()
    (suite / "test_sample.py").write_text(
        "import warnings\n"
        "import pytest\n"
        "@pytest.mark.parametrize('n', [1, 2, 3, 4])\n"
        "def test_ok(n):\n"
        "    assert n > 0\n"
        "def test_skip_me():\n"
        "    pytest.skip('expected skip')\n"
        "def test_warn_me():\n"
        "    warnings.warn('sample warning', UserWarning)\n",
        encoding="utf-8",
    )
    basetemp = tmp_path / "pytest-basetemp"
    ok = subprocess.run(
        [
            sys.executable,
            str(runner),
            "--workers",
            "2",
            "--",
            "-p",
            "no:cacheprovider",
            "--basetemp",
            str(basetemp),
            str(suite),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert "5 passed, 1 skipped, 1 warning (6 collected) across 2 workers" in ok.stdout

    single = subprocess.run(
        [sys.executable, str(runner), "--workers", "1", "--", str(suite)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert single.returncode == 0, single.stdout + single.stderr

    (suite / "test_fail.py").write_text("def test_boom():\n    assert False\n", encoding="utf-8")
    bad = subprocess.run(
        [sys.executable, str(runner), "--workers", "2", "--", str(suite)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode == 1
    assert "test_boom" in bad.stderr


def test_run_pytest_parallel_handles_force_color_env(tmp_path: Path) -> None:
    runner = REPO_ROOT / "scripts/ci/run-pytest-parallel.py"
    suite = tmp_path / "suite"
    suite.mkdir()
    (suite / "test_color.py").write_text(
        "import pytest\n"
        "@pytest.mark.parametrize('n', [1, 2, 3])\n"
        "def test_ok(n):\n"
        "    assert n > 0\n",
        encoding="utf-8",
    )
    for force_color in ("1", "0"):
        res = subprocess.run(
            [sys.executable, str(runner), "--workers", "2", "--", str(suite)],
            env={**os.environ, "FORCE_COLOR": force_color},
            capture_output=True,
            text=True,
            check=False,
        )
        assert res.returncode == 0, res.stdout + res.stderr
        assert "3 passed (3 collected) across 2 workers" in res.stdout


def test_dev_and_build_stamps_cover_lockfiles_and_per_artifact_reuse_vars() -> None:
    dev_sh = (REPO_ROOT / "scripts/dev.sh").read_text(encoding="utf-8")
    assert 'playground/web/node_modules/.pnpm/lock.yaml' in dev_sh
    assert 'website/node_modules/.pnpm/lock.yaml' in dev_sh
    assert 'playground/web/packages/playground-contracts/package.json' in dev_sh
    assert 'website/pnpm-workspace.yaml' in dev_sh

    core_sh = (REPO_ROOT / "scripts/ci/core.sh").read_text(encoding="utf-8")
    integrations_sh = (REPO_ROOT / "integrations/scripts/check.sh").read_text(encoding="utf-8")
    isolation_sh = (REPO_ROOT / "scripts/ci/check-package-isolation.sh").read_text(encoding="utf-8")
    for text in (core_sh, integrations_sh, isolation_sh):
        assert "LITTLEPRESS_REUSE_BUILT" not in text
    assert "LITTLEPRESS_REUSE_FOUNDATION_TS=1" in core_sh
    assert "LITTLEPRESS_REUSE_GENERATION_ANSWER=1" in core_sh
    assert "LITTLEPRESS_REUSE_INTEGRATIONS_TS=1" in core_sh
    assert "LITTLEPRESS_ANSWER_CORE_REBUILT=1" in core_sh

    gen_sh = (REPO_ROOT / "generation/scripts/check.sh").read_text(encoding="utf-8")
    assert "LITTLEPRESS_ANSWER_CORE_SYNCED" not in gen_sh
    assert 'elif [ -z "$EXT_PATH" ] && [ "${LITTLEPRESS_ANSWER_CORE_REBUILT:-0}" = "1" ]; then' in gen_sh

    compose_sh = (REPO_ROOT / "playground/compose-preview/scripts/build-compose-preview.sh").read_text(
        encoding="utf-8"
    )
    assert "sdk-renderer-compose/NOTICE" in compose_sh
    assert "sdk-renderer-compose/LUCIDE-LICENSE.txt" in compose_sh

    wasm_sh = (REPO_ROOT / "generation/answer-core/scripts/build-wasm.sh").read_text(encoding="utf-8")
    assert 'littlepress_answer_wasm.d.ts' in wasm_sh
    assert 'littlepress_answer_wasm_bg.wasm.d.ts' in wasm_sh

    pack_web_sh = (REPO_ROOT / "scripts/release/pack-renderer-web.sh").read_text(encoding="utf-8")
    assert 'packages/renderer-web/licenses"' in pack_web_sh
    assert 'packages/renderer-web/licenses/LUCIDE-LICENSE.txt' not in pack_web_sh

