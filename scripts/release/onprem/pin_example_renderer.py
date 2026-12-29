#!/usr/bin/env python3
"""Point the packaged example frontend at the bundled Web renderer instead of the registry.

The repository example installs `@littlepress/web` from npm. A delivery bundle must install the
renderer built in the same batch as its server, so this rewrites the copied frontend's
`pnpm-workspace.yaml` and `pnpm-lock.yaml` to a `file:` override for the bundled tarball. Every
other locked dependency stays byte-for-byte unchanged, and `pnpm install --frozen-lockfile`
still verifies the result. Both files are checked before either is written.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import tarfile

PACKAGE = "@littlepress/web"
# Dependency fields pnpm copies from a package manifest into its lockfile package entry.
DEPENDENCY_FIELDS = ("dependencies", "optionalDependencies", "peerDependencies")


class PinError(Exception):
    pass


def _replace_once(pattern: str, replacement: str, text: str, what: str) -> str:
    updated, count = re.subn(pattern, lambda _: replacement, text, flags=re.MULTILINE)
    if count != 1:
        raise PinError(f"Expected one {what} for {PACKAGE} in pnpm-lock.yaml, found {count}.")
    return updated


def _unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1].replace("''", "'") if value[0] == "'" else json.loads(value)
    return value


def _locked_dependencies(entry: str) -> dict[str, dict[str, str]]:
    """Read the dependency maps of one lockfile `packages:` entry."""
    fields: dict[str, dict[str, str]] = {}
    current: dict[str, str] | None = None
    for line in entry.splitlines()[1:]:
        if line.startswith("    ") and not line.startswith("     "):
            name = line.strip().rstrip(":")
            current = fields.setdefault(name, {}) if name in DEPENDENCY_FIELDS else None
        elif line.startswith("      ") and current is not None:
            key, _, value = line.strip().partition(": ")
            current[_unquote(key)] = _unquote(value)
    return fields


def _split_pnpm_document(lock: str, lock_path: Path) -> tuple[str, str]:
    """Split off the leading YAML document in which pnpm 12 locks itself.

    pnpm 12 writes `packageManagerDependencies` (its own version and binaries) as a first
    document, with its own `packages:` and `snapshots:`, before the project's lockfile. Only
    the project document is rewritten; the first one is returned to be written back unchanged.
    A single-document lockfile from an older pnpm has no such prefix.
    """
    if not lock.startswith("---\n"):
        return "", lock
    boundary = lock.find("\n---\n", len("---\n"))
    if boundary < 0:
        raise PinError(f"{lock_path} has no project document after pnpm's own.")
    split = boundary + len("\n---\n")
    return lock[:split], lock[split:]


def _read_manifest(tarball: Path) -> dict[str, object]:
    try:
        with tarfile.open(tarball) as archive:
            member = archive.extractfile("package/package.json")
            if member is None:
                raise KeyError("package/package.json")
            manifest = json.load(member)
    except KeyError:
        raise PinError(f"{tarball} has no package/package.json.") from None
    except (tarfile.TarError, OSError, ValueError) as error:
        raise PinError(f"{tarball} is not a readable npm package: {error}") from None
    if not isinstance(manifest, dict) or manifest.get("name") != PACKAGE:
        name = manifest.get("name") if isinstance(manifest, dict) else None
        raise PinError(f"{tarball} is {name!r}, not {PACKAGE}.")
    return manifest


def pinned_files(frontend: Path, tarball: Path) -> tuple[str, str]:
    """Return the rewritten workspace and lockfile text without writing either."""
    manifest = _read_manifest(tarball)
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(tarball.read_bytes()).digest()).decode()
    spec = "file:" + Path(os.path.relpath(tarball.resolve(), frontend.resolve())).as_posix()

    workspace_path = frontend / "pnpm-workspace.yaml"
    workspace = workspace_path.read_text(encoding="utf-8")
    if re.search(r"^overrides:", workspace, flags=re.MULTILINE):
        raise PinError(f"{workspace_path} already declares overrides.")
    workspace = workspace.rstrip("\n") + f'\n\noverrides:\n  "{PACKAGE}": "{spec}"\n'

    lock_path = frontend / "pnpm-lock.yaml"
    pnpm_document, lock = _split_pnpm_document(lock_path.read_text(encoding="utf-8"), lock_path)
    if re.search(r"^overrides:", lock, flags=re.MULTILINE):
        raise PinError(f"{lock_path} already records overrides.")
    head, separator, snapshots = lock.partition("\nsnapshots:\n")
    if not separator:
        raise PinError(f"{lock_path} has no snapshots section.")

    entry = re.search(
        rf"^  '{PACKAGE}@[^'(]+':\n(?:    .*\n|      .*\n)*", head, flags=re.MULTILINE
    )
    if entry is None:
        raise PinError(f"Expected one package entry for {PACKAGE} in {lock_path}.")
    locked = _locked_dependencies(entry[0])
    for field in DEPENDENCY_FIELDS:
        packaged = manifest.get(field) or {}
        if packaged != locked.get(field, {}):
            raise PinError(
                f"{tarball} {field} {packaged} differ from the locked {PACKAGE} entry "
                f"{locked.get(field, {})}; relock the example against this renderer first."
            )

    head = _replace_once(
        r"^importers:\n", f"overrides:\n  '{PACKAGE}': {spec}\n\nimporters:\n", head,
        "importers section",
    )
    head = re.sub(
        rf"^(      '{PACKAGE}':\n        specifier: )[^\n]+\n(        version: )[^\n(]+",
        lambda match: match[1] + spec + "\n" + match[2] + spec,
        head,
        flags=re.MULTILINE,
    )
    if head.count(f"specifier: {spec}\n") != 1:
        raise PinError(f"Expected one importer entry for {PACKAGE} in {lock_path}.")
    head = _replace_once(
        rf"^  '{PACKAGE}@[^'(]+':\n    resolution: \{{integrity: [^}}]+\}}\n",
        f"  '{PACKAGE}@{spec}':\n    resolution: {{integrity: {integrity}, tarball: {spec}}}\n"
        f"    version: {manifest['version']}\n",
        head,
        "package entry",
    )
    snapshots, count = re.subn(
        rf"^  '{PACKAGE}@[^'(]+(\([^']*\))?':",
        lambda match: f"  '{PACKAGE}@{spec}{match[1] or ''}':",
        snapshots,
        flags=re.MULTILINE,
    )
    if count != 1:
        raise PinError(f"Expected one snapshot entry for {PACKAGE} in {lock_path}, found {count}.")
    return workspace, pnpm_document + head + separator + snapshots


def pin(frontend: Path, tarball: Path) -> None:
    workspace, lock = pinned_files(frontend, tarball)
    (frontend / "pnpm-workspace.yaml").write_text(workspace, encoding="utf-8")
    (frontend / "pnpm-lock.yaml").write_text(lock, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("frontend", type=Path, help="Copied example frontend directory")
    parser.add_argument("tarball", type=Path, help="Bundled littlepress-web-*.tgz")
    args = parser.parse_args()
    try:
        pin(args.frontend, args.tarball)
    except PinError as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
