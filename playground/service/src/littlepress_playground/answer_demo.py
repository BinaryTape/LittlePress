"""The whole-answer demo: the Playground plays the Host of a chat app.

The page sends a Markdown or LP-MDX answer, as if a model had written it. This service feeds it
to the Python SDK's ``AnswerStream`` a few characters at a time, at a model's pace, and streams
to the page what a Host sends the app that draws the answer: the first artifact (and any artifact
carrying a newly compiled script-block program) as a ``snapshot``, then only ``update`` events
(each a ``SurfaceUpdate``). The page applies them with the Web renderer's ``createSurfaceStream``.
It also relays Cloud's LP-MDX authoring guide so the page never duplicates it. Compiling calls no
model, so nothing here costs a generation.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
import hashlib
import json
import logging
from typing import Any
import uuid

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from starlette.responses import JSONResponse, Response, StreamingResponse

from littlepress_foundation.contracts.generation import (
    MAX_ANSWER_ACTIONS,
    MAX_ANSWER_BYTES,
    MAX_ANSWER_REQUEST_BYTES,
    AnswerAction,
    AnswerFormat,
    json_byte_size,
    validate_input_json,
)
from littlepress_integrations import (
    AnswerStream,
    CloudAnswerCompiler,
    CloudHttpError,
    CloudProtocolError,
    HttpTransport,
)

from littlepress_playground.cloud_generation import (
    CloudRelayConfig,
    CloudRelayConfigurationError,
)
from littlepress_playground.sse import SSE_HEADERS, sse_event

ANSWER_DEMO_PATH = "/api/service/answers/stream"
ANSWER_GUIDE_PATH = "/api/service/answers/authoring-guide"
#: A model's pace: this many characters every step, about 150 a second.
CHARACTERS_PER_STEP = 6
STEP_SECONDS = 0.04

logger = logging.getLogger(__name__)


class AnswerDemoRequest(BaseModel):
    """The answer to play, its authoring format, optional Host context, and the page's language."""

    model_config = ConfigDict(extra="forbid")

    answer: str = Field(min_length=1)
    locale: str = Field(min_length=2, max_length=32)
    format: AnswerFormat = "markdown"
    actions: list[AnswerAction] | None = Field(default=None, max_length=MAX_ANSWER_ACTIONS)
    data: dict[str, Any] | None = None

    @field_validator("answer")
    @classmethod
    def answer_budget(cls, value: str) -> str:
        if len(value.encode("utf-8")) > MAX_ANSWER_BYTES:
            raise ValueError("The answer exceeds 200 KiB of UTF-8.")
        return value

    @field_validator("data")
    @classmethod
    def json_data(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is not None:
            validate_input_json(value)
        return value

    @field_validator("actions")
    @classmethod
    def unique_actions(cls, value: list[AnswerAction] | None) -> list[AnswerAction] | None:
        names = [action.name for action in value or []]
        if len(names) != len(set(names)):
            raise ValueError("Action names must be unique.")
        return value

    @model_validator(mode="after")
    def request_budget(self) -> AnswerDemoRequest:
        if (
            json_byte_size(self.model_dump(mode="json", exclude_none=True))
            > MAX_ANSWER_REQUEST_BYTES
        ):
            raise ValueError("The request exceeds 1 MiB of JSON.")
        return self


def _failure(error: Exception) -> str:
    """A sentence for the page: Cloud's own when it refused the answer, else a plain one."""
    unavailable = "The answer service is unavailable right now. Try again later."
    if isinstance(error, CloudHttpError):
        if error.status == 401:
            logger.error("The API rejected the Playground token (HTTP 401) for an answer.")
            return unavailable
        if error.status == 422 and error.error is not None:
            return error.error.message
        return unavailable
    if isinstance(error, CloudProtocolError):
        return unavailable
    return "The answer could not be compiled."


def create_answer_demo_router(
    config: CloudRelayConfig | None = None,
    *,
    transport: HttpTransport | None = None,
    characters_per_step: int = CHARACTERS_PER_STEP,
    step_seconds: float = STEP_SECONDS,
    token: Callable[[], str] | None = None,
) -> APIRouter:
    relay_config = config or CloudRelayConfig.from_environment()
    router = APIRouter()

    @router.get(ANSWER_GUIDE_PATH)
    async def authoring_guide() -> Response:
        try:
            base_url, api_token, _engine = relay_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {"code": "configuration", "message": str(exc), "retryable": False}
                },
            )
        compiler = CloudAnswerCompiler(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
        )
        try:
            guide = await compiler.get_authoring_guide()
        except Exception as exc:
            logger.warning("Authoring guide fetch failed: %s", type(exc).__name__)
            return JSONResponse(
                status_code=502,
                content={
                    "error": {
                        "code": "upstream",
                        "message": _failure(exc),
                        "retryable": True,
                    }
                },
            )
        payload = {
            "format": "lp-mdx",
            "guide": guide,
            "sha256": hashlib.sha256(guide.encode("utf-8")).hexdigest(),
        }
        return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})

    @router.post(ANSWER_DEMO_PATH)
    async def stream_answer(body: AnswerDemoRequest) -> Response:
        try:
            base_url, api_token, _engine = relay_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {"code": "configuration", "message": str(exc), "retryable": False}
                },
            )
        compiler = CloudAnswerCompiler(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
        )
        stream = AnswerStream(
            compiler=compiler,
            surface_id=f"answer_{uuid.uuid4().hex}",
            locale=body.locale,
            format=body.format,
            actions=body.actions,
            data=body.data,
        )
        queue: asyncio.Queue[str | None] = asyncio.Queue()
        stream.on_snapshot(
            lambda artifact: queue.put_nowait(
                sse_event("snapshot", artifact.model_dump_json(exclude_none=True))
            )
        )
        stream.on_update(
            lambda update: queue.put_nowait(sse_event("update", update.model_dump_json()))
        )

        async def write() -> None:
            # The model writes; the SDK decides when to compile.
            try:
                for start in range(0, len(body.answer), characters_per_step):
                    stream.append(body.answer[start : start + characters_per_step])
                    await asyncio.sleep(step_seconds)
                final = await stream.finish()
                queue.put_nowait(sse_event("done", json.dumps({"revision": final.revision})))
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # The page shows one sentence; the log keeps the type.
                logger.warning("Answer demo stopped: %s", type(exc).__name__)
                queue.put_nowait(sse_event("error", json.dumps({"message": _failure(exc)})))
            finally:
                queue.put_nowait(None)

        async def events() -> AsyncIterator[str]:
            writer = asyncio.create_task(write())
            try:
                while (item := await queue.get()) is not None:
                    yield item
            finally:
                # The page left or the answer ended: no more compiles and no more callbacks.
                stream.cancel()
                writer.cancel()

        return StreamingResponse(events(), media_type="text/event-stream", headers=SSE_HEADERS)

    return router


__all__ = [
    "ANSWER_DEMO_PATH",
    "ANSWER_GUIDE_PATH",
    "AnswerDemoRequest",
    "create_answer_demo_router",
]
