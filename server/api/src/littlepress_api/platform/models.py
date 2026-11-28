"""Platform catalog, theme, model discovery, and health response models."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class CatalogSummary(BaseModel):
    """One catalog, named exactly as `GenerateRequest.render_target.catalog` must name it."""

    id: str
    version: str
    protocol: str
    protocol_version: str
    component_count: int
    components: list[str]


class CatalogListResponse(BaseModel):
    catalogs: list[CatalogSummary]


class ThemeSummary(BaseModel):
    id: str
    version: str
    is_default: bool


class ThemeListResponse(BaseModel):
    themes: list[ThemeSummary]
    default_theme: str | None = None


class ModelSummary(BaseModel):
    """Public model metadata. Connection settings and reasoning stay private."""

    id: str
    provider: str
    model: str


class ModelDefaults(BaseModel):
    widget: str | None = None
    report: str | None = None


class ModelListResponse(BaseModel):
    models: list[ModelSummary]
    defaults: ModelDefaults


class HealthResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    status: Literal["ok", "degraded"]
    service: Literal["cloud-platform"] = "cloud-platform"
    workflow_version: str
    model_count: int = Field(ge=0)
    defaults: ModelDefaults


__all__ = [
    "CatalogListResponse",
    "CatalogSummary",
    "HealthResponse",
    "ModelDefaults",
    "ModelListResponse",
    "ModelSummary",
    "ThemeListResponse",
    "ThemeSummary",
]
