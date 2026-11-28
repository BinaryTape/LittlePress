#!/usr/bin/env python3
"""Refuse compiler implementation details in the two customer Python wheels."""

from __future__ import annotations

import sys
from pathlib import Path
from zipfile import ZipFile


FORBIDDEN_FOUNDATION_PATHS = (
    "littlepress_foundation/compiler/",
    "littlepress_foundation/authoring.py",
    "littlepress_foundation/generator.py",
)
FORBIDDEN_INTEGRATIONS_PATHS = ("littlepress_integrations/mode.py",)
FORBIDDEN_TEXT = (
    "littlepress_foundation.compiler",
    "littlepress_foundation.authoring",
    "littlepress_foundation.generator",
    "compile_authoring_document",
    "WidgetLpmlFrontend",
    "<ui-surface",
    "Repair the widget",
)


def check(wheel: Path, forbidden_paths: tuple[str, ...]) -> None:
    with ZipFile(wheel) as archive:
        names = archive.namelist()
        leaked_paths = [name for name in names if any(item in name for item in forbidden_paths)]
        if leaked_paths:
            raise SystemExit(f"{wheel.name} contains forbidden modules: {leaked_paths}")
        for name in names:
            if not (name.endswith((".py", ".md", ".txt", ".json")) or name.endswith("/METADATA")):
                continue
            text = archive.read(name).decode("utf-8", errors="replace")
            leaked = [item for item in FORBIDDEN_TEXT if item in text]
            if leaked:
                raise SystemExit(
                    f"{wheel.name}:{name} contains compiler implementation text: {leaked}"
                )


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: check-contract-wheel-boundary.py FOUNDATION_WHEEL SDK_WHEEL")
    check(Path(sys.argv[1]), FORBIDDEN_FOUNDATION_PATHS)
    check(Path(sys.argv[2]), FORBIDDEN_INTEGRATIONS_PATHS)


if __name__ == "__main__":
    main()
