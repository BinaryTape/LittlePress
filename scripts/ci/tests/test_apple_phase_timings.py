"""The Apple job's phase table shows every phase that started, including one that failed or was cut off."""

from __future__ import annotations

import contextlib
import os
from pathlib import Path
import shutil
import signal
import subprocess
import time

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "scripts/ci/apple.sh"
PHASES = [
    "SwiftUI preview check",
    "swift test (macOS)",
    "Pick iOS simulator",
    "Boot iOS simulator",
    "LittlePress-Package build-for-testing (simulator)",
    "LittlePress-Package tests (simulator)",
    "Prepare iOS demo (answer checker & project)",
    "swift test (answer-core)",
    "Demo build-for-testing (simulator)",
    "Demo tests (simulator)",
]
# Stands in for xcrun, swift and xcodebuild: fails or hangs when its command line contains
# $FAKE_FAIL or $FAKE_HANG.
FAKE_TOOL = """#!/usr/bin/env bash
if [ "$(basename "$0")" = xcrun ] && [ "$1 $2" = "simctl list" ]; then
  echo '{"devices": {"com.apple.CoreSimulator.SimRuntime.iOS-26-0": [{"udid": "SIM", "name": "iPhone 17"}]}}'
  exit 0
fi
if [ -n "${FAKE_FAIL:-}" ] && [[ "$*" == *"$FAKE_FAIL"* ]]; then exit 3; fi
if [ -n "${FAKE_HANG:-}" ] && [[ "$*" == *"$FAKE_HANG"* ]]; then
  touch "$FAKE_STATE/hanging"
  sleep 60
fi
"""


def prepare(tmp_path: Path, **fake: str) -> tuple[list[str], dict[str, str]]:
    root = tmp_path / "repo"
    (root / "scripts/ci").mkdir(parents=True)
    shutil.copy2(SCRIPT, root / "scripts/ci/apple.sh")
    (root / "ui-foundation/ios/LittlePressSDK").mkdir(parents=True)
    for script in (
        "playground/swiftui-preview/scripts/check-swiftui-preview.sh",
        "ui-foundation/ios/scripts/verify-ios-demo.sh",
    ):
        path = root / script
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/usr/bin/env bash\n", encoding="utf-8")
        path.chmod(0o755)
    binaries = tmp_path / "bin"
    binaries.mkdir()
    for tool in ("xcrun", "swift", "xcodebuild"):
        (binaries / tool).write_text(FAKE_TOOL, encoding="utf-8")
        (binaries / tool).chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{binaries}{os.pathsep}{os.environ['PATH']}",
        "CI_FULL": "false",
        "CI_KN_IOS": "false",
        "CI_APPLE": "true",
        "GITHUB_STEP_SUMMARY": str(tmp_path / "summary.md"),
        "FAKE_STATE": str(tmp_path),
        **fake,
    }
    return ["bash", str(root / "scripts/ci/apple.sh")], env


def table(output: str) -> list[str]:
    return [line.split(" | ")[0].removeprefix("| ") for line in output.splitlines() if line.startswith("| ")][2:]


def assert_groups_closed(output: str) -> None:
    lines = output.splitlines()
    assert sum(line.startswith("::group::") for line in lines) == lines.count("::endgroup::")


def test_a_passing_run_lists_every_phase(tmp_path: Path) -> None:
    command, env = prepare(tmp_path)
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=60, check=False)

    assert result.returncode == 0, result.stderr
    assert table(result.stdout) == [*PHASES, "Total"]
    assert_groups_closed(result.stdout)


def test_a_failed_phase_is_listed_as_unfinished(tmp_path: Path) -> None:
    command, env = prepare(tmp_path, FAKE_FAIL="test-without-building -scheme LittlePress-Package")
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=60, check=False)

    assert result.returncode == 3
    failed = PHASES.index("LittlePress-Package tests (simulator)")
    assert table(result.stdout) == [*PHASES[:failed], f"{PHASES[failed]} (unfinished)", "Total"]
    assert f"| {PHASES[failed]} (unfinished) |" in (tmp_path / "summary.md").read_text(encoding="utf-8")
    assert_groups_closed(result.stdout)


# On a cancellation the GitHub runner sends SIGINT, then SIGTERM 7.5 s later, then kills the tree.
@pytest.mark.parametrize("signals", [[signal.SIGTERM], [signal.SIGINT, signal.SIGTERM]])
def test_a_phase_cut_off_by_a_cancellation_is_listed_as_unfinished(
    tmp_path: Path, signals: list[signal.Signals]
) -> None:
    command, env = prepare(tmp_path, FAKE_HANG="answer-core/swift")
    process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, text=True, start_new_session=True)
    try:
        deadline = time.monotonic() + 30
        while not (tmp_path / "hanging").exists():
            assert time.monotonic() < deadline, "the answer-core phase never started"
            time.sleep(0.05)
        for sent in signals:
            process.send_signal(sent)
            time.sleep(0.5)
        process.wait(timeout=30)
    finally:
        # The hanging fake tool outlives the script and holds its output open.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
    assert process.stdout is not None
    output = process.stdout.read()

    cancelled = PHASES.index("swift test (answer-core)")
    assert table(output) == [*PHASES[:cancelled], f"{PHASES[cancelled]} (unfinished)", "Total"]
    assert_groups_closed(output)
