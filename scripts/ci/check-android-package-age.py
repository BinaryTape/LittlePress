#!/usr/bin/env python3

from __future__ import annotations

import email.utils
import os
import re
import sys
import tomllib
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path


MIN_DAYS = int(os.environ.get("LITTLEPRESS_MIN_DEP_AGE_DAYS", "7"))
NOW = datetime.now(timezone.utc)
REPO_ROOT = Path(__file__).resolve().parents[2]
ANDROID_ROOT = Path(
    os.environ.get("LITTLEPRESS_ANDROID_ROOT", str(REPO_ROOT / "ui-foundation/android"))
)
VERSION_CATALOG = ANDROID_ROOT / "gradle" / "libs.versions.toml"
SETTINGS_FILE = ANDROID_ROOT / "settings.gradle.kts"

RANGE_PATTERN = re.compile(r"[~^*+<>,\s]")
SETTINGS_PLUGIN_PATTERN = re.compile(r'id\("(?P<id>[^"]+)"\)\s+version\s+"(?P<version>[^"]+)"')


def ensure_file(path: Path) -> None:
    if not path.is_file():
        raise RuntimeError(f"Expected file does not exist: {path}")


def read_toml(path: Path) -> dict[str, object]:
    return tomllib.loads(path.read_text())


def resolve_version(spec: object, versions: dict[str, object]) -> str | None:
    if isinstance(spec, str):
        return spec
    if not isinstance(spec, dict):
        return None
    version = spec.get("version")
    if isinstance(version, str):
        return version
    if isinstance(version, dict):
        version_ref = version.get("ref")
        if isinstance(version_ref, str):
            resolved = versions.get(version_ref)
            if isinstance(resolved, str):
                return resolved
    version_ref = spec.get("version.ref")
    if isinstance(version_ref, str):
        resolved = versions.get(version_ref)
        if isinstance(resolved, str):
            return resolved
    return None


def is_exact_version(version: str) -> bool:
    return bool(version) and RANGE_PATTERN.search(version) is None


def repository_urls(group: str, artifact: str, version: str, repositories: list[str]) -> list[str]:
    group_path = group.replace(".", "/")
    filename = f"{artifact}-{version}.pom"
    base_paths = {
        "google": "https://dl.google.com/dl/android/maven2",
        "mavencentral": "https://repo1.maven.org/maven2",
        "pluginportal": "https://plugins.gradle.org/m2",
    }
    return [f"{base_paths[repo]}/{group_path}/{artifact}/{version}/{filename}" for repo in repositories]


def is_bom_managed_library(module: str, libraries: dict[str, object]) -> bool:
    compose_bom = libraries.get("composeBom")
    return (
        module.startswith("androidx.compose.")
        and isinstance(compose_bom, dict)
        and compose_bom.get("module") == "androidx.compose:compose-bom"
    )


def last_modified_header(url: str) -> str | None:
    request = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.headers.get("Last-Modified")


def last_modified_header_with_one_retry(url: str) -> str | None:
    """A timeout or dropped connection is tried once more (decided 2026-10-27): one slow reply
    should not fail the whole check. An HTTP error is the repository's answer and is not retried."""
    try:
        return last_modified_header(url)
    except urllib.error.HTTPError:
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        return last_modified_header(url)


def fetch_last_modified(urls: list[str]) -> datetime:
    errors: list[str] = []
    for url in urls:
        try:
            last_modified = last_modified_header_with_one_retry(url)
            if not last_modified:
                raise RuntimeError(f"Missing Last-Modified header for {url}")
            published_at = email.utils.parsedate_to_datetime(last_modified)
            if published_at.tzinfo is None:
                published_at = published_at.replace(tzinfo=timezone.utc)
            return published_at.astimezone(timezone.utc)
        except urllib.error.HTTPError as exc:
            errors.append(f"{url} -> HTTP {exc.code}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{url} -> {exc}")
    raise RuntimeError(" ; ".join(errors))


