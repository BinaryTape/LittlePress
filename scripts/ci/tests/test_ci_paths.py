"""Regression checks for CI job gating and the light Cloud cascade."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess

import pytest
import yaml  # type: ignore[import-untyped]

REPO_ROOT = Path(__file__).resolve().parents[3]
CI_PATHS_FILE = REPO_ROOT / ".github/ci-paths.yml"
WORKFLOW_FILE = REPO_ROOT / ".github/workflows/checks.yml"
CORE_SCRIPT = REPO_ROOT / "scripts/ci/core.sh"
CLOUD_SCRIPT = REPO_ROOT / "scripts/ci/cloud.sh"
ANDROID_SCRIPT = REPO_ROOT / "scripts/ci/android.sh"


def test_android_job_and_ci_scripts_gate_compose_preview_image_and_deps() -> None:
    paths = yaml.safe_load(CI_PATHS_FILE.read_text(encoding="utf-8"))
    workflow = yaml.safe_load(WORKFLOW_FILE.read_text(encoding="utf-8"))

    changes_outputs = workflow["jobs"]["changes"]["outputs"]
    android_job = workflow["jobs"]["android"]
    android_if = android_job["if"]
    android_env = android_job["env"]

    assert "compose_preview_image" in changes_outputs
    assert "scripts" in changes_outputs
    assert "needs.changes.outputs.compose_preview_image == 'true'" in android_if
    assert "&&" not in android_if
    assert "CI_ANDROID" in android_env
    assert "CI_COMPOSE_PREVIEW_IMAGE" in android_env

    compose_rules = set(paths["compose_preview_image"])
    assert {
        "playground/service/Dockerfile",
        "playground/service/Dockerfile.dockerignore",
        "playground/scripts/fetch-preview-fonts.sh",
        "ui-foundation/android/sdk-export/**/!(*.md|*.mdx)",
        "ui-foundation/android/sdk-runtime/**/!(*.md|*.mdx)",
        "ui-foundation/android/sdk-renderer-compose/**/!(*.md|*.mdx)",
    } <= compose_rules

    assert 'if wants "$RUN_CLOUD" || wants "$RUN_DEPS"; then' in CORE_SCRIPT.read_text(encoding="utf-8")
    assert 'if [ "${CI_FULL:-true}" = "true" ] || [ "${CI_ANDROID:-true}" = "true" ]; then' in ANDROID_SCRIPT.read_text(
        encoding="utf-8"
    )


def test_native_checks_run_for_shared_answer_compiler_and_checker_changes() -> None:
    paths = yaml.safe_load(CI_PATHS_FILE.read_text(encoding="utf-8"))

    for platform in ("apple", "android"):
        assert {
            "generation/answer-core/**/!(*.md|*.mdx)",
            "generation/aegis-check/**/!(*.md|*.mdx)",
            "generation/aegis-check/src/aegis-ui/{authoring-guide,live-program-rules,live-scene-rule}.md",
            "ui-foundation/aegis/runtime/**/!(*.md|*.mdx)",
        } <= set(paths[platform])


def test_integration_branch_pull_requests_run_checks() -> None:
    workflow = yaml.safe_load(WORKFLOW_FILE.read_text(encoding="utf-8"))
    triggers = workflow.get("on") or workflow.get(True)
    assert triggers["pull_request"]["branches"] == ["main", "integration/**"]


def test_cloud_light_branch_executes_module_check_script_without_docker(tmp_path: Path) -> None:
    (tmp_path / "scripts/ci").mkdir(parents=True)
    (tmp_path / "server/scripts").mkdir(parents=True)
    cloud_copy = tmp_path / "scripts/ci/cloud.sh"
    shutil.copy2(CLOUD_SCRIPT, cloud_copy)
    marker = tmp_path / "called.txt"
    fake_check = tmp_path / "server/scripts/check.sh"
    fake_check.write_text(f"#!/usr/bin/env bash\necho ok > {marker}\n", encoding="utf-8")
    fake_check.chmod(0o755)

    result = subprocess.run(
        ["bash", str(cloud_copy)],
        env={**os.environ, "CI_CLOUD_FULL": "false"},
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert marker.read_text(encoding="utf-8").strip() == "ok"


def test_demo_sample_check_runs_when_any_of_its_sources_change() -> None:
    """The recorded answers come from the answer compiler and the SDK's AnswerStream, so a PR
    that changes only one of those must still check the demo apps' packaged files."""
    core = CORE_SCRIPT.read_text(encoding="utf-8")
    step = core.index("playground/scripts/export-demo-samples.py --check")
    start = core.rindex("\nif ", 0, step)
    condition = core[start : core.index("; then", start)]
    paths = yaml.safe_load(CI_PATHS_FILE.read_text(encoding="utf-8"))
    sources = {
        "RUN_FOUNDATION": "foundation",
        "RUN_ATLAS": "atlas",
        "RUN_GENERATION": "generation",
        "RUN_HARNESS": "harness",
        "RUN_PLAYGROUND": "playground",
        "RUN_ANDROID": "android",
        "RUN_APPLE": "apple",
    }
    for flag, path_filter in sources.items():
        assert f'wants "${flag}"' in condition, flag
        assert path_filter in paths, path_filter


def _ci_ok_step() -> dict:
    jobs = yaml.safe_load(WORKFLOW_FILE.read_text(encoding="utf-8"))["jobs"]
    (step,) = jobs["ci-ok"]["steps"]
    return step


def test_ci_ok_knows_when_each_job_is_needed() -> None:
    jobs = yaml.safe_load(WORKFLOW_FILE.read_text(encoding="utf-8"))["jobs"]
    step = _ci_ok_step()
    assert set(jobs["ci-ok"]["needs"]) == set(jobs) - {"ci-ok"}
    for job in jobs["ci-ok"]["needs"]:
        name = job.upper().replace("-", "_")
        needed = step["env"][f"NEED_{name}"].removeprefix("${{").removesuffix("}}")
        assert needed.split() == jobs[job]["if"].split(), f"ci-ok and {job} disagree on when {job} runs"
        assert step["env"][f"RESULT_{name}"] == f"${{{{ needs.{job}.result }}}}"
        assert name in step["run"].split("; do")[0].split(), job


@pytest.mark.parametrize(
    ("needed", "result", "passes"),
    [
        ("true", "success", True),
        ("false", "skipped", True),
        # No runner was ever assigned: whatever GitHub reports, it is not a success.
        ("true", "skipped", False),
        ("true", "", False),
        ("true", "cancelled", False),
        ("true", "failure", False),
        ("false", "failure", False),
        ("false", "cancelled", False),
    ],
)
def test_ci_ok_passes_only_when_needed_jobs_succeeded(needed: str, result: str, passes: bool) -> None:
    step = _ci_ok_step()
    env = {key: "true" if key.startswith("NEED_") else "success" for key in step["env"]}
    env |= {"NEED_APPLE": needed, "RESULT_APPLE": result}
    completed = subprocess.run(
        ["bash", "-e", "-c", step["run"]], env={**os.environ, **env}, capture_output=True, text=True, timeout=10
    )
    assert (completed.returncode == 0) is passes, completed.stdout + completed.stderr
