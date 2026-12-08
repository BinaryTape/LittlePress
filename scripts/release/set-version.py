#!/usr/bin/env python3
"""Synchronize LittlePress release versions without changing serialized formats."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib

ROOT = Path(__file__).resolve().parents[2]
VERSION_FILE = ROOT / "VERSION"
VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
JSON_VERSION = re.compile(r'^(  "version": ")[^"]+(")', re.MULTILINE)
TOML_VERSION = re.compile(r'^(version = ")[^"]+(")', re.MULTILINE)
GRADLE_VERSION = re.compile(r'^(version = "| +versionName = ")[^"]+(")', re.MULTILINE)
VERSION_FIELDS = {
    "ui-foundation/surface/python/src/littlepress_contracts/__init__.py": r'(__version__ = ")[^"]+(")',
    "ui-foundation/surface/typescript/packages/renderer-web/src/core/foundation.ts": r'(export const rendererVersion = ")[^"]+(")',
    "ui-foundation/android/sdk-runtime/src/commonMain/kotlin/ai/littlepress/sdk/runtime/StaticSurface.kt": (
        r'(const val RENDERER_VERSION = ")[^"]+(")'
    ),
    # LittlePressContracts keeps the existing source directory so generated-owner paths stay stable.
    "ui-foundation/ios/LittlePressSDK/Sources/LittlePressSurfaceSpec/Public/StaticSurface.swift": (
        r'(static let rendererVersion = ")[^"]+(")'
    ),
    "ui-foundation/ios/DemoApp/Sources/Info.plist": r'(<key>CFBundleShortVersionString</key>\s*<string>)[^<]+(</string>)',
}
PACKAGE_NAME = (
    r"littlepress-(?:web|aegis|contracts|integrations)"
    r"|littlepress_(?:contracts|integrations)"
)
ARCHIVE_VERSION = re.compile(
    rf"(?P<prefix>(?:{PACKAGE_NAME})-){VERSION}"
    r"(?=\.tgz|\.tar\.gz|-[\w.-]+\.whl|\.dist-info/)"
)
NPM_DEPENDENCY = re.compile(rf'("@littlepress/[^"]+": "(?:workspace:)?){VERSION}(")')
PYTHON_DEPENDENCY = re.compile(rf'("littlepress-[\w-]+==){VERSION}(")')
COMPOSE_ARTIFACT_VERSION = re.compile(
    r'(ai\.littlepress:compose-jvm:)[^"]+(")'
)
COMPOSE_LOCK_VERSION = re.compile(r"^ai\.littlepress:[^:]+:([^=]+)=", re.MULTILINE)
# The Rust answer core shares the release version: the workspace version in Cargo.toml, which
# every member crate inherits, and every workspace crate's entry in Cargo.lock, the packages
# without a `source` (written here, so `--set` needs no cargo run).
ANSWER_CORE = "generation/answer-core/"
ANSWER_CORE_MANIFEST = ANSWER_CORE + "Cargo.toml"
ANSWER_CORE_LOCK = ANSWER_CORE + "Cargo.lock"
CARGO_LOCK_VERSION = re.compile(r'^(version = ")[^"]+(")', re.MULTILINE)
REFERENCE_TYPES = {".md", ".mdx", ".py", ".sh", ".yaml"}
PLAYGROUND = ROOT / "playground/web"
COMPOSE_PREVIEW = ROOT / "playground/compose-preview"
ANDROID = ROOT / "ui-foundation/android"
WEBSITE = ROOT / "website"
EXAMPLE = ROOT / "integrations/examples/web-python-service/frontend"


def replace_version(text: str, field: re.Pattern[str], version: str, path: Path) -> str:
    updated, count = field.subn(lambda match: match[1] + version + match[2], text)
    if count != 1:
        raise ValueError(f"{path.relative_to(ROOT)}: expected one release version field, got {count}")
    return updated


def synchronize_cargo_lock(text: str, version: str, path: Path) -> str:
    """Every workspace crate in ``Cargo.lock`` (a ``[[package]]`` without ``source``) at ``version``."""
    workspace = [package for package in tomllib.loads(text).get("package", []) if "source" not in package]
    if not workspace:
        raise ValueError(f"{path.relative_to(ROOT)}: expected workspace crates without a source")
    blocks = text.split("\n\n")
    for index, block in enumerate(blocks):
        if block.lstrip("\n").startswith("[[package]]") and "source" not in tomllib.loads(block)["package"][0]:
            blocks[index] = replace_version(block, CARGO_LOCK_VERSION, version, path)
    text = "\n\n".join(blocks)
    stale = [
        package["name"] for package in tomllib.loads(text)["package"]
        if "source" not in package and package.get("version") != version
    ]
    if stale:
        raise ValueError(f"{path.relative_to(ROOT)}: could not set the version of {', '.join(stale)}")
    return text


def synchronize(path: Path, text: str, version: str) -> str:
    relative = path.relative_to(ROOT).as_posix()
    if path.name == "package.json" and "name" in json.loads(text):
        text = replace_version(text, JSON_VERSION, version, path)
        text = NPM_DEPENDENCY.sub(lambda match: match[1] + version + match[2], text)
    elif path.name == "pyproject.toml" and "project" in tomllib.loads(text):
        text = replace_version(text, TOML_VERSION, version, path)
        text = PYTHON_DEPENDENCY.sub(lambda match: match[1] + version + match[2], text)
    elif relative in {
        "ui-foundation/android/demo-app/build.gradle.kts",
        "playground/compose-preview/build.gradle.kts",
    }:
        text = replace_version(text, GRADLE_VERSION, version, path)
        if relative == "playground/compose-preview/build.gradle.kts":
            text = replace_version(text, COMPOSE_ARTIFACT_VERSION, version, path)
    elif relative == ANSWER_CORE_MANIFEST:
        text = replace_version(text, TOML_VERSION, version, path)
    elif relative == ANSWER_CORE_LOCK:
        text = synchronize_cargo_lock(text, version, path)
    elif relative.startswith(ANSWER_CORE) and path.name == "Cargo.toml":
        package = tomllib.loads(text).get("package", {})
        if package and package.get("version") != {"workspace": True}:
            raise ValueError(f"{relative}: a workspace crate takes the release version with `version.workspace = true`")
    elif relative in VERSION_FIELDS:
        text = replace_version(text, re.compile(VERSION_FIELDS[relative]), version, path)
    if (
        path.suffix in REFERENCE_TYPES
        and path.name != "pnpm-lock.yaml"
        and not {"tests", "test"}.intersection(path.relative_to(ROOT).parts)
    ):
        text = ARCHIVE_VERSION.sub(lambda match: match["prefix"] + version, text)
    return text


def tracked_paths() -> list[Path]:
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
    return [ROOT / os.fsdecode(entry) for entry in tracked.split(b"\0") if entry]


def version_updates(paths: list[Path], version: str) -> dict[Path, str]:
    updates = {}
    for path in paths:
        relative = path.relative_to(ROOT).as_posix()
        if path.name in {"package.json", "pyproject.toml", "build.gradle.kts", "Cargo.toml"} or (
            relative in VERSION_FIELDS
            or relative in {ANSWER_CORE_MANIFEST, ANSWER_CORE_LOCK}
            or path.suffix in REFERENCE_TYPES
        ):
            before = path.read_text(encoding="utf-8")
            after = synchronize(path, before, version)
            if after != before:
                updates[path] = after
    return updates


def run(*command: str | Path) -> None:
    subprocess.run(command, cwd=ROOT, env={**os.environ, "CI": "true"}, check=True)


def refresh_locks(paths: list[Path], version: str) -> None:
    def lock_web(workspace: Path) -> None:
        run("corepack", "pnpm", "--dir", workspace, "install", "--lockfile-only")

    for path in paths:
        if path.name == "uv.lock":
            run("uv", "lock", "--directory", path.parent)
        elif path.name == "pnpm-lock.yaml" and path.parent not in {PLAYGROUND, WEBSITE, EXAMPLE}:
            lock_web(path.parent)

    packages = ROOT / "build/packages"
    run(ROOT / "scripts/release/pack-renderer-web.sh")
    run(
        "corepack", "pnpm", "--dir", ROOT / "ui-foundation/surface/typescript",
        "--filter", "@littlepress/contracts", "pack", "--pack-destination", packages,
    )
    run(
        sys.executable, ROOT / "scripts/release/normalize-npm-archive.py",
        packages / f"littlepress-contracts-{version}.tgz",
    )
    run(ROOT / "scripts/release/pack-aegis-runtime.sh")
    lock_web(PLAYGROUND)
    lock_web(WEBSITE)

    # The example expects the renderer alongside a delivered server bundle.
    with TemporaryDirectory(dir=packages) as temporary:
        bundle = Path(temporary)
        frontend = bundle / "examples/web-python-service/frontend"
        artifacts = bundle / "client/files"
        frontend.mkdir(parents=True)
        artifacts.mkdir(parents=True)
        for name in ("package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"):
            shutil.copy2(EXAMPLE / name, frontend)
        shutil.copy2(packages / f"littlepress-web-{version}.tgz", artifacts)
        lock_web(frontend)
        shutil.copy2(frontend / "pnpm-lock.yaml", EXAMPLE)

    run(ANDROID / "scripts/build-preview-sdk.sh")
    run(
        COMPOSE_PREVIEW / "gradlew", "-p", COMPOSE_PREVIEW,
        f"-PfoundationRepository={ANDROID / 'build/preview-maven'}",
        "test", "installDist", "--update-locks", "ai.littlepress:*", "--no-daemon",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Check tracked release fields against VERSION.")
    mode.add_argument("--set", metavar="MAJOR.MINOR.PATCH", help="Set VERSION, release fields, and lockfiles.")
    args = parser.parse_args()
    version = VERSION_FILE.read_text(encoding="utf-8").strip() if args.check else args.set
    if not re.fullmatch(VERSION, version):
        parser.error("Use a release version of the form MAJOR.MINOR.PATCH.")

    paths = tracked_paths()
    updates = version_updates(paths, version)
    if args.check:
        for path in updates:
            print(f"{path.relative_to(ROOT)} is out of sync with VERSION ({version}).")
        compose_lock = COMPOSE_PREVIEW / "gradle.lockfile"
        locked_versions = set(COMPOSE_LOCK_VERSION.findall(compose_lock.read_text(encoding="utf-8")))
        if locked_versions != {version}:
            print(f"{compose_lock.relative_to(ROOT)} is out of sync with VERSION ({version}).")
        if updates or locked_versions != {version}:
            return 1
        print(f"LittlePress release fields match VERSION ({version}).")
    else:
        for path, text in updates.items():
            path.write_text(text, encoding="utf-8")
        VERSION_FILE.write_text(version + "\n", encoding="utf-8")
        refresh_locks(paths, version)
        print(f"Synchronized {len(updates)} tracked files to LittlePress {version}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
