from __future__ import annotations

from pathlib import Path


from littlepress_foundation.catalog import (
    BASE_CATALOG_ID,
    base_catalog_manifest,
)


FOUNDATION_ROOT = Path(__file__).resolve().parents[2]
CANONICAL_CATALOG = FOUNDATION_ROOT / "contracts/catalog/base-catalog.json"
PACKAGED_CATALOG = (
    FOUNDATION_ROOT
    / "python/src/littlepress_foundation/catalog/base-catalog.json"
)


def test_packaged_base_catalog_matches_the_canonical_manifest() -> None:
    assert PACKAGED_CATALOG.read_bytes() == CANONICAL_CATALOG.read_bytes()
    manifest = base_catalog_manifest()

    assert manifest.catalog.id == BASE_CATALOG_ID
    assert len(manifest.components) == 43
    assert len({component.wire_name for component in manifest.components}) == 43
    assert all(component.wire_name.isidentifier() for component in manifest.components)
    assert {component.name for component in manifest.components} >= {
        "lp.stack",
        "lp.text",
        "lp.list-row",
        "lp.chart-elements",
        "lp.input-field",
        "lp.button",
        "lp.layout-page",
        "lp.layout-grid",
        "lp.layout-slot",
    }
    pager = next(component for component in manifest.components if component.name == "lp.pager")
    assert "scrollable-horizontal" in pager.capabilities
    assert pager.wire_name == "LPPager_Default"


def test_surface_ir_rejects_standalone_container_tap_action_and_allows_repeated_row_root() -> None:
    import pytest
    from littlepress_foundation.contracts.surface import SurfaceIR

    tap = {"functionCall": {"call": "toggleLocalFlag", "args": {"path": "/data/open"}}}
    base = {
        "contract_version": "1.0",
        "surface_id": "surface.tap-scope",
        "catalog": {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"},
        "renderer_hints": {},
        "data_model": {"data": {"open": False, "rows": [{"id": "r1"}]}},
        "authoring": {"id": "littlepress.widget-lpml", "version": "0.1"},
    }
    for standalone in (
        {"id": "c1", "component": "lp.card", "tone": "default", "padding": "standard", "children": [], "tapAction": tap},
        {"id": "c1", "component": "lp.stack", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": False, "children": [], "tapAction": tap},
    ):
        with pytest.raises(ValueError, match="repeated list row root"):
            SurfaceIR.model_validate(
                {
                    **base,
                    "components": [
                        {"id": "root", "component": "lp.stack", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": False, "children": ["c1"]},
                        standalone,
                    ],
                }
            )

    valid = SurfaceIR.model_validate(
        {
            **base,
            "components": [
                {"id": "root", "component": "lp.stack", "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start", "wrap": False, "children": {"componentId": "row", "path": "/data/rows"}},
                {"id": "row", "component": "lp.card", "tone": "default", "padding": "standard", "children": [], "tapAction": tap},
            ],
        }
    )
    assert valid.surface_id == "surface.tap-scope"
