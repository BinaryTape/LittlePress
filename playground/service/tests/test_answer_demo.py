"""The whole-answer demo: the Playground plays a Host and streams snapshots and updates."""

from collections.abc import AsyncIterator, Mapping
import base64
import dataclasses
import hashlib
import json
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from littlepress_foundation.contracts import (
    AnswerCompileRequest,
    SurfaceUpdate,
    pinned_protocol_descriptor,
)
from littlepress_integrations import HttpRequest

from littlepress_playground.answer_demo import (
    ANSWER_DEMO_PATH,
    ANSWER_GUIDE_PATH,
    create_answer_demo_router,
)
from littlepress_playground.cloud_generation import CloudRelayConfig

BASE_URL = "https://cloud.example.test"
TOKEN = "playground-test-token"
CATALOG = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"


class JsonResponse:
    def __init__(self, payload: object, status_code: int = 200) -> None:
        self._body = json.dumps(payload, ensure_ascii=False).encode()
        self.status_code = status_code
        self.headers: Mapping[str, str] = {"Content-Type": "application/json"}

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        async def iterate() -> AsyncIterator[bytes]:
            yield self._body

        return iterate()

    async def aclose(self) -> None:
        return None


class FakeCompiler:
    """Cloud's compile & guide endpoints, answering with one text block of the answer so far."""

    def __init__(
        self,
        status_code: int = 200,
        *,
        guide: str = "# Writing the answer in LP-MDX\n",
        guide_status_code: int = 200,
        script_source: bytes | None = None,
    ) -> None:
        self.requests: list[AnswerCompileRequest] = []
        self.guide_requests: int = 0
        self.headers: list[Mapping[str, str]] = []
        self.status_code = status_code
        self.guide = guide
        self.guide_status_code = guide_status_code
        self.script_source = script_source

    async def send(self, request: HttpRequest) -> JsonResponse:
        self.headers.append(request.headers)
        if request.method == "GET" and request.url.endswith("/v1/answers/authoring-guide"):
            self.guide_requests += 1
            if self.guide_status_code != 200:
                return JsonResponse(
                    {
                        "error": {
                            "code": "upstream",
                            "message": "Guide unavailable",
                            "retryable": True,
                        }
                    },
                    self.guide_status_code,
                )
            return JsonResponse({"format": "lp-mdx", "guide": self.guide})
        compiled = AnswerCompileRequest.model_validate_json(request.body)
        self.requests.append(compiled)
        if self.status_code != 200:
            return JsonResponse(
                {
                    "error": {
                        "code": "validation",
                        "message": "The answer exceeds 200 KiB.",
                        "retryable": False,
                        "details": [
                            {
                                "code": "answer_size",
                                "path": "/answer",
                                "message": "answer exceeds 200 KiB",
                            }
                        ],
                    }
                },
                self.status_code,
            )
        state = "done" if compiled.done else "streaming"
        artifact: dict[str, Any] = {
            "contract_version": "1.0",
            "artifact_id": f"answer.{compiled.revision}",
            "request_id": compiled.request_id,
            "run_id": f"compile.{compiled.revision}",
            "surface_id": compiled.surface_id,
            "revision": compiled.revision,
            "protocol": dataclasses.asdict(pinned_protocol_descriptor()),
            "catalog": {"id": CATALOG, "version": "1.0.0"},
            "messages": [
                {
                    "version": "v1.0",
                    "createSurface": {
                        "surfaceId": compiled.surface_id,
                        "catalogId": CATALOG,
                        "components": [
                            {"id": "root", "component": "LPStack_Default", "children": ["b1"]},
                            {
                                "id": "b1",
                                "component": "LPRichText_Default",
                                "role": "body",
                                "content": [{"text": compiled.answer}],
                            },
                        ],
                        "dataModel": {"runtimeState": {"answerState": state}},
                    },
                }
            ],
            "source": {"id": "littlepress.answer-compiler", "version": "0.1"},
            "authoring": {
                "id": "littlepress.answer-lp-mdx"
                if compiled.format == "lp-mdx"
                else "littlepress.answer-markdown",
                "version": "0.1",
            },
        }
        if self.script_source is not None and compiled.done:
            artifact["scripts"] = [
                {
                    "asset_key": "script-1.js",
                    "media_type": "text/javascript",
                    "size_bytes": len(self.script_source),
                    "sha256": hashlib.sha256(self.script_source).hexdigest(),
                    "content_base64": base64.b64encode(self.script_source).decode("ascii"),
                }
            ]
        return JsonResponse(artifact)


def client(transport: FakeCompiler, config: CloudRelayConfig | None = None) -> TestClient:
    app = FastAPI()
    app.include_router(
        create_answer_demo_router(
            config or CloudRelayConfig(base_url=BASE_URL, api_token=TOKEN),
            transport=transport,
            characters_per_step=4,
            step_seconds=0.01,
        )
    )
    return TestClient(app)


def events(text: str) -> list[tuple[str, Any]]:
    out = []
    for block in text.replace("\r\n", "\n").split("\n\n"):
        lines = block.strip().splitlines()
        if not lines:
            continue
        name = next(line[7:] for line in lines if line.startswith("event: "))
        data = next(line[6:] for line in lines if line.startswith("data: "))
        out.append((name, json.loads(data)))
    return out


