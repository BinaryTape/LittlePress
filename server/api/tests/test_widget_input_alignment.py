"""Exercise projection privacy and recovery through the public offline HTTP entry."""

from __future__ import annotations

from copy import deepcopy
import json
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.runs.repository import (
    InMemoryGenerationRepository,
    RunSnapshot,
)
from littlepress_api.main import create_app

from test_partner_api_doc_example import _documented_request
from helpers import stored_runs

TOKEN = "input-alignment-test-token"
SECRET = "UNUSED-PRIVATE-TOKEN-7e31"


def _request() -> dict[str, Any]:
    body = _documented_request()
    body["question"] = "Show revenue for both sources"
    body["answer"] = "The sources should be compared before choosing one."
    body["instructions"] = "Show a list for each source."
    body["data"] = [
        {
            "tool": "alpha",
            "result": {
                "items": [{"id": "a", "name": "A", "revenue": 111, "secret": {"token": SECRET}}]
            },
        },
        {
            "tool": "beta",
            "result": {
                "items": [{"id": "b", "name": "B", "revenue": 222, "secret": {"token": SECRET}}]
            },
        },
    ]
    body["actions"] = {"allowed": [], "required": []}
    return body


def _settings(body: dict[str, Any]) -> Settings:
    return Settings(
        token=TOKEN
    )


def _headers(key: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {TOKEN}"}
    if key:
        headers["Idempotency-Key"] = key
    return headers


def _runtime(body: dict[str, Any]) -> dict[str, Any]:
    value = body["artifact"]["messages"][0]["createSurface"]["dataModel"]["data"]
    assert isinstance(value, dict)
    return value


def _assert_private_absent(text: str) -> None:
    for marker in (SECRET, '"projection_plan"', '"current_data"', '"source_actions"'):
        assert marker not in text


def test_named_sources_reorder_without_changing_frozen_runtime_and_recover_after_restart() -> None:
    body = _request()
    settings = _settings(body)
    repository = InMemoryGenerationRepository()
    with TestClient(create_app(settings, repository=repository)) as client:
        created = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("named")
        )
        assert created.status_code == 200, created.text
        original = created.json()
        assert original["status"] == "completed", original
        _assert_private_absent(created.text)
        run_id = original["run_id"]
        runtime = _runtime(original)
        assert "111" in json.dumps(runtime) and "222" not in json.dumps(runtime)
        historical = client.get(f"/v1/widget-generations/{run_id}/events", headers=_headers()).text
        _assert_private_absent(historical)
        stored = repository.find_run(run_id)
        assert stored is not None and stored.projection_plan is not None
        assert stored.request == body, "store the original request, not rewritten bindings"
        assert SECRET in json.dumps(stored.request["data"]), "private input remains server-side"

        fresh = deepcopy(body["data"])
        fresh[0]["result"]["items"][0]["revenue"] = 333
        fresh[1]["result"]["items"][0]["revenue"] = 444
        fresh.reverse()
        updated = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": fresh},
            headers=_headers(),
        )
        assert updated.status_code == 200, updated.text
        _assert_private_absent(updated.text)
        recovered = client.get(f"/v1/widget-generations/{run_id}", headers=_headers())
        _assert_private_absent(recovered.text)
        expected = json.loads(json.dumps(runtime).replace("111", "333").replace("222", "444"))
        assert _runtime(recovered.json()) == expected
        assert recovered.json()["artifact"]["revision"] == original["artifact"]["revision"] + 1
        assert (
            client.get(f"/v1/widget-generations/{run_id}/events", headers=_headers()).text
            == historical
        )
        snapshot = repository.find_run(run_id)
        assert snapshot is not None and snapshot.artifact == recovered.json()["artifact"]
        assert snapshot.request == body

        duplicate = deepcopy(fresh)
        duplicate[1]["tool"] = duplicate[0]["tool"]
        refused = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": duplicate},
            headers=_headers(),
        )
        assert refused.status_code == 422
        _assert_private_absent(refused.text)
        unchanged = client.get(f"/v1/widget-generations/{run_id}", headers=_headers()).json()
        assert unchanged["artifact"] == recovered.json()["artifact"]

    # A second app on the same store, as the in-memory store is shared within one process.
    with TestClient(create_app(settings, repository=repository)) as restarted:
        restored = restarted.get(f"/v1/widget-generations/{run_id}", headers=_headers())
        assert restored.status_code == 200
        assert _runtime(restored.json()) == expected
        assert restored.json()["artifact"]["revision"] == original["artifact"]["revision"] + 1
        _assert_private_absent(restored.text)


