"""Compile a whole answer into a surface (the first whole-answer endpoint).

The Host sends the answer its own model has written so far, again and again as it grows,
and finally once with ``done``. The answer is Markdown, or LP-MDX (Markdown with component
tags) when ``format`` says so; where an LP-MDX tag falls back to text, the artifact's
``diagnostics`` say so for the Host's logs, and the compiled programs of its script blocks come
back in ``scripts`` for the Host to keep with the answer (each block is checked by the Aegis UI
checker in a child process). Each call compiles from scratch and returns a complete
``SurfaceArtifact``: no model is called, no run is created and nothing is stored, so a retry
is simply the same request again. ``run_id`` in the response only correlates logs.

``GET /authoring-guide`` returns the LP-MDX authoring guide for the system prompt of the Host's
model: the same text on every call, rendered from the compiler's own list of tags and attributes.
"""

from __future__ import annotations

import asyncio
import logging

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from littlepress_contracts.contracts import AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import (
    AnswerRequestRejected,
    authoring_guide,
    authoring_guide_sha256,
    compile_answer_artifact,
)

from littlepress_api.api.auth import CallerPrincipal
from littlepress_api.platform.metrics import ANSWER_DIAGNOSTIC_CODES, clamp
from littlepress_api.api.errors import error_response, refusal
from littlepress_api.api.input_budget import WidgetInputBudgetRoute
from littlepress_api.runs.store import Principal

_log = logging.getLogger(__name__)

router = APIRouter(
    prefix="/answers",
    # The same 1 MiB request budget as a Widget, checked after the credential.
    route_class=WidgetInputBudgetRoute,
    tags=["answers"],
    responses={
        401: error_response("Bearer token missing or wrong."),
        422: error_response("The request does not match the contract; see `error.details`."),
    },
)


@router.post(
    "/compile",
    response_model=SurfaceArtifact,
    response_model_exclude_none=True,
    summary="Compile the answer written so far (Markdown or LP-MDX) into one surface",
)
async def compile_answer(
    body: AnswerCompileRequest, request: Request, principal: Principal = CallerPrincipal) -> dict[str, object]:
    try:
        # Compiling is CPU work of up to 200 KiB of Markdown; in a worker thread it does not
        # hold the event loop, so other requests and open streams keep moving meanwhile.
        artifact = await asyncio.to_thread(compile_answer_artifact, body)
    except AnswerRequestRejected as exc:
        path = exc.path or "/widget"
        raise refusal(422, exc.code, str(exc), path=path) from exc
    metrics = getattr(request.app.state, "metrics", None)
    if metrics is not None and body.done:
        # Closed sets only: the format enum and the diagnostic codes.
        metrics.answer_compiles.inc(clamp(body.format, ("markdown", "lp-mdx")))
        for note in artifact.get("diagnostics") or []:
            metrics.answer_diagnostics.inc(clamp(note.get("code"), ANSWER_DIAGNOSTIC_CODES))
    # Usage is logged per call; no model is called.
    _log.info(
        "answer compiled",
        extra={
            "project_id": principal.project_id,
            "surface_id": body.surface_id,
            "revision": body.revision,
            "done": body.done,
            "format": body.format,
            "answer_bytes": len(body.answer.encode("utf-8")),
            "diagnostics": len(artifact.get("diagnostics") or []),
            "scripts": len(artifact.get("scripts") or []),
        },
    )
    return artifact


class AuthoringGuide(BaseModel):
    """What a model reads before it writes an LP-MDX answer."""

    model_config = ConfigDict(extra="forbid")

    format: Literal["lp-mdx"] = Field(description="The answer format the guide teaches.")
    guide: str = Field(
        description=(
            "The guide as Markdown, for the system prompt of the model that writes the answer. It "
            "names no action and no data key: append your own section with the actions and the "
            "keys of `data` this answer may use (the SDKs build it)."
        )
    )
    sha256: str = Field(description="SHA-256 of `guide` in UTF-8; it changes only when the guide does.")


@router.get(
    "/authoring-guide",
    response_model=AuthoringGuide,
    summary="Read the LP-MDX authoring guide for the model that writes the answer",
)
async def get_authoring_guide(principal: Principal = CallerPrincipal) -> AuthoringGuide:
    # The same text for every caller and every call: rendered once from the compiler's tag list.
    return AuthoringGuide(format="lp-mdx", guide=authoring_guide(), sha256=authoring_guide_sha256())
