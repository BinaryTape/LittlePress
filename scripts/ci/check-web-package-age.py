#!/usr/bin/env python3

from __future__ import annotations

import http.client
import json
import os
import re
import sys
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path


MIN_DAYS = int(os.environ.get("LITTLEPRESS_MIN_DEP_AGE_DAYS", "7"))
NOW = datetime.now(timezone.utc)
REPO_ROOT = Path(__file__).resolve().parents[2]
BOUNDARY_MANIFEST = REPO_ROOT / "docs/architecture/module-boundaries.toml"
EXCEPTIONS_FILE = REPO_ROOT / "scripts/ci/web-package-age-exceptions.toml"
EXCEPTION_ENTRY_PATTERN = re.compile(
    r"^(@[a-z0-9._-]+/)?[a-z0-9._-]+@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$"
)
VERSION_PREFIX_PATTERN = re.compile(r"^[~^]")
WORKSPACE_PREFIX = "workspace:"
LINK_PREFIX = "link:"
NPM_ALIAS_PREFIX = "npm:"
# Package files that install first-party packages from npm, as a clone of the repository does,
# instead of from this checkout. Their LittlePress pins name a published release, which can lag
# VERSION until the next release is published, so they are checked like any registry dependency.
PUBLISHED_CONSUMERS = frozenset(
    {REPO_ROOT / "integrations/examples/web-python-service/frontend/package.json"}
)


def workspace_package_patterns(root: Path) -> list[str]:
    workspace_file = root / "pnpm-workspace.yaml"
    patterns: list[str] = []
    for line in workspace_file.read_text().splitlines():
        stripped = line.strip()
        if stripped.startswith("- "):
            patterns.append(stripped[2:].strip().strip("\"'"))
    return patterns


def discover_workspace_package_json_files(root: Path) -> set[Path]:
    discovered = {root / "package.json"}
    for pattern in workspace_package_patterns(root):
        if pattern.endswith("/*"):
            base_dir = root / pattern[:-2]
            if not base_dir.is_dir():
                continue
            for entry in sorted(base_dir.iterdir()):
                candidate = entry / "package.json"
                if candidate.is_file():
                    discovered.add(candidate)
            continue
        candidate = root / pattern / "package.json"
        if candidate.is_file():
            discovered.add(candidate)
    return discovered


def discover_package_json_files() -> list[Path]:
    boundary_document = tomllib.loads(BOUNDARY_MANIFEST.read_text(encoding="utf-8"))
    roots = (
        REPO_ROOT / root
        for module in boundary_document["modules"].values()
        for root in module.get("typescript_roots", [])
    )
    discovered: set[Path] = set()
    for root in roots:
        discovered.update(discover_workspace_package_json_files(root))
    return sorted(discovered)


def dependency_entries(package_json: dict[str, object]) -> list[tuple[str, str]]:
    entries: list[tuple[str, str]] = []
    for key in ("dependencies", "devDependencies", "optionalDependencies"):
        value = package_json.get(key)
        if not isinstance(value, dict):
            continue
        for name, spec in value.items():
            if isinstance(name, str) and isinstance(spec, str):
                entries.append((name, spec))
    return entries


def normalize_version(spec: str) -> str:
    if spec.startswith(WORKSPACE_PREFIX):
        return spec[len(WORKSPACE_PREFIX) :].strip()
    return VERSION_PREFIX_PATTERN.sub("", spec).strip()


def registry_target(name: str, spec: str) -> tuple[str, str]:
    """Return the registry package and version a dependency installs.

    An alias such as `"react-19": "npm:react@19.3.0"` installs react 19.3.0 under another name, so
    its age is the age of react 19.3.0 and it must pin an exact version like any other entry.
    """
    if not spec.startswith(NPM_ALIAS_PREFIX):
        return name, spec
    target_name, separator, version = spec[len(NPM_ALIAS_PREFIX) :].rpartition("@")
    if not separator or not target_name:
        return spec[len(NPM_ALIAS_PREFIX) :], ""
    return target_name, version


def read_registry_json(url: str) -> dict[str, object]:
    with urllib.request.urlopen(url, timeout=15) as response:
        return json.load(response)


def read_registry_json_with_one_retry(url: str) -> dict[str, object]:
    """A timeout, dropped connection or body cut short is tried once more (decided 2026-10-27):
    one bad read should not fail the whole check. An HTTP error is the registry's answer and is not
    retried."""
    try:
        return read_registry_json(url)
    except urllib.error.HTTPError:
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead):
        return read_registry_json(url)


def fetch_publication_times(name: str) -> dict[str, str]:
    escaped_name = urllib.parse.quote(name, safe="@")
    data = read_registry_json_with_one_retry(f"https://registry.npmjs.org/{escaped_name}")
    times = data.get("time", {})
    return times if isinstance(times, dict) else {}


def load_age_exceptions(path: Path) -> set[str]:
    """Return the `name@version` entries allowed in before they reach the minimum age.

    Each entry is one registry package at one exact version, so a later version of the same
    package waits like any other. A group of entries has to say who approved it and why. The
    file is optional: without it there are no exceptions.
    """
    if not path.is_file():
        return set()
    document = tomllib.loads(path.read_text(encoding="utf-8"))
    unknown_keys = sorted(set(document) - {"exceptions"})
    if unknown_keys:
        raise ValueError(f"{path.name}: unknown keys {unknown_keys}")
    groups = document.get("exceptions", [])
    if not isinstance(groups, list):
        raise ValueError(f"{path.name}: `exceptions` must be a list of [[exceptions]] tables")
    allowed: set[str] = set()
    for group in groups:
        if not isinstance(group, dict):
            raise ValueError(f"{path.name}: `exceptions` must be a list of [[exceptions]] tables")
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
                    "written name@version"
                )
            allowed.add(entry)
    return allowed


