from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
import sys

import pytest


SCRIPT = Path(__file__).resolve().parents[2] / "release/set-version.py"
SPEC = importlib.util.spec_from_file_location("littlepress_set_version", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
tool = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tool)


def test_synchronize_updates_release_and_own_dependency_versions() -> None:
    source = """{
  "name": "littlepress-example",
  "version": "1.0.0",
  "dependencies": {
    "@littlepress/web": "workspace:1.0.0",
    "react": "18.3.1"
  }
}
"""
    package = tool.ROOT / "package.json"
    result = json.loads(tool.synchronize(package, source, "1.0.1"))

    assert result["version"] == "1.0.1"
    assert result["dependencies"] == {
        "@littlepress/web": "workspace:1.0.1",
        "react": "18.3.1",
    }


def test_example_keeps_published_littlepress_pins() -> None:
    package = tool.EXAMPLE / "frontend/package.json"
    before = json.loads(package.read_text(encoding="utf-8"))
    after = json.loads(tool.synchronize(package, json.dumps(before, indent=2), "9.9.9"))
    assert after["version"] == "9.9.9"
    assert after["dependencies"] == before["dependencies"]

    project = tool.EXAMPLE / "pyproject.toml"
    source = project.read_text(encoding="utf-8")
    pin = re.compile(r'"littlepress-[\w-]+==[^"]+"')
    assert pin.findall(source), "the example should pin a published LittlePress Python package"
    assert pin.findall(tool.synchronize(project, source, "9.9.9")) == pin.findall(source)


def test_synchronize_updates_public_npm_and_python_archive_versions() -> None:
    source = "\n".join([
        "littlepress-contracts-1.0.0.tgz",
        "littlepress-aegis-1.0.0.tgz",
        "littlepress-web-1.0.0.tgz",
        "littlepress-integrations-1.0.0.tgz",
        "littlepress_contracts-1.0.0-py3-none-any.whl",
        "littlepress_integrations-1.0.0-py3-none-any.whl",
        "littlepress_contracts-1.0.0.tar.gz",
    ])
    readme = tool.ROOT / "README.md"

    result = tool.synchronize(readme, source, "1.0.1")

    assert "1.0.0" not in result
    assert result.splitlines() == [
        "littlepress-contracts-1.0.1.tgz",
        "littlepress-aegis-1.0.1.tgz",
        "littlepress-web-1.0.1.tgz",
        "littlepress-integrations-1.0.1.tgz",
        "littlepress_contracts-1.0.1-py3-none-any.whl",
        "littlepress_integrations-1.0.1-py3-none-any.whl",
        "littlepress_contracts-1.0.1.tar.gz",
    ]


def test_android_sdk_versions_are_supplied_by_gradle() -> None:
    sdk = tool.ROOT / "ui-foundation/android/sdk-runtime/build.gradle.kts"
    app = tool.ROOT / "ui-foundation/android/demo-app/build.gradle.kts"
    sdk_manifest = "plugins { `maven-publish` }\n"
    app_manifest = '        versionName = "1.0.0"\n'

    assert tool.synchronize(sdk, sdk_manifest, "1.0.1") == sdk_manifest
    assert tool.synchronize(app, app_manifest, "1.0.1") == '        versionName = "1.0.1"\n'


def test_check_reports_manifest_and_lock_drift_without_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    version = tmp_path / "VERSION"
    version.write_text("1.0.1\n")
    package = tmp_path / "package.json"
    package.write_text('{"name": "littlepress-example",\n  "version": "1.0.0"\n}\n')
    preview = tmp_path / "playground/compose-preview"
    preview.mkdir(parents=True)
    lock = preview / "gradle.lockfile"
    lock.write_text("ai.littlepress:runtime:1.0.0=runtimeClasspath\n")
    monkeypatch.setattr(tool, "ROOT", tmp_path)
    monkeypatch.setattr(tool, "VERSION_FILE", version)
    monkeypatch.setattr(tool, "COMPOSE_PREVIEW", preview)
    monkeypatch.setattr(tool, "tracked_paths", lambda: [package, lock])
    monkeypatch.setattr(sys, "argv", [str(SCRIPT), "--check"])

    assert tool.main() == 1
    output = capsys.readouterr().out
    assert "package.json is out of sync" in output
    assert "playground/compose-preview/gradle.lockfile is out of sync" in output
    assert json.loads(package.read_text())["version"] == "1.0.0"
    assert ":1.0.0=" in lock.read_text()

    package.write_text(tool.synchronize(package, package.read_text(), "1.0.1"))
    lock.write_text("ai.littlepress:runtime:1.0.1=runtimeClasspath\n")
    assert tool.main() == 0
