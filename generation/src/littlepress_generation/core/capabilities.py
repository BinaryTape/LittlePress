"""What the installed generation stack can render, as plain data.

Cloud has to answer "which catalog id do I put in a request" and "which themes may this
project use" before a partner can send anything. Those facts live in Atlas, which Cloud
does not depend on, so they are exposed here as descriptors instead: the boundary stays
`cloud -> generation-core`, and no caller needs Atlas types to read them.

Everything here is read-only and derived from the installed packages, not from a database.
Entitlement, defaults and pricing are the caller's business.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache

from littlepress_foundation.catalog import (
    LITTLEPRESS_CATALOG_ID,
    catalog_component_names,
    style_pack_choices,
)

from littlepress_generation.surface.versions import CATALOG_VERSION, STYLE_PACK_VERSION
from littlepress_generation.answer.markdown import ANSWER_COMPONENTS
from littlepress_generation.widget.compiler import GENERATED_COMPONENTS


DEFAULT_THEME_ID = "neutral"
A2UI_PROTOCOL_VERSION = "1.0"


@dataclass(frozen=True, slots=True)
class CatalogDescriptor:
    """One renderable catalog, named exactly as a `GenerateRequest` must name it."""

    id: str
    version: str
    protocol: str
    protocol_version: str
    components: tuple[str, ...] = field(default=())

    @property
    def component_count(self) -> int:
        return len(self.components)


@dataclass(frozen=True, slots=True)
class ThemeDescriptor:
    """One style pack the compiler can resolve."""

    id: str
    version: str
    is_default: bool


@lru_cache(maxsize=1)
def installed_catalogs() -> tuple[CatalogDescriptor, ...]:
    """Return every catalog this deployment can compile against.

    `components` lists what generation and the answer compiler can emit, not every component
    the catalog defines: the list is a promise to partners (components are only ever added),
    and Atlas keeps components no Widget, Report or answer reaches.
    """
    emitted = GENERATED_COMPONENTS | ANSWER_COMPONENTS
    unknown = emitted - set(catalog_component_names())
    if unknown:
        raise RuntimeError(f"The compiler emits components the catalog lacks: {sorted(unknown)}")
    return (
        CatalogDescriptor(
            id=LITTLEPRESS_CATALOG_ID,
            version=CATALOG_VERSION,
            protocol="a2ui",
            protocol_version=A2UI_PROTOCOL_VERSION,
            components=tuple(sorted(emitted)),
        ),
    )


@lru_cache(maxsize=1)
def installed_themes() -> tuple[ThemeDescriptor, ...]:
    """Return every style pack this deployment can resolve, default first."""
    choices = sorted(style_pack_choices())
    return tuple(
        ThemeDescriptor(id=name, version=STYLE_PACK_VERSION, is_default=name == DEFAULT_THEME_ID)
        for name in sorted(choices, key=lambda name: (name != DEFAULT_THEME_ID, name))
    )


__all__ = [
    "A2UI_PROTOCOL_VERSION",
    "CatalogDescriptor",
    "DEFAULT_THEME_ID",
    "ThemeDescriptor",
    "installed_catalogs",
    "installed_themes",
]
