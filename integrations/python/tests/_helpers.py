from collections.abc import AsyncIterator, Iterable, Mapping

import httpx

from littlepress_foundation.contracts import GenerateRequest, GenerationEvent, SurfaceArtifact
from littlepress_integrations.cloud import HttpRequest


def request() -> GenerateRequest:
    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "req_dsh_001",
            "question": "Find a table for two.",
            "instructions": "Show available times and let the user choose one.",
            "data": {"title": "Available", "items": [{"id": "slot_1945", "title": "19:45"}]},
            "actions": {
                "allowed": [
                    {
                        "name": "reservation.slot.select",
                        "label": "Choose time",
                        "risk": "low",
                        "loading_behavior": "component",
                        "invokes_model": False,
                        "payload_schema": {
                            "type": "object",
                            "properties": {"item_id": {"type": "string"}},
                            "required": ["item_id"],
                            "additionalProperties": False,
                        },
                        "payload_bindings": {"item_id": {"source": "item", "path": "/id"}},
                    }
                ],
                "required": ["reservation.slot.select"],
            },
            "locale": "en-SG",
            "footprint": "medium",
            "state": "success",
            "chrome": {
                "frame": "card",
                "section_dividers": "subtle",
                "item_dividers": "inset",
            },
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": {
                    "id": "https://littlepress.ai/catalogs/base",
                    "version": "0.1",
                },
                "capabilities": [],
            },
        }
    )


def artifact() -> SurfaceArtifact:
    return SurfaceArtifact.model_validate(
        {
            "contract_version": "1.0",
            "artifact_id": "artifact_dsh_001",
            "request_id": "req_dsh_001",
            "run_id": "run_dsh_001",
            "surface_id": "surface_dsh_001",
            "revision": 0,
            "protocol": {
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            },
            "catalog": {
                "id": "https://littlepress.ai/catalogs/base",
                "version": "0.1",
            },
            "messages": [
                {
                    "version": "v1.0",
                    "createSurface": {
                        "surfaceId": "surface_dsh_001",
                        "catalogId": "https://littlepress.ai/catalogs/base",
                        "sendDataModel": True,
                        "components": [
                            {
                                "id": "root",
                                "component": "lp.stack",
                                "children": ["title"],
                            },
                            {
                                "id": "title",
                                "component": "lp.text",
                                "text": {"path": "/data/title"},
                            },
                        ],
                        "dataModel": {"data": {"title": "Available"}},
                    },
                }
            ],
            "source": {"id": "littlepress.foundation", "version": "0.0.1"},
        }
    )


def started(sequence: int = 0) -> GenerationEvent:
    return GenerationEvent(
        contract_version="1.0",
        event="started",
        request_id="req_dsh_001",
        run_id="run_dsh_001",
        sequence=sequence,
        stage="start",
    )


def completed(sequence: int = 1) -> GenerationEvent:
    return GenerationEvent(
        contract_version="1.0",
        event="completed",
        request_id="req_dsh_001",
        run_id="run_dsh_001",
        sequence=sequence,
        stage="complete",
        artifact=artifact(),
    )


class FakeResponse:
    def __init__(
        self,
        chunks: Iterable[bytes],
        *,
        status_code: int = 200,
        headers: Mapping[str, str] | None = None,
        error_after_chunks: BaseException | None = None,
    ) -> None:
        self._chunks = list(chunks)
        self.status_code = status_code
        self.headers = dict(headers or {"Content-Type": "text/event-stream; charset=utf-8"})
        self._error_after_chunks = error_after_chunks
        self.closed = False

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        async def iterate() -> AsyncIterator[bytes]:
            for chunk in self._chunks:
                yield chunk
            if self._error_after_chunks is not None:
                raise self._error_after_chunks

        return iterate()

    async def aclose(self) -> None:
        self.closed = True


class FakeTransport:
    def __init__(self, *outcomes: FakeResponse | BaseException) -> None:
        self.outcomes = list(outcomes)
        self.requests: list[HttpRequest] = []

    async def send(self, outbound: HttpRequest) -> FakeResponse:
        self.requests.append(outbound)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def cancel_response() -> FakeResponse:
    return FakeResponse([b'{"status":"cancelled"}'], headers={"Content-Type": "application/json"})


def read_error(message: str = "stream reset") -> httpx.ReadError:
    return httpx.ReadError(message, request=httpx.Request("GET", "https://cloud.example.test"))
