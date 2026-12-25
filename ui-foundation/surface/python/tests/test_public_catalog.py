from __future__ import annotations

from collections.abc import Callable
from copy import deepcopy
import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from littlepress_contracts.catalog import (
    LITTLEPRESS_CATALOG_ID,
    LITTLEPRESS_CATALOG_VERSION,
    catalog_component_names,
    catalog_core_icon_names,
    catalog_icon_names,
    catalog_schema,
    component_archetypes,
    scrollable_component_names,
    semantic_component_names,
    style_pack_choices,
)


FOUNDATION_ROOT = Path(__file__).resolve().parents[2]
CANONICAL = FOUNDATION_ROOT / "contracts/catalog/generated/littlepress-atlas-catalog.json"
PACKAGED = FOUNDATION_ROOT / "python/src/littlepress_contracts/catalog/littlepress-atlas-catalog.json"


@pytest.fixture(scope="module")
def catalog_exporter() -> ModuleType:
    script = FOUNDATION_ROOT / "scripts/export-catalog.py"
    spec = importlib.util.spec_from_file_location("foundation_catalog_exporter", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    manifest, definitions = module.load_component_sources()
    setattr(module, "_SOURCE_MANIFEST", manifest)
    setattr(module, "_SOURCE_DEFINITIONS", definitions)
    setattr(
        module,
        "_DEFINITIONS_EXPORT",
        module.build_definitions_export(manifest, definitions),
    )
    return module


def _entry(contract: object | None) -> dict[str, object]:
    entry: dict[str, object] = {
        "a2uiComponent": "ExampleCard_Default",
        "atlasId": "A-TEST",
        "id": "ExampleCard.Default",
        "family": "ExampleCard",
        "variant": "Default",
        "role": "card",
        "cluster": "test",
        "layer": "semantic",
        "archetype": "card_group",
        "roleKey": "example",
    }
    if contract is not None:
        entry["contract"] = contract
    return entry


def _contract(exporter: ModuleType) -> dict[str, object]:
    return {
        "properties": {
            "leadingIcon": {
                exporter.ATLAS_CONTRACT_REF_KEY: exporter.ATLAS_ICON_CONTRACT_REF
            },
            "title": exporter._ref("DynamicString"),
            "items": exporter._ref("DynamicValue"),
        },
        "required": ["component", "title"],
        "dataShapes": {"items": {"type": "array", "items": {"type": "string"}}},
    }


def test_packaged_wire_catalog_matches_the_foundation_export() -> None:
    assert PACKAGED.read_bytes() == CANONICAL.read_bytes()
    catalog = catalog_schema()
    assert catalog["catalogId"] == LITTLEPRESS_CATALOG_ID
    assert LITTLEPRESS_CATALOG_VERSION == "1.0.0"
    assert len(catalog_component_names()) == 72
    assert len(semantic_component_names()) == 29
    assert len(component_archetypes()) == 69
    assert scrollable_component_names() == frozenset(
        {"LPPager_Default", "MediaGallery_MediaGallery"}
    )


def test_the_wire_catalog_marks_exactly_the_deprecated_definitions(
    catalog_exporter: ModuleType,
) -> None:
    _, definitions = catalog_exporter.load_component_sources()
    expected = {
        catalog_exporter._wire_identity(definition)[0]
        for definition in definitions
        if definition.get("deprecated") is True
    }
    assert {"LPActionRow_Default", "PullQuote_PullQuote"} <= expected
    assert expected == {
        name
        for name, schema in catalog_schema()["components"].items()
        if schema.get("deprecated") is True
    }


def test_foundation_packages_runtime_icons_and_style_packs() -> None:
    assert len(catalog_icon_names()) == 1_778
    assert len(catalog_core_icon_names()) == 60
    assert style_pack_choices() == ["editorial", "m3", "minimal", "neutral", "system"]


def test_every_semantic_component_has_a_valid_source_contract(
    catalog_exporter: ModuleType,
) -> None:
    components = catalog_exporter.atlas_export()["components"]
    semantic = [entry for entry in components if entry.get("roleKey") != "foundation"]

    assert len(semantic) == 29
    for entry in semantic:
        catalog_exporter._component_contract(entry)


def test_component_schema_expands_the_controlled_icon_reference(
    catalog_exporter: ModuleType, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(catalog_exporter, "atlas_icon_names", lambda: ("activity", "airplay"))

    definition = catalog_exporter._component_schema(
        _entry(_contract(catalog_exporter))
    )

    assert definition["required"] == ["component", "title"]
    assert definition["properties"]["title"] == catalog_exporter._ref("DynamicString")
    assert definition["properties"]["leadingIcon"] == {
        "oneOf": [
            {"type": "string", "enum": ["activity", "airplay"]},
            catalog_exporter._ref("DataBinding"),
        ]
    }
    assert definition["metadata"]["extensions"]["littlepress"]["dataShapes"] == {
        "items": {"type": "array", "items": {"type": "string"}}
    }


def test_component_schema_rejects_a_missing_contract(catalog_exporter: ModuleType) -> None:
    with pytest.raises(ValueError, match="ExampleCard_Default.*missing contract"):
        catalog_exporter._component_schema(_entry(None))


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (
            lambda contract: contract.pop("dataShapes"),
            "invalid contract fields: missing dataShapes",
        ),
        (
            lambda contract: contract["properties"].update({"component": {"type": "string"}}),
            "must not redefine reserved properties: component",
        ),
        (
            lambda contract: contract["required"].append("missing"),
            "requires unknown properties: missing",
        ),
        (
            lambda contract: contract["dataShapes"].update({"missing": {"type": "string"}}),
            "declares dataShapes for unknown property 'missing'",
        ),
        (
            lambda contract: contract["properties"].update(
                {"badIcon": {"$littlepressAtlasRef": "uncontrolledIconSource"}}
            ),
            "unknown contract reference 'uncontrolledIconSource'",
        ),
    ],
)
def test_component_contract_rejects_invalid_source_data(
    catalog_exporter: ModuleType,
    mutate: Callable[[dict[str, Any]], object],
    message: str,
) -> None:
    contract = deepcopy(_contract(catalog_exporter))
    mutate(contract)

    with pytest.raises(ValueError, match=message):
        catalog_exporter._component_schema(_entry(contract))
