"""Read-only endpoints a partner needs before their first generation.

A partner cannot send anything until they know which catalog id to name, which themes it may
use and which models this deployment offers. None of these produce work, so all three are
plain reads behind the credential.
"""

from __future__ import annotations

from fastapi import APIRouter, Request

from littlepress_generation import installed_catalogs, installed_themes

from littlepress_api.platform.models import (
    CatalogListResponse,
    CatalogSummary,
    ModelListResponse,
    ThemeListResponse,
    ThemeSummary,
)
from littlepress_api.api.auth import AUTHENTICATED, CallerPrincipal
from littlepress_api.api.errors import error_response
from littlepress_api.runs.store import Principal


router = APIRouter(
    tags=["platform"],
    responses={
        401: error_response("Bearer token missing or wrong."),
        422: error_response("The request does not match the contract; see `error.details`."),
    },
)


def _entitled(principal: Principal, catalog_id: str) -> bool:
    """An empty allowlist means the project may use every installed catalog."""
    return not principal.allowed_catalogs or catalog_id in principal.allowed_catalogs


@router.get(
    "/catalogs",
    response_model=CatalogListResponse,
    summary="List the catalogs this project may render",
)
async def list_catalogs(
    principal: Principal = CallerPrincipal,
) -> CatalogListResponse:
    catalogs = [
        CatalogSummary(
            id=catalog.id,
            version=catalog.version,
            protocol=catalog.protocol,
            protocol_version=catalog.protocol_version,
            component_count=catalog.component_count,
            components=list(catalog.components),
        )
        for catalog in installed_catalogs()
        if _entitled(principal, catalog.id)
    ]
    return CatalogListResponse(catalogs=catalogs)


@router.get(
    "/themes",
    response_model=ThemeListResponse,
    summary="List the themes this project may use",
    # Themes are not entitlement-filtered today, so this needs the guard but not the identity.
    dependencies=AUTHENTICATED,
)
async def list_themes() -> ThemeListResponse:
    themes = [
        ThemeSummary(id=theme.id, version=theme.version, is_default=theme.is_default)
        for theme in installed_themes()
    ]
    default = next((theme.id for theme in themes if theme.is_default), None)
    return ThemeListResponse(themes=themes, default_theme=default)


@router.get(
    "/models",
    response_model=ModelListResponse,
    summary="List the models this deployment can use",
    dependencies=AUTHENTICATED,
)
async def list_models(request: Request) -> ModelListResponse:
    return ModelListResponse.model_validate(request.app.state.models)


__all__ = ["router"]
