"""Cloud answers `/v1/catalogs` and `/v1/themes` from these descriptors."""

from __future__ import annotations

from littlepress_atlas import catalog_component_names, catalog_schema
from littlepress_generation import (
    A2UI_PROTOCOL_VERSION,
    DEFAULT_THEME_ID,
    installed_catalogs,
    installed_themes,
)
from littlepress_generation.answer.markdown import ANSWER_COMPONENTS
from littlepress_generation.answer.mdx import LPMDX_COMPONENTS
from littlepress_generation.widget.compiler import GENERATED_COMPONENTS


def test_installed_catalog_names_itself_the_way_a_request_must() -> None:
    catalogs = installed_catalogs()
    assert catalogs, "a deployment with no renderable catalog cannot serve anyone"
    catalog = catalogs[0]
    assert catalog.id.startswith("https://"), catalog.id
    assert catalog.version
    assert catalog.protocol == "a2ui"
    assert catalog.protocol_version == A2UI_PROTOCOL_VERSION
    assert catalog.component_count == len(catalog.components)
    assert catalog.component_count > 0
    assert list(catalog.components) == sorted(catalog.components)


def test_the_catalog_lists_exactly_what_generation_can_emit() -> None:
    # Partners are promised every listed component forever, so the list is what the
    # compilers can produce: 21 Foundation tags, 3 semantic blocks, 7 chart components and
    # the loading placeholder from Widget and Report, and the 7 answer blocks a whole
    # answer adds. Atlas keeps the rest of its catalog without promising it.
    catalog = installed_catalogs()[0]
    assert set(catalog.components) == GENERATED_COMPONENTS | ANSWER_COMPONENTS
    assert catalog.component_count == 39
    assert GENERATED_COMPONENTS < set(catalog_component_names())


def test_no_compiler_emits_a_deprecated_component() -> None:
    # LP-MDX counts too: it emits components that `/v1/catalogs` does not list.
    deprecated = {
        name
        for name, schema in catalog_schema()["components"].items()
        if schema.get("deprecated") is True
    }
    assert deprecated
    emitted = GENERATED_COMPONENTS | ANSWER_COMPONENTS | LPMDX_COMPONENTS
    assert not deprecated & emitted


def test_installed_themes_put_the_default_first() -> None:
    themes = installed_themes()
    assert themes
    assert themes[0].id == DEFAULT_THEME_ID
    assert themes[0].is_default
    assert sum(1 for theme in themes if theme.is_default) == 1
    assert all(theme.version for theme in themes)


def test_descriptors_are_immutable_so_a_caller_cannot_edit_the_catalog() -> None:
    catalog = installed_catalogs()[0]
    try:
        catalog.id = "https://example.test/other"  # type: ignore[misc]
    except (AttributeError, TypeError):
        return
    raise AssertionError("catalog descriptors must be frozen")
