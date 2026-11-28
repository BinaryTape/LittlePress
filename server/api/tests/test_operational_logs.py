"""Operators can follow an ID without exposing the submitted material."""
from __future__ import annotations

import logging
import subprocess
import sys

from fastapi.testclient import TestClient
import pytest

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app

from test_partner_api_doc_example import _documented_request

CANARY = "operational-log-private-canary"


def test_entrypoint_enables_application_events_without_http_client_debugging() -> None:
    code = """
import logging
from unittest.mock import Mock, patch
from littlepress_api.server import run
def report():
    logging.getLogger('littlepress_api.probe').info('application-event-visible')
    logging.getLogger('httpx').info('third-party-url-must-stay-hidden')
with patch('littlepress_api.server.build_server', return_value=Mock(run=report)):
    run()
"""
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert "application-event-visible" in result.stderr
    assert "third-party-url-must-stay-hidden" not in result.stderr


def test_widget_lifecycle_and_replay_use_the_actual_run_id(
    caplog: pytest.LogCaptureFixture,
) -> None:
    body = _documented_request()
    body["question"] = CANARY
    token = "lp_test_operational_logs"
    settings = Settings(token=token)
    headers = {"Authorization": f"Bearer {token}", "Idempotency-Key": CANARY}
    with caplog.at_level(logging.INFO, logger="littlepress_api"), TestClient(create_app(settings)) as client:
        first = client.post("/v1/widget-generations?engine=offline", json=body, headers=headers)
        replay = client.post("/v1/widget-generations?engine=offline", json=body, headers=headers)
    assert first.status_code == replay.status_code == 200
    run_id = first.json()["run_id"]
    assert replay.json()["run_id"] == run_id
    events = [record.getMessage() for record in caplog.records if "event=generation." in record.getMessage()]
    accepted = [event for event in events if "event=generation.accepted" in event]
    assert len(accepted) == 2
    assert all(f"run_id={run_id}" in event for event in events)
    assert any("replayed=True" in event for event in accepted)
    assert any("event=generation.finished" in event and "status=completed" in event for event in events)
    assert CANARY not in caplog.text
    assert token not in caplog.text
