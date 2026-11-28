"""A slow write must not stop heartbeats on an already-open HTTP event stream."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import threading
import time
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from littlepress_api.runs import routes as runs
from littlepress_api.runs.repository import RunSnapshot
from test_server_shutdown import TOKEN, _request, running_server as running_server


def test_sse_heartbeat_continues_during_a_blocked_database_write(
    running_server: tuple[str, FastAPI, Any], monkeypatch: pytest.MonkeyPatch  # noqa: F811
) -> None:
    base_url, app, _server = running_server
    monkeypatch.setattr(runs, "KEEP_ALIVE_SECONDS", 0.05)
    headers = {"Authorization": f"Bearer {TOKEN}", "Prefer": "respond-async"}
    with httpx.Client(base_url=base_url, timeout=5) as client:
        created = client.post(
            "/v1/widget-generations", json=_request(),
            headers={**headers, "Idempotency-Key": "heartbeat-existing"},
        )
        assert created.status_code == 202
        repository = app.state.generations.store.repository
        original_save = repository.save_run
        blocked = threading.Event()
        release = threading.Event()

        def slow_save(snapshot: RunSnapshot) -> None:
            if snapshot.idempotency_key == "heartbeat-blocked":
                blocked.set()
                assert release.wait(5), "the test did not release the database write"
            original_save(snapshot)

        monkeypatch.setattr(repository, "save_run", slow_save)
        with client.stream("GET", created.json()["event_url"], headers=headers) as response:
            lines = response.iter_lines()
            # Consume a heartbeat first so an old buffered frame cannot prove liveness.
            for line in lines:
                if line.startswith(":"):
                    break
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(
                    client.post, "/v1/widget-generations", json=_request("request.blocked"),
                    headers={**headers, "Idempotency-Key": "heartbeat-blocked"},
                )
                try:
                    assert blocked.wait(2), "the second request never reached storage"
                    assert not pending.done()
                    started = time.monotonic()
                    for _ in range(3):
                        heartbeat = next(line for line in lines if line.startswith(":"))
                        assert "keep-alive" in heartbeat
                    assert time.monotonic() - started < 1, "the event loop stalled"
                    assert not pending.done(), "storage finished before the heartbeat"
                finally:
                    release.set()
                second = pending.result(timeout=5)
                assert second.status_code == 202
        for operation in (created.json(), second.json()):
            cancelled = client.post(operation["status_url"] + "/cancel", headers=headers)
            assert cancelled.status_code == 200