def test_the_answer_arrives_as_one_snapshot_then_updates_and_ends_done() -> None:
    transport = FakeCompiler()
    answer = "Based on your terms, let's compare both loan options first."
    response = client(transport).post(
        ANSWER_DEMO_PATH,
        json={
            "answer": answer,
            "locale": "en-US",
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    received = events(response.text)
    names = [name for name, _ in received]
    assert names[0] == "snapshot" and names[-1] == "done"
    assert set(names[1:-1]) <= {"update"} and "update" in names
    # Every update starts from the revision the page holds: the snapshot's, then the last update's.
    revision = received[0][1]["revision"]
    for _, payload in received[1:-1]:
        update = SurfaceUpdate.model_validate(payload)
        assert update.base_revision == revision
        revision = update.revision
    assert received[-1][1] == {"revision": revision}
    final = transport.requests[-1]
    assert final.done and final.answer == answer
    assert transport.headers[-1]["Authorization"] == f"Bearer {TOKEN}"


def test_a_refused_answer_ends_with_one_plain_sentence() -> None:
    received = events(
        client(FakeCompiler(status_code=422))
        .post(ANSWER_DEMO_PATH, json={"answer": "x", "locale": "en-US"})
        .text
    )
    assert received == [("error", {"message": "The answer exceeds 200 KiB."})]


def test_an_answer_over_the_budget_or_a_missing_configuration_is_refused_before_streaming() -> None:
    transport = FakeCompiler()
    too_long = client(transport).post(
        ANSWER_DEMO_PATH, json={"answer": "字" * 70_000, "locale": "zh-Hans"}
    )
    assert too_long.status_code == 422 and transport.requests == []
    unconfigured = client(transport, CloudRelayConfig(base_url=None, api_token=None)).post(
        ANSWER_DEMO_PATH, json={"answer": "x", "locale": "en-US"}
    )
    assert unconfigured.status_code == 503
    assert unconfigured.json()["error"]["code"] == "configuration"


def test_lp_mdx_forwards_format_actions_data_and_streams_script_snapshot() -> None:
    script = b"function App() { return null; }\n"
    transport = FakeCompiler(script_source=script)
    action = {
        "name": "playground.confirm",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["plan"],
            "properties": {"plan": {"type": "string"}},
        },
    }
    data = {"schedule": [{"year": "Y1", "payment": 1800}]}
    response = client(transport).post(
        ANSWER_DEMO_PATH,
        json={
            "answer": "<title>Plan</title>",
            "locale": "en-US",
            "format": "lp-mdx",
            "actions": [action],
            "data": data,
        },
    )
    assert response.status_code == 200
    received = events(response.text)
    snapshots = [payload for name, payload in received if name == "snapshot"]
    assert len(snapshots) >= 2
    assert snapshots[-1]["scripts"][0]["asset_key"] == "script-1.js"
    assert base64.b64decode(snapshots[-1]["scripts"][0]["content_base64"]) == script
    final = transport.requests[-1]
    assert final.format == "lp-mdx"
    assert final.data == data
    assert final.actions is not None and final.actions[0].name == "playground.confirm"


def test_authoring_guide_reads_current_upstream_and_recovers_after_failure() -> None:
    guide_v1 = "# Writing the answer in LP-MDX\n\nVersion 1.\n"
    guide_v2 = "# Writing the answer in LP-MDX\n\nVersion 2.\n"
    transport = FakeCompiler(guide=guide_v1)
    http = client(transport)
    first = http.get(ANSWER_GUIDE_PATH)
    assert first.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    sha_v1 = hashlib.sha256(guide_v1.encode("utf-8")).hexdigest()
    assert first.json() == {"format": "lp-mdx", "guide": guide_v1, "sha256": sha_v1}

    # Updating the compiler at the same URL immediately serves the new guide and digest.
    transport.guide = guide_v2
    second = http.get(ANSWER_GUIDE_PATH)
    assert second.status_code == 200
    sha_v2 = hashlib.sha256(guide_v2.encode("utf-8")).hexdigest()
    assert second.json() == {"format": "lp-mdx", "guide": guide_v2, "sha256": sha_v2}
    assert transport.guide_requests == 2

    failing = FakeCompiler(guide=guide_v1, guide_status_code=503)
    failing_http = client(failing)
    err = failing_http.get(ANSWER_GUIDE_PATH)
    assert err.status_code == 502
    assert err.json()["error"]["code"] == "upstream"
    failing.guide_status_code = 200
    recovered = failing_http.get(ANSWER_GUIDE_PATH)
    assert recovered.status_code == 200
    assert recovered.json()["sha256"] == sha_v1
    assert failing.guide_requests == 2

    unconfigured = client(transport, CloudRelayConfig(base_url=None, api_token=None)).get(
        ANSWER_GUIDE_PATH
    )
    assert unconfigured.status_code == 503
    assert unconfigured.json()["error"]["code"] == "configuration"
