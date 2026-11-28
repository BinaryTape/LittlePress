from __future__ import annotations

from littlepress_atlas import atlas_export, build_catalog_schema
from littlepress_foundation.catalog import catalog_schema


def test_atlas_knowledge_copy_keeps_the_29_foundation_owned_semantic_contracts() -> None:
    entries = atlas_export()["components"]
    semantic = [entry for entry in entries if entry.get("roleKey") != "foundation"]

    assert len(semantic) == 29
    assert all(
        set(entry["contract"]) == {"properties", "required", "dataShapes"} for entry in semantic
    )


def test_atlas_no_longer_builds_a_second_wire_catalog() -> None:
    assert build_catalog_schema() == catalog_schema()


def test_the_component_type_stays_out_of_the_exported_catalog() -> None:
    components = atlas_export()["components"]
    assert components and all("componentType" not in entry for entry in components)