@pytest.mark.parametrize("field", ["answer", "instructions", "data"])
def test_new_materials_participate_in_idempotency(field: str) -> None:
    body = _request()
    with TestClient(create_app(_settings(body))) as client:
        first = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("materials")
        )
        assert first.status_code == 200
        changed = deepcopy(body)
        changed[field] = "Changed material" if field != "data" else list(reversed(body["data"]))
        conflict = client.post(
            "/v1/widget-generations?engine=offline", json=changed, headers=_headers("materials")
        )
        assert conflict.status_code == 409
        _assert_private_absent(conflict.text)


def test_failed_refresh_write_preserves_complete_previous_committed_state() -> None:
    class FailingRepository(InMemoryGenerationRepository):
        fail = False

        def save_run(self, snapshot: RunSnapshot) -> None:
            if self.fail and snapshot.data_updates:
                raise RuntimeError("test storage write failure")
            super().save_run(snapshot)

    body = _request()
    repository = FailingRepository()
    app = create_app(_settings(body), repository=repository)
    with TestClient(app, raise_server_exceptions=False) as client:
        created = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("write-fail")
        )
        assert created.json()["status"] == "completed", created.text
        run_id = created.json()["run_id"]
        before = client.get(f"/v1/widget-generations/{run_id}", headers=_headers()).json()
        old = repository.find_run(run_id)
        assert old is not None
        fresh = deepcopy(body["data"])
        fresh[0]["result"]["items"][0]["revenue"] = 555
        repository.fail = True
        failed = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": fresh},
            headers=_headers(),
        )
        assert failed.status_code == 500
        assert client.get(f"/v1/widget-generations/{run_id}", headers=_headers()).json() == before
        assert repository.find_run(run_id) == old
        repository.fail = False
        accepted = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": fresh},
            headers=_headers(),
        )
        assert accepted.status_code == 200
        assert accepted.json()["revision"] == before["artifact"]["revision"] + 1


def test_every_partial_and_final_stream_response_excludes_unused_private_leaves() -> None:
    body = _request()
    with TestClient(create_app(_settings(body))) as client:
        stream = client.post(
            "/v1/widget-generations?engine=offline&partial_ui=true",
            json=body,
            headers={**_headers("stream-private"), "Accept": "text/event-stream"},
        )
        assert stream.status_code == 200
        _assert_private_absent(stream.text)
        events = [
            json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")
        ]
        assert events[-1]["event"] == "completed"
        assert any(event.get("artifact") for event in events)
        run_id = events[0]["run_id"]
        recovered = client.get(f"/v1/widget-generations/{run_id}", headers=_headers())
        _assert_private_absent(recovered.text)
        assert recovered.json()["status"] == "completed"


def test_projection_failure_after_acceptance_keeps_the_run_and_delivers_no_artifact() -> None:
    body = _documented_request()
    body["data"]["large_parameter"] = "x" * 70_000
    action = body["actions"]["allowed"][0]
    action["payload_schema"]["properties"]["large_parameter"] = {"type": "string"}
    action["payload_schema"]["required"].append("large_parameter")
    action["payload_bindings"]["large_parameter"] = {"source": "data", "path": "/large_parameter"}
    with TestClient(create_app(_settings(body))) as client:
        response = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("runtime-too-big")
        )
        assert response.status_code == 200
        result = response.json()
        assert result["status"] == "failed", result
        assert result["artifact"] is None
        assert result["error"]["code"] == "validation"
        assert "xxxx" not in response.text
        assert stored_runs(client) == 1


