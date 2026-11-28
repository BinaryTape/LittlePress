"""What the in-memory run store keeps promising without a database, over HTTP.

A duplicate request with the same Idempotency-Key runs the generation once, a stream that
reconnects with `Last-Event-ID` resumes after the last event it saw, and cancellation ends a
running run with a `cancelled` event.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
import threading
import time
from typing import Any

from fastapi.testclient import TestClient
from littlepress_foundation.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import CancellationSignal

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from test_widget_generations import TOKEN, _fake_artifact, _request

AUTH = {"Authorization": f"Bearer {TOKEN}"}


class _CountingGenerator:
    """Emits `started`, three `progress` events and `completed`, counting each run it starts.

    `gate` holds the run after its progress events until the test lets it finish, and a
    cancellation seen while waiting ends the run with `cancelled`.
    """

    def __init__(self) -> None:
        self.calls = 0
        self.gate = threading.Event()

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        self.calls += 1
        shell = {"contract_version": "1.0", "request_id": request.request_id, "run_id": run_id}
        yield GenerationEvent.model_validate({**shell, "event": "started", "sequence": 0, "stage": "accepted"})
        for sequence in (1, 2, 3):
            yield GenerationEvent.model_validate(
                {**shell, "event": "progress", "sequence": sequence, "stage": f"step-{sequence}"}
            )
        while not self.gate.is_set():
            if cancellation is not None and cancellation.cancelled:
                yield GenerationEvent.model_validate(
                    {**shell, "event": "cancelled", "sequence": 4, "stage": "cancelled"}
                )
                return
            await asyncio.sleep(0.01)
        yield GenerationEvent.model_validate(
            {
                **shell,
                "event": "completed",
                "sequence": 4,
                "stage": "completed",
                "artifact": _fake_artifact(request, run_id).model_dump(mode="json"),
            }
        )


def _client(generator: _CountingGenerator) -> TestClient:
    settings = Settings(
        token=TOKEN
    )
    return TestClient(create_app(settings, generator=generator))


def _create(client: TestClient, key: str) -> Any:
    return client.post(
        "/v1/widget-generations",
        json=_request(request_id=f"request.{key}"),
        headers={**AUTH, "Idempotency-Key": key, "Prefer": "respond-async"},
    )


def _status(client: TestClient, run_id: str) -> dict[str, Any]:
    return dict(client.get(f"/v1/widget-generations/{run_id}", headers=AUTH).json())


def _wait_for(client: TestClient, run_id: str, wanted: set[str]) -> dict[str, Any]:
    deadline = time.monotonic() + 10
    status = _status(client, run_id)
    while status["status"] not in wanted and time.monotonic() < deadline:
        time.sleep(0.01)
        status = _status(client, run_id)
    return status


def _frames(text: str) -> list[dict[str, Any]]:
    return [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]


def test_a_duplicate_request_runs_the_generation_once() -> None:
    generator = _CountingGenerator()
    with _client(generator) as client:
        first = _create(client, "same-key")
        second = _create(client, "same-key")
        generator.gate.set()
        third = client.post(
            "/v1/widget-generations",
            json=_request(request_id="request.same-key"),
            headers={**AUTH, "Idempotency-Key": "same-key"},
        )

    assert first.status_code == second.status_code == 202
    assert third.status_code == 200, third.text
    assert first.json()["run_id"] == second.json()["run_id"] == third.json()["run_id"]
    assert third.json()["status"] == "completed"
    assert generator.calls == 1


def test_a_stream_resumes_after_its_last_event_id() -> None:
    generator = _CountingGenerator()
    with _client(generator) as client:
        run_id = _create(client, "resume").json()["run_id"]
        generator.gate.set()
        assert _wait_for(client, run_id, {"completed"})["status"] == "completed"
        resumed = client.get(
            f"/v1/widget-generations/{run_id}/events", headers={**AUTH, "Last-Event-ID": "2"}
        )
        everything = client.get(f"/v1/widget-generations/{run_id}/events", headers=AUTH)

    assert resumed.status_code == 200
    assert [(frame["sequence"], frame["event"]) for frame in _frames(resumed.text)] == [
        (3, "progress"),
        (4, "completed"),
    ]
    assert [frame["sequence"] for frame in _frames(everything.text)] == [0, 1, 2, 3, 4]


def test_cancel_ends_a_running_run_with_a_cancelled_event() -> None:
    generator = _CountingGenerator()
    with _client(generator) as client:
        run_id = _create(client, "cancel").json()["run_id"]
        assert _wait_for(client, run_id, {"running"})["status"] == "running"
        cancelled = client.post(f"/v1/widget-generations/{run_id}/cancel", headers=AUTH)
        final = _wait_for(client, run_id, {"completed", "failed", "cancelled"})
        events = client.get(f"/v1/widget-generations/{run_id}/events", headers=AUTH)

    assert cancelled.status_code == 200, cancelled.text
    assert final["status"] == "cancelled"
    assert _frames(events.text)[-1]["event"] == "cancelled"
    assert generator.calls == 1
