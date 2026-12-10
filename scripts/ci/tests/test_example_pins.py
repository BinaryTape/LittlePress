from __future__ import annotations

import json
from pathlib import Path
import re
import tomllib


EXAMPLE = Path(__file__).resolve().parents[3] / "integrations/examples/web-python-service"


def test_example_pins_one_published_littlepress_release() -> None:
    frontend = EXAMPLE / "frontend"
    package = json.loads((frontend / "package.json").read_text(encoding="utf-8"))
    workspace = (frontend / "pnpm-workspace.yaml").read_text(encoding="utf-8")
    pnpm_lock = (frontend / "pnpm-lock.yaml").read_text(encoding="utf-8")
    pyproject = tomllib.loads((EXAMPLE / "pyproject.toml").read_text(encoding="utf-8"))
    uv_lock = tomllib.loads((EXAMPLE / "uv.lock").read_text(encoding="utf-8"))
    readme = (EXAMPLE / "README.md").read_text(encoding="utf-8")
    python_age_exceptions = tomllib.loads(
        (EXAMPLE.parents[2] / "scripts/ci/python-package-age-exceptions.toml").read_text(
            encoding="utf-8"
        )
    )

    python_pins = [
        requirement.split("==", 1)[1]
        for requirement in pyproject["project"]["dependencies"]
        if requirement.startswith("littlepress-integrations==")
    ]
    pins = {
        "frontend/package.json": [package["dependencies"]["@littlepress/web"]],
        "frontend/pnpm-workspace.yaml release-age exemption": re.findall(
            r'^  - "@littlepress/web@([^"]+)"$', workspace, flags=re.MULTILINE
        ),
        "frontend/pnpm-lock.yaml": re.findall(
            r"^      '@littlepress/web':\n        specifier: (\S+)$", pnpm_lock, flags=re.MULTILINE
        ),
        "pyproject.toml": python_pins,
        "uv.lock": [
            item["version"]
            for item in uv_lock["package"]
            if item["name"] in {"littlepress-integrations", "littlepress-contracts"}
        ],
        "scripts/ci/python-package-age-exceptions.toml": [
            entry.split("==", 1)[1]
            for group in python_age_exceptions.get("exceptions", [])
            for entry in group["packages"]
            if entry.startswith("littlepress-integrations==")
        ],
        "README.md": re.findall(r"littlepress-integrations\[langchain\]==([\w.]+)", readme),
    }

    # Release-age exemptions are removed once the release is old enough; while present they must
    # name the pinned release.
    optional = {
        "frontend/pnpm-workspace.yaml release-age exemption",
        "scripts/ci/python-package-age-exceptions.toml",
    }
    assert all(found for source, found in pins.items() if source not in optional), pins
    assert {version for found in pins.values() for version in found} == {python_pins[0]}, pins