def test_complete_json_byte_budget_accepts_exact_limit_and_rejects_padding_before_any_run() -> None:
    body = _request()
    raw = json.dumps(body).encode()
    raw += b" " * (1024 * 1024 - len(raw))
    headers = {**_headers("byte-budget"), "Content-Type": "application/json"}
    with TestClient(create_app(_settings(body))) as client:
        accepted = client.post(
            "/v1/widget-generations?engine=offline", content=raw, headers=headers
        )
        assert accepted.status_code == 200
        assert accepted.json()["status"] == "completed"
        refused = client.post(
            "/v1/widget-generations?engine=offline", content=raw + b" ", headers=headers
        )
        assert refused.status_code == 422
        assert "1 MiB" in refused.text
        assert stored_runs(client) == 1


def test_chunked_body_read_stops_as_soon_as_input_budget_is_exceeded() -> None:
    import asyncio
    from collections.abc import AsyncIterator
    import httpx

    async def scenario() -> None:
        async def chunks() -> AsyncIterator[bytes]:
            yield b" " * (1024 * 1024)
            yield b"x"
            raise AssertionError("the server must stop reading before this chunk")

        app = create_app(_settings(_request()))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=cast(Any, app)), base_url="http://test"
        ) as client:
            response = await client.post(
                "/v1/widget-generations?engine=offline",
                content=chunks(),
                headers={**_headers("chunked"), "Content-Type": "application/json"},
            )
            assert response.status_code == 422
            assert "1 MiB" in response.text
            assert stored_runs(app) == 0

    asyncio.run(scenario())


def test_projection_storage_failure_never_publishes_a_successful_surface() -> None:
    class FailingProjectionRepository(InMemoryGenerationRepository):
        def save_run(self, snapshot: RunSnapshot) -> None:
            if snapshot.projection_plan is not None and snapshot.artifact is not None:
                raise RuntimeError("test projection transaction failure")
            super().save_run(snapshot)

    body = _request()
    repository = FailingProjectionRepository()
    with TestClient(create_app(_settings(body), repository=repository)) as client:
        response = client.post(
            "/v1/widget-generations?engine=offline",
            json=body,
            headers=_headers("projection-write-fail"),
        )
        assert response.status_code == 200
        result = response.json()
        assert result["status"] == "failed"
        assert result["artifact"] is None
        assert result["error"]["code"] == "internal"
        stream = client.get(f"/v1/widget-generations/{result['run_id']}/events", headers=_headers())
        assert "event: surface" not in stream.text and "event: completed" not in stream.text
        _assert_private_absent(stream.text)


def test_empty_collection_refresh_clears_an_existing_list_without_supplying_an_answer() -> None:
    body = _request()
    body.pop("answer", None)
    body["data"] = [{"id": "a", "title": "Alpha"}]
    repository = InMemoryGenerationRepository()
    with TestClient(create_app(_settings(body), repository=repository)) as client:
        empty = {**body, "data": []}
        missing = client.post(
            "/v1/widget-generations?engine=offline", json=empty, headers=_headers("empty-initial")
        )
        assert missing.status_code == 422
        assert stored_runs(client) == 0
        created = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("clear-list")
        )
        assert created.status_code == 200
        before = created.json()
        assert before["status"] == "completed", before
        run_id = before["run_id"]
        assert "Alpha" in json.dumps(_runtime(before))
        historical = client.get(f"/v1/widget-generations/{run_id}/events", headers=_headers()).text
        refreshed = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": []}, headers=_headers()
        )
        assert refreshed.status_code == 200, refreshed.text
        latest = client.get(f"/v1/widget-generations/{run_id}", headers=_headers()).json()
        assert "Alpha" not in json.dumps(_runtime(latest))
        assert [] in _runtime(latest).values()
        assert latest["artifact"]["revision"] == before["artifact"]["revision"] + 1
        snapshot = repository.find_run(run_id)
        assert snapshot is not None and snapshot.artifact == latest["artifact"]
        assert snapshot.request["data"] == body["data"]
        assert (
            client.get(f"/v1/widget-generations/{run_id}/events", headers=_headers()).text
            == historical
        )
        assert stored_runs(client) == 1
