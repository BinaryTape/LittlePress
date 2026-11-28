"""The offline provider: present so a deployment with no key still resolves.

It authors nothing. Workflows that can run without a model build their artifact
themselves -- the Chat Widget does this in ``widget_surface.workflow`` -- and reach
the provider only when they actually need a model, at which point the absence of one
has to be an explicit failure rather than a silent placeholder card.
"""

from __future__ import annotations

from littlepress_generation.providers.model_client import (
    ProviderTextResult,
    SurfaceAuthoringClient,
)


class DeterministicSurfaceAuthoringClient(SurfaceAuthoringClient):
    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        raise NotImplementedError("Deterministic workflows build typed artifacts directly.")
