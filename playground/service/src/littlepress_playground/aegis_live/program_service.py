"""Ask the generation service for one Aegis program (`POST /internal/aegis-programs`).

What the model is asked, the check and the repairs are the generation service's
(`server/README.md`, "Aegis programs"). It keeps nothing between requests, so each request carries
all a program is written from. It sends the endpoint selected there, never this process's keys.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import json
from typing import Any

import httpx
from pydantic import BaseModel, ValidationError

from littlepress_playground.local_keys import api_origin

_PATH = "/internal/aegis-programs"
#: The service sends a comment every 15 seconds while the model thinks, so a longer silence means it is gone.
_SILENCE_SECONDS = 45.0

NOT_REACHED = "the generation service cannot be reached; start it with ./scripts/dev.sh"
NOT_OFFERED = "the generation service does not write screens; it needs LITTLEPRESS_AEGIS_PROGRAMS_ENABLED=true"
REFUSED_TOKEN = "the generation service refused the token; both services need the same LITTLEPRESS_TOKEN"
STOPPED = "the generation service stopped before the screen was finished"


class ProgramError(RuntimeError):
    """There is no program; the message is for the person. `timing` is what was done until then."""

    def __init__(self, message: str, timing: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.timing = timing or []


class WrittenProgram(BaseModel):
    """`AegisProgram` of `littlepress_generation`, as the service sends it."""

    title: str
    usage: list[str]
    changes: list[str]
    inputs: list[dict[str, Any]]
    spec: dict[str, Any]
    source: str
    compiled: str
    runtime: dict[str, str] | None
    scene_scripts: bool
    timing: list[dict[str, Any]]


#: Called as each step begins, with its name and the tokens written so far.
Report = Callable[[str, int], Awaitable[None]]


class ProgramService:
    """`token` is the shared `LITTLEPRESS_TOKEN`; the address is `LITTLEPRESS_PLAYGROUND_API_BASE_URL`."""

    def __init__(self, token: Callable[[], str] | None = None, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._token = token
        self._transport = transport

    async def write(self, asked: dict[str, Any], report: Report) -> WrittenProgram:
        origin = api_origin()
        if origin is None:
            raise ProgramError(NOT_REACHED)
        headers = {"Authorization": f"Bearer {self._token() if self._token is not None else ''}", "Accept": "text/event-stream"}
        try:
            async with (
                httpx.AsyncClient(transport=self._transport, timeout=httpx.Timeout(10.0, read=_SILENCE_SECONDS),
                                  follow_redirects=False, trust_env=False) as client,
                client.stream("POST", f"{origin}{_PATH}", headers=headers, json=asked) as response,
            ):
                if response.status_code != 200:
                    raise ProgramError({401: REFUSED_TOKEN, 404: NOT_OFFERED}.get(
                        response.status_code, f"the generation service answered HTTP {response.status_code}"))
                event = ""
                async for line in response.aiter_lines():
                    if line.startswith("event: "):
                        event = line.removeprefix("event: ")
                    elif line.startswith("data: "):  # one line: the service writes each event's JSON on one
                        data = json.loads(line.removeprefix("data: "))
                        if event == "program":
                            return WrittenProgram.model_validate(data)
                        if event == "failed":
                            raise ProgramError(str(data["reason"]), data["timing"])
                        await report(str(data["step"]), int(data["output_tokens"]))
        except httpx.ConnectError as error:
            raise ProgramError(NOT_REACHED) from error
        except httpx.HTTPError as error:
            raise ProgramError(STOPPED) from error
        except (ValidationError, ValueError, KeyError, TypeError) as error:
            raise ProgramError("the generation service's answer could not be read") from error
        raise ProgramError(STOPPED)
