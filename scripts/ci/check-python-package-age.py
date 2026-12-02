#!/usr/bin/env python3

from __future__ import annotations

import http.client
import json
import os
import re
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path


MIN_DAYS = int(os.environ.get("LITTLEPRESS_MIN_DEP_AGE_DAYS", "7"))
NOW = datetime.now(timezone.utc)
REPO_ROOT = Path(__file__).resolve().parents[2]
BOUNDARY_MANIFEST = REPO_ROOT / "docs/architecture/module-boundaries.toml"

EXCEPTIONS_FILE = REPO_ROOT / "scripts/ci/python-package-age-exceptions.toml"
EXCEPTION_ENTRY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+==\d+\.\d+\.\d+([A-Za-z0-9.+-]*)$")
REQ_PATTERN = re.compile(r"^(?P<name>[A-Za-z0-9_.-]+)(?:\[[^]]+\])?==(?P<version>[^;,\s]+)$")
LIBRARY_RANGE = re.compile(r"^(?P<name>[A-Za-z0-9_.-]+)(?:\[[^]]+\])?>=[0-9.]+,<[0-9.]+$")
CLIENT_LIBRARIES = frozenset({"ui-foundation/surface/python", "integrations/python"})


def iter_requirements(doc: dict[str, object]) -> list[str]:
    requirements: list[str] = []

    build_system = doc.get("build-system", {})
    requirements.extend(build_system.get("requires", []))

    project = doc.get("project", {})
    requirements.extend(project.get("dependencies", []))

    optional_dependencies = project.get("optional-dependencies", {})
    for values in optional_dependencies.values():
        requirements.extend(values)

    groups = doc.get("dependency-groups", {})
    for values in groups.values():
        requirements.extend(values)
    return requirements


def local_source_names(doc: dict[str, object]) -> set[str]:
    tool = doc.get("tool", {})
    uv = tool.get("uv", {})
    sources = uv.get("sources", {})
    return set(sources.keys())


def load_age_exceptions(path: Path) -> set[str]:
    """Return the `name==version` entries allowed in before they reach the minimum age.

    Each entry is one PyPI package at one exact version, so a later version of the same package
    waits like any other. A group of entries has to say who approved it and why. The file is
    optional: without it there are no exceptions.
    """
    if not path.is_file():
        return set()
    document = tomllib.loads(path.read_text(encoding="utf-8"))
    unknown_keys = sorted(set(document) - {"exceptions"})
    if unknown_keys:
        raise ValueError(f"{path.name}: unknown keys {unknown_keys}")
    groups = document.get("exceptions", [])
    if not isinstance(groups, list) or not all(isinstance(group, dict) for group in groups):
        raise ValueError(f"{path.name}: `exceptions` must be a list of [[exceptions]] tables")
    allowed: set[str] = set()
    for group in groups:
        for field in ("approved", "reason"):
            value = group.get(field)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{path.name}: every exception needs a non-empty `{field}`")
        packages = group.get("packages")
        if not isinstance(packages, list) or not packages:
            raise ValueError(f"{path.name}: every exception needs a non-empty `packages` list")
        for entry in packages:
            if not isinstance(entry, str) or not EXCEPTION_ENTRY_PATTERN.match(entry):
                raise ValueError(
                    f"{path.name}: {entry!r} must be one package at one exact version, "
                    "written name==version"
                )
            allowed.add(entry)
    return allowed


def read_pypi_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=15) as response:
        return json.load(response)


def read_pypi_json_with_one_retry(url: str) -> dict:
    """A timeout, dropped connection or body cut short is tried once more (decided 2026-10-27):
    one bad read should not fail the whole check. An HTTP error is PyPI's answer and is not
    retried."""
    try:
        return read_pypi_json(url)
    except urllib.error.HTTPError:
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead):
        return read_pypi_json(url)


