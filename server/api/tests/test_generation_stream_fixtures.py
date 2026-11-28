"""Validate the shared generation-stream conformance fixture against live OpenAPI schemas."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from littlepress_generation import InferenceSettings

import littlepress_api.main as api_main
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app

from helpers import assert_event_payloads


REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURE_PATH = REPO_ROOT / "server/contracts/fixtures/generation-stream-conformance.json"
RECORDER_PATH = REPO_ROOT / "server/scripts/record-generation-stream-fixtures.py"


def _parse_sse(raw: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    data_lines: list[str] = []
    for line in raw.replace("\r\n", "\n").split("\n"):
        if line == "":
            if data_lines:
                events.append(json.loads("\n".join(data_lines)))
                data_lines = []
            continue
        if line.startswith(":"):
            continue
        field, sep, value = line.partition(":")
        if sep and value.startswith(" "):
            value = value[1:]
        if field == "data":
            data_lines.append(value if sep else "")
    if data_lines:
        events.append(json.loads("\n".join(data_lines)))
    return events


def test_recorded_stream_fixtures_match_openapi_event_schemas_and_exception_keys() -> None:
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    consumers = set(fixture["consumers"])
    assert consumers == {
        "python_sdk",
        "typescript_sdk",
        "studio_web",
        "ios_studio",
        "android_studio",
    }

    with TestClient(
        create_app(Settings(token="fixture-check-token"), inference=InferenceSettings.model_construct())
    ) as client:
        for name, case in fixture["streams"].items():
            product = case["product"]
            assert product in {"widget", "report"}, name
            unknown = set(case["exceptions"]) - consumers
            assert not unknown, f"{name} names unknown consumers {unknown}"

            for field in ("stream_response", "first_attempt_response", "resume_response"):
                if field not in case:
                    continue
                record = case[field]
                assert record["status"] == 200, f"{name}.{field}"
                assert record["content_type"].startswith("text/event-stream"), f"{name}.{field}"
                events = _parse_sse(record["body"])
                assert_event_payloads(client, product, "get", events)
                assert_event_payloads(client, product, "post", events)

            if name == "widget_keepalive_and_empty_fields":
                assert ": keep-alive\n\n" in case["stream_response"]["body"]

        for name, case in fixture["http_errors"].items():
            unknown = set(case["exceptions"]) - consumers
            assert not unknown, f"{name} names unknown consumers {unknown}"
            record = case["response"]
            payload = json.loads(record["body"])
            assert set(payload) == {"error"}, name
            error = payload["error"]
            assert set(error) == {"code", "message", "retryable", "retry_after_ms", "details"}, name
            assert record["status"] == case["expect"]["status"], name
            assert error["code"] == case["expect"]["error_code"], name
            assert error["retryable"] is case["expect"]["retryable"], name
            assert error["details"][0]["code"] == case["expect"]["detail_code"], name
            assert error["details"][0]["path"] == case["expect"]["detail_path"], name


def test_recorder_501_ignores_configured_machine_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "fixture-model")
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "test-key-not-live")
    assert InferenceSettings().model == "fixture-model"

    def _forbid_live_generator(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("recording fixtures must never construct a live model generator")

    monkeypatch.setattr(api_main, "CommercialSurfaceGenerator", _forbid_live_generator)
    monkeypatch.setattr(api_main, "ReportGenerator", _forbid_live_generator)

    spec = importlib.util.spec_from_file_location("record_generation_stream_fixtures", RECORDER_PATH)
    assert spec is not None and spec.loader is not None
    recorder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(recorder)

    recorded = recorder.record_all()
    err_501 = recorded["http_errors"]["engine_not_configured_501"]
    assert err_501["response"]["status"] == 501
    assert err_501["expect"]["detail_code"] == "engine_not_configured"
    assert recorded["streams"]["widget_partial"]["expect"]["streaming_artifact_count"] >= 1