def library_entries(
    doc: dict[str, object],
    failures: list[str],
) -> list[tuple[str, str, str, str, list[str]]]:
    versions = doc.get("versions", {})
    libraries = doc.get("libraries", {})
    entries: list[tuple[str, str, str, str, list[str]]] = []

    if not isinstance(versions, dict) or not isinstance(libraries, dict):
        return entries

    for alias, spec in libraries.items():
        if not isinstance(alias, str) or not isinstance(spec, dict):
            continue
        module = spec.get("module")
        if not isinstance(module, str):
            continue
        version = resolve_version(spec, versions)
        if version is None:
            if "version" in spec or "version.ref" in spec:
                failures.append(f"library:{alias}: could not resolve explicit version from version catalog entry")
            elif not is_bom_managed_library(module, libraries):
                failures.append(
                    f"library:{alias}: dependency versions must be exact pinned unless the library is covered by an approved BOM-managed family, got unversioned module {module!r}"
                )
            continue
        try:
            group, artifact = module.split(":", 1)
        except ValueError:
            continue
        entries.append((f"library:{alias}", group, artifact, version, ["google", "mavencentral"]))

    return entries


def plugin_entries(
    doc: dict[str, object],
    settings_path: Path,
    failures: list[str],
) -> list[tuple[str, str, str, str, list[str]]]:
    versions = doc.get("versions", {})
    plugins = doc.get("plugins", {})
    entries: list[tuple[str, str, str, str, list[str]]] = []

    if isinstance(versions, dict) and isinstance(plugins, dict):
        for alias, spec in plugins.items():
            if not isinstance(alias, str) or not isinstance(spec, dict):
                continue
            plugin_id = spec.get("id")
            if not isinstance(plugin_id, str):
                continue
            version = resolve_version(spec, versions)
            if version is None:
                failures.append(f"plugin:{alias}: could not resolve explicit version from version catalog entry")
                continue
            entries.append(resolve_plugin_coordinate(f"plugin:{alias}", plugin_id, version))

    settings_raw = settings_path.read_text()
    for match in SETTINGS_PLUGIN_PATTERN.finditer(settings_raw):
        plugin_id = match.group("id")
        version = match.group("version")
        entries.append(resolve_plugin_coordinate(f"settings-plugin:{plugin_id}", plugin_id, version))

    return entries


def resolve_plugin_coordinate(label: str, plugin_id: str, version: str) -> tuple[str, str, str, str, list[str]]:
    if plugin_id in {"com.android.application", "com.android.library"}:
        return (label, "com.android.tools.build", "gradle", version, ["google"])
    return (label, plugin_id, f"{plugin_id}.gradle.plugin", version, ["pluginportal", "mavencentral", "google"])


def main() -> int:
    ensure_file(VERSION_CATALOG)
    ensure_file(SETTINGS_FILE)

    catalog = read_toml(VERSION_CATALOG)
    failures: list[str] = []
    published_cache: dict[tuple[str, str, str], datetime] = {}

    for label, group, artifact, version, repositories in [
        *library_entries(catalog, failures),
        *plugin_entries(catalog, SETTINGS_FILE, failures),
    ]:
        if not is_exact_version(version):
            failures.append(
                f"{label}: dependency versions must be exact pinned, got {version!r}"
            )
            continue

        cache_key = (group, artifact, version)
        if cache_key not in published_cache:
            published_cache[cache_key] = fetch_last_modified(
                repository_urls(group, artifact, version, repositories)
            )
        published_at = published_cache[cache_key]
        age_days = (NOW - published_at).total_seconds() / (24 * 60 * 60)
        if age_days < MIN_DAYS:
            failures.append(
                f"{label}: {group}:{artifact}:{version} is only {age_days:.2f} days old, below {MIN_DAYS} day minimum"
            )

    if failures:
        print("LittlePress Android dependency age check failed:", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1

    print(f"LittlePress Android dependency age check passed (minimum age {MIN_DAYS} days).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