@lru_cache(maxsize=None)
def fetch_published_at(name: str, version: str) -> datetime:
    data = read_pypi_json_with_one_retry(f"https://pypi.org/pypi/{name}/json")
    releases = data["releases"].get(version, [])
    if not releases:
        raise RuntimeError(f"Version {name}=={version} not found on PyPI")
    published_at = releases[0]["upload_time_iso_8601"]
    return datetime.fromisoformat(published_at.replace("Z", "+00:00"))


def validate_project(
    pyproject_file: Path,
    repo: Path = REPO_ROOT,
    age_exceptions: frozenset[str] = frozenset(),
    used_exceptions: set[str] | None = None,
) -> list[str]:
    failures: list[str] = []
    doc = tomllib.loads(pyproject_file.read_text())
    local_sources = local_source_names(doc)
    is_library = pyproject_file.parent.relative_to(repo).as_posix() in CLIENT_LIBRARIES
    project = doc.get("project", {})
    runtime = set(project.get("dependencies", []))
    for values in project.get("optional-dependencies", {}).values():
        runtime.update(values)
    lock = None
    if is_library:
        checked = subprocess.run(
            ["uv", "lock", "--check", "--offline", "--directory", str(pyproject_file.parent)],
            capture_output=True,
            text=True,
        )
        if checked.returncode:
            return [f"{pyproject_file}: uv.lock must match the client library metadata"]
        lock = tomllib.loads(pyproject_file.with_name("uv.lock").read_text())
    for requirement in iter_requirements(doc):
        match = REQ_PATTERN.match(requirement)
        ranged = (
            LIBRARY_RANGE.fullmatch(requirement) if is_library and requirement in runtime else None
        )
        if match is not None:
            name = match.group("name")
            versions = [match.group("version")]
        elif ranged is not None and lock is not None:
            name = ranged.group("name")
            versions = sorted(
                {
                    package["version"]
                    for package in lock.get("package", [])
                    if package["name"] == name and "registry" in package.get("source", {})
                }
            )
            if not versions:
                failures.append(f"{pyproject_file}: {name} has no registry version in uv.lock")
                continue
        else:
            failures.append(
                f"{pyproject_file}: direct dependency must use ==; only client library runtime "
                f"dependencies may use a bounded >=,< range checked through uv.lock, got {requirement!r}"
            )
            continue
        if name in local_sources:
            continue
        for version in versions:
            published_at = fetch_published_at(name, version)
            age_days = (NOW - published_at).total_seconds() / (24 * 60 * 60)
            if age_days < MIN_DAYS:
                if f"{name}=={version}" in age_exceptions:
                    if used_exceptions is not None:
                        used_exceptions.add(f"{name}=={version}")
                    continue
                failures.append(
                    f"{pyproject_file}: {name}=={version} is only {age_days:.2f} days old, below {MIN_DAYS} day minimum"
                )
    return failures


def main() -> int:
    boundary_document = tomllib.loads(BOUNDARY_MANIFEST.read_text(encoding="utf-8"))
    python_roots = [
        REPO_ROOT / root
        for module in boundary_document["modules"].values()
        for root in module.get("python_roots", [])
    ]
    pyproject_files = sorted(
        {
            pyproject
            for root in python_roots
            for pyproject in root.rglob("pyproject.toml")
            if ".venv" not in pyproject.parts
        }
    )
    if not pyproject_files:
        raise RuntimeError("No Python pyproject.toml files were found")
    age_exceptions = frozenset(load_age_exceptions(EXCEPTIONS_FILE))
    used_exceptions: set[str] = set()
    failures = [
        failure
        for path in pyproject_files
        for failure in validate_project(path, REPO_ROOT, age_exceptions, used_exceptions)
    ]
    if failures:
        print("LittlePress Python dependency age check failed:", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1
    for entry in sorted(used_exceptions):
        print(f"Allowed below the {MIN_DAYS} day minimum by {EXCEPTIONS_FILE.name}: {entry}")
    for entry in sorted(age_exceptions - used_exceptions):
        print(f"{EXCEPTIONS_FILE.name}: {entry} no longer needs an exception; remove the entry")
    print(f"LittlePress Python dependency age check passed (minimum age {MIN_DAYS} days).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
