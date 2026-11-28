from fastapi import APIRouter, Request

from littlepress_api.platform.models import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    """Liveness and readiness in one.

    The service keeps its runs in its own memory and needs nothing else to answer, so it is
    ready as soon as it answers. This is the only route that needs no credential.
    """
    # This docstring is published in the exported OpenAPI document, so it stays short and
    # partner-facing. What a reader of the code needs and a partner does not: the model count
    # and defaults let an operator check configuration without spending anything. They never
    # expose a key, address or per-product reasoning setting.
    settings = request.app.state.settings
    models = request.app.state.models
    return HealthResponse(
        status="ok",
        workflow_version=settings.workflow_version,
        model_count=len(models.models),
        defaults=models.defaults,
    )
