"""Cloud's check runs every API step in order and stops at the first failure."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


SCRIPT = Path(__file__).resolve().parents[3] / "server/scripts/check.sh"
STEPS = [
    "sync --frozen",
    "run pytest",
    "run ruff check src tests",
    "run mypy src tests",
    "run python scripts/export_openapi.py --check",
]


def prepare(tmp_path: Path, failure: str = "") -> dict[str, str]:
    module = tmp_path / "server"
    (module / "scripts").mkdir(parents=True)
    (module / "api").mkdir()
    shutil.copy2(SCRIPT, module / "scripts/check.sh")
    binaries = tmp_path / "bin"
    binaries.mkdir()
    fake = (
        f"#!{sys.executable}\n"
        + """
import os
from pathlib import Path
import sys

command = " ".join(sys.argv[1:])
with (Path(os.environ["CHECK_STATE"]) / "api.commands").open("a") as output:
    output.write(command + "\\n")
if command == os.environ["CHECK_FAILURE"]:
    sys.exit(23)
"""
    )
    executable = binaries / "uv"
    executable.write_text(fake, encoding="utf-8")
    executable.chmod(0o755)
    return {
        **os.environ,
        "PATH": f"{binaries}{os.pathsep}{os.environ['PATH']}",
        "CHECK_STATE": str(tmp_path),
        "CHECK_FAILURE": failure,
    }


@pytest.mark.parametrize("failure", ["", *STEPS])
def test_every_step_runs_in_order_and_a_failure_fails_the_check(tmp_path: Path, failure: str) -> None:
    result = subprocess.run(
        ["bash", str(tmp_path / "server/scripts/check.sh")],
        env=prepare(tmp_path, failure),
        capture_output=True,
        text=True,
        timeout=15,
    )
    ran = (tmp_path / "api.commands").read_text().splitlines()
    if failure:
        assert result.returncode == 23, result.stdout + result.stderr
        assert ran == STEPS[: STEPS.index(failure) + 1]
    else:
        assert result.returncode == 0, result.stdout + result.stderr
        assert ran == STEPS
