#!/usr/bin/env python3
"""Point the packaged example frontend at the bundled Web renderer instead of the registry.

The repository example installs `@littlepress/web` from npm. A delivery bundle must install the
renderer built in the same batch as its server, so this rewrites the copied frontend's
`pnpm-workspace.yaml` and `pnpm-lock.yaml` to a `file:` override for the bundled tarball. Every
other locked dependency stays byte-for-byte unchanged, and `pnpm install --frozen-lockfile`
still verifies the result.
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


def _replace_once(pattern: str, replacement: str, text: str, what: str) -> str:
    updated, count = re.subn(pattern, lambda _: replacement, text, flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f"Expected one {what} for {PACKAGE} in pnpm-lock.yaml, found {count}.")
    return updated


def pin(frontend: Path, tarball: Path) -> None:
    data = tarball.read_bytes()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    with tarfile.open(tarball) as archive:
        member = archive.extractfile("package/package.json")
        if member is None:
            raise SystemExit(f"{tarball} has no package/package.json.")
        manifest = json.load(member)
    if manifest.get("name") != PACKAGE:
        raise SystemExit(f"{tarball} is {manifest.get('name')!r}, not {PACKAGE}.")
    spec = "file:" + Path(os.path.relpath(tarball.resolve(), frontend.resolve())).as_posix()

    workspace_path = frontend / "pnpm-workspace.yaml"
    workspace = workspace_path.read_text(encoding="utf-8")
    if re.search(r"^overrides:", workspace, flags=re.MULTILINE):
        raise SystemExit(f"{workspace_path} already declares overrides.")
    workspace_path.write_text(
        workspace.rstrip("\n") + f'\n\noverrides:\n  "{PACKAGE}": "{spec}"\n', encoding="utf-8"
    )

    lock_path = frontend / "pnpm-lock.yaml"
    lock = lock_path.read_text(encoding="utf-8")
    if re.search(r"^overrides:", lock, flags=re.MULTILINE):
        raise SystemExit(f"{lock_path} already records overrides.")
    head, separator, snapshots = lock.partition("\nsnapshots:\n")
    if not separator:
        raise SystemExit(f"{lock_path} has no snapshots section.")
    head = _replace_once(r"^importers:\n", f"overrides:\n  '{PACKAGE}': {spec}\n\nimporters:\n", head,
                         "importers section")
    head = re.sub(
        rf"^(      '{PACKAGE}':\n        specifier: )[^\n]+\n(        version: )[^\n(]+",
        lambda match: match[1] + spec + "\n" + match[2] + spec,
        head,
        flags=re.MULTILINE,
    )
    if head.count(f"specifier: {spec}\n") != 1:
        raise SystemExit(f"Expected one importer entry for {PACKAGE} in {lock_path}.")
    head = _replace_once(
        rf"^  '{PACKAGE}@[^'(]+':\n    resolution: \{{integrity: [^}}]+\}}\n",
        f"  '{PACKAGE}@{spec}':\n    resolution: {{integrity: {integrity}, tarball: {spec}}}\n"
        f"    version: {manifest['version']}\n",
        head,
        "package entry",
    )
    snapshots = re.sub(
        rf"^  '{PACKAGE}@[^'(]+(\([^']*\))?':",
        lambda match: f"  '{PACKAGE}@{spec}{match[1] or ''}':",
        snapshots,
        count=1,
        flags=re.MULTILINE,
    )
    if f"  '{PACKAGE}@{spec}" not in snapshots:
        raise SystemExit(f"Expected one snapshot entry for {PACKAGE} in {lock_path}.")
    lock_path.write_text(head + separator + snapshots, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("frontend", type=Path, help="Copied example frontend directory")
    parser.add_argument("tarball", type=Path, help="Bundled littlepress-web-*.tgz")
    args = parser.parse_args()
    pin(args.frontend, args.tarball)


if __name__ == "__main__":
    main()