def local_package_versions(package_files: list[Path]) -> dict[str, tuple[str, Path]]:
    packages: dict[str, tuple[str, Path]] = {}
    for package_file in package_files:
        document = json.loads(package_file.read_text())
        name = document.get("name")
        version = document.get("version")
        if not isinstance(name, str) or not isinstance(version, str):
            continue
        if name in packages:
            raise ValueError(f"Duplicate local package name: {name}")
        packages[name] = (version, package_file)
    return packages


def validate_local_dependency(
    package_file: Path,
    name: str,
    spec: str,
    local_packages: dict[str, tuple[str, Path]],
) -> list[str] | None:
    target = local_packages.get(name)
    if target is None:
        if spec.startswith(WORKSPACE_PREFIX) or spec.startswith(LINK_PREFIX):
            return [f"{name} uses a local dependency spec but no local package owns that name"]
        return None

    expected_version, target_file = target
    if spec.startswith(WORKSPACE_PREFIX):
        version = normalize_version(spec)
        if not re.match(r"^\d+\.\d+\.\d+(-.+)?$", version):
            return [f"{name} must use an exact pinned workspace version, got {spec!r}"]
        if version != expected_version:
            return [
                f"{name} pins workspace version {version}, but the local package is {expected_version}"
            ]
        return []

    if spec.startswith(LINK_PREFIX):
        linked_file = (package_file.parent / spec[len(LINK_PREFIX) :] / "package.json").resolve()
        if linked_file != target_file.resolve():
            return [f"{name} link points to {linked_file}, expected {target_file.resolve()}"]
        return []

    if spec != expected_version:
        return [f"{name} pins {spec!r}, but the local package is {expected_version}"]
    return []


def main() -> None:
    failures: list[str] = []
    age_exceptions = load_age_exceptions(EXCEPTIONS_FILE)
    used_exceptions: set[str] = set()
    registry_checks: list[tuple[Path, str, str, str, str]] = []
    package_files = discover_package_json_files()
    local_packages = local_package_versions(package_files)

    for package_file in package_files:
        package_json = json.loads(package_file.read_text())
        relative_file = package_file.relative_to(REPO_ROOT)
        for name, spec in dependency_entries(package_json):
            local_failures = (
                None
                if package_file.resolve() in PUBLISHED_CONSUMERS
                else validate_local_dependency(package_file, name, spec, local_packages)
            )
            if local_failures is not None:
                failures.extend(f"{relative_file}: {failure}" for failure in local_failures)
                continue

            if spec.startswith(WORKSPACE_PREFIX):
                failures.append(f"{relative_file}: {name} has no local package for {spec!r}")
                continue

            if spec.startswith(LINK_PREFIX):
                failures.append(f"{relative_file}: {name} has no local package for {spec!r}")
                continue

            registry_name, version = registry_target(name, spec)
            if not re.match(r"^\d", version):
                failures.append(
                    f"{relative_file}: {name} must use an exact pinned version, got {spec!r}"
                )
                continue
            if VERSION_PREFIX_PATTERN.match(version):
                failures.append(f"{relative_file}: {name} must not use range prefix {spec!r}")
                continue

            registry_checks.append(
                (relative_file, name, spec, registry_name, normalize_version(version))
            )

    # A registry response contains every version of one package. Fetch each package
    # once, with bounded concurrency, then validate consumers in discovery order.
    registry_names = list(dict.fromkeys(check[3] for check in registry_checks))
    with ThreadPoolExecutor(max_workers=4) as executor:
        publication_times = dict(
            zip(registry_names, executor.map(fetch_publication_times, registry_names))
        )
    for relative_file, name, spec, registry_name, version in registry_checks:
        timestamp = publication_times[registry_name].get(version)
        if not isinstance(timestamp, str):
            raise RuntimeError(
                f"Version {registry_name}@{version} not found in npm registry time metadata"
            )
        published_at = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        age_days = (NOW - published_at).total_seconds() / (24 * 60 * 60)
        if age_days < MIN_DAYS:
            if f"{registry_name}@{version}" in age_exceptions:
                used_exceptions.add(f"{registry_name}@{version}")
                continue
            failures.append(
                f"{relative_file}: {name}@{spec} is only {age_days:.2f} days old, "
                f"below {MIN_DAYS} day minimum"
            )

    if failures:
        print("LittlePress TypeScript dependency age check failed:", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        raise SystemExit(1)

    for entry in sorted(used_exceptions):
        print(f"Allowed below the {MIN_DAYS} day minimum by {EXCEPTIONS_FILE.name}: {entry}")
    for entry in sorted(age_exceptions - used_exceptions):
        print(f"{EXCEPTIONS_FILE.name}: {entry} no longer needs an exception; remove the entry")
    print(f"LittlePress TypeScript dependency age check passed (minimum age {MIN_DAYS} days).")


if __name__ == "__main__":
    main()
