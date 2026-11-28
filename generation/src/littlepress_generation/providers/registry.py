from __future__ import annotations

from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers.chat_completions import ChatCompletionsSurfaceAuthoringClient
from littlepress_generation.providers.deterministic import DeterministicSurfaceAuthoringClient
from littlepress_generation.providers.model_client import SurfaceAuthoringClient


def build_surface_authoring_client(settings: InferenceSettings) -> SurfaceAuthoringClient:
    if settings.base_url is None or settings.model is None:
        return DeterministicSurfaceAuthoringClient()
    return ChatCompletionsSurfaceAuthoringClient(
        provider="chat_completions",
        label="Chat Completions",
        model=settings.model,
        base_url=settings.base_url,
        timeout_seconds=settings.timeout_seconds,
        max_output_tokens=settings.max_output_tokens,
        api_key=settings.api_key.get_secret_value() if settings.api_key else None,
        payload_extras=(
            {"reasoning_effort": settings.reasoning_effort}
            if settings.reasoning_effort is not None else None
        ),
    )
