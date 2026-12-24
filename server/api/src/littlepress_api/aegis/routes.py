"""`POST /internal/aegis-programs`: have the configured model write one Aegis program.

Mounted only with `LITTLEPRESS_AEGIS_PROGRAMS_ENABLED=true`, behind the shared token, and never in
the published contract: the Playground's Aegis Live is its one caller. Nothing is kept here. The
conversation, the versions of a program and the values set on it belong to the caller, which sends
what a change starts from.

The answer is an SSE stream: `progress` as each step begins, then one `program` or one `failed`.
Closing the connection stops the work.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import asdict
import json
import logging
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from littlepress_api.api.auth import AUTHENTICATED
from littlepress_generation import AegisProgramError, AegisProgramRequest, AegisProgramWriter

_log = logging.getLogger(__name__)

#: A comment this often keeps the connection open while the model thinks.
KEEP_ALIVE_SECONDS = 15.0


class _Base(BaseModel):
    model_config = ConfigDict(extra="forbid")

    spec: dict[str, Any]
    #: As large as the checker reads (`UI_SOURCE_BYTES`).
    source: str = Field(min_length=1, max_length=262_144)
    scene_scripts: bool = False


class _ProgramRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: str = Field(min_length=1, max_length=20_000)
    context: str = Field(default="", max_length=100_000)
    language: str | None = Field(default=None, max_length=20)
    words: str = Field(default="", max_length=20_000)
    base: _Base | None = None
    values: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    addendum: str = Field(default="", max_length=100_000)
    checks: dict[str, Any] = Field(default_factory=dict)
    scene_scripts: bool = False
    reasoning_effort: str | None = Field(default=None, max_length=40)


router = APIRouter(prefix="/internal/aegis-programs", include_in_schema=False, dependencies=AUTHENTICATED)


@router.post("")
async def write_program(body: _ProgramRequest, request: Request) -> StreamingResponse:
    writer: AegisProgramWriter = request.app.state.aegis_programs
    asked = AegisProgramRequest(**body.model_dump())
    return StreamingResponse(_events(writer, asked), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


async def _events(writer: AegisProgramWriter, asked: AegisProgramRequest) -> AsyncIterator[str]:
    queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue()

    def progress(step: str, ms: int, output_tokens: int) -> None:
        queue.put_nowait(("progress", {"step": step, "ms": ms, "output_tokens": output_tokens}))

    async def write() -> None:
        try:
            last = ("program", asdict(await writer.write(asked, progress)))
        except AegisProgramError as error:
            last = ("failed", {"reason": str(error), "timing": error.timing})
        except Exception:  # the caller must hear that there is no program
            _log.exception("aegis program failed")
            last = ("failed", {"reason": "the generation service failed", "timing": []})
        queue.put_nowait(last)

    task = asyncio.create_task(write())
    try:
        name = "progress"
        while name == "progress":
            try:
                name, data = await asyncio.wait_for(queue.get(), KEEP_ALIVE_SECONDS)
            except TimeoutError:
                yield ": keep-alive\n\n"
                continue
            yield f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


__all__ = ["router"]
