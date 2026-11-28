"""Keep every copy of the catalog reference equal to the Foundation source.

An artifact names its catalog as `{id, version}`. Foundation owns both values; the
Python constants, the generated Web index and the two mobile SDKs each hold a copy, and the
SDKs refuse a bundle whose version differs. Changing one copy without the others fails here
instead of on a phone.

Read as text: this suite cannot import Atlas, and no
renderer is importable from Python.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
EXPORTED = REPO_ROOT / "ui-foundation/surface/contracts/catalog/catalog.json"


def exported() -> dict[str, str]:
    catalog = json.loads(EXPORTED.read_text(encoding="utf-8"))["catalog"]
    return {"id": catalog["a2uiCatalogId"], "version": catalog["a2uiCatalogVersion"]}


def declared(relative: str, pattern: str) -> str:
    path = REPO_ROOT / relative
    match = re.search(pattern, path.read_text(encoding="utf-8"), re.MULTILINE)
    assert match is not None, f"{relative} no longer declares {pattern!r}"
    return match.group(1)


def _json_catalog_ids(value: Any, *, location: str = "$") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(value, dict):
        for key, child in value.items():
            child_location = f"{location}.{key}"
            if key in {"catalogId", "catalog_id"} and isinstance(child, str):
                found.append((child_location, child))
            if key == "catalog" and isinstance(child, dict) and isinstance(child.get("id"), str):
                found.append((f"{child_location}.id", child["id"]))
            found.extend(_json_catalog_ids(child, location=child_location))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            found.extend(_json_catalog_ids(child, location=f"{location}[{index}]"))
    return found


def catalog_ids(path: Path) -> list[tuple[str, str]]:
    if path.suffix == ".json":
        return _json_catalog_ids(json.loads(path.read_text(encoding="utf-8")))
    text = path.read_text(encoding="utf-8")
    return [
        (f"line {text.count(chr(10), 0, match.start()) + 1}", match.group(1))
        for match in re.finditer(r'\b(?:catalogId|catalog_id)\s*:\s*["\']([^"\']+)["\']', text)
    ]


def test_the_exported_reference_is_littlepress_ai_and_semver() -> None:
    reference = exported()
    assert reference["id"].startswith("https://littlepress.ai/"), reference["id"]
    assert re.fullmatch(r"\d+\.\d+\.\d+", reference["version"]), reference["version"]


@pytest.mark.parametrize(
    ("relative", "pattern"),
    [
        (
            "ui-foundation/surface/contracts/catalog/generated/component-definitions.json",
            r'"a2uiCatalogVersion": "([^"]+)"',
        ),
        (
            "ui-foundation/surface/python/src/littlepress_foundation/catalog/a2ui_catalog.py",
            r'^LITTLEPRESS_CATALOG_VERSION = "([^"]+)"',
        ),
        (
            "ui-foundation/surface/typescript/packages/renderer-web/src/core/catalog/catalog-index.generated.ts",
            r'^export const rendererCatalogVersion = "([^"]+)";',
        ),
        (
            "ui-foundation/android/sdk-runtime/src/commonMain/kotlin/ai/littlepress/sdk/runtime/StaticSurface.kt",
            r'const val CATALOG_VERSION = "([^"]+)"',
        ),
        (
            "ui-foundation/ios/LittlePressSDK/Sources/LittlePressSurfaceSpec/Public/StaticSurface.swift",
            r'static let catalogVersion = "([^"]+)"',
        ),
    ],
)
def test_every_copy_of_the_version_matches_the_export(relative: str, pattern: str) -> None:
    assert declared(relative, pattern) == exported()["version"]


@pytest.mark.parametrize(
    ("relative", "pattern"),
    [
        (
            "ui-foundation/surface/python/src/littlepress_foundation/catalog/a2ui_catalog.py",
            r'^LITTLEPRESS_CATALOG_ID = "([^"]+)"',
        ),
        (
            "ui-foundation/surface/typescript/packages/renderer-web/src/core/catalog/catalog-index.generated.ts",
            r'^export const rendererCatalogId = "([^"]+)";',
        ),
    ],
)
def test_every_copy_of_the_id_matches_the_export(relative: str, pattern: str) -> None:
    assert declared(relative, pattern) == exported()["id"]


def test_shipped_presets_fixtures_and_website_use_the_foundation_catalog_id() -> None:
    roots = [
        REPO_ROOT / "website/components/home/surface.ts",
        REPO_ROOT / "generation/tests/fixtures/a2ui",
        REPO_ROOT / "playground/fixtures",
        REPO_ROOT / "playground/web/public/presets",
        REPO_ROOT / "ui-foundation/android/demo-app/src/main/assets/presets",
        REPO_ROOT / "ui-foundation/ios/DemoApp/Resources/presets",
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/presets",
    ]
    found: list[tuple[str, str, str]] = []
    for root in roots:
        paths = [root] if root.is_file() else sorted(root.rglob("*"))
        for path in paths:
            if not path.is_file():
                continue
            found.extend(
                (path.relative_to(REPO_ROOT).as_posix(), location, value)
                for location, value in catalog_ids(path)
            )
    assert found
    assert [item for item in found if item[2] != exported()["id"]] == []


def test_catalog_field_scan_does_not_ignore_another_domain(tmp_path: Path) -> None:
    website_fixture = tmp_path / "surface.ts"
    website_fixture.write_text(
        'const surface = { createSurface: { catalogId: "https://wrong.example/catalog.json" } };\n',
        encoding="utf-8",
    )
    assert catalog_ids(website_fixture) == [
        ("line 1", "https://wrong.example/catalog.json")
    ]
