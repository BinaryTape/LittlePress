from __future__ import annotations

from fastapi.testclient import TestClient
from pydantic import SecretStr

from littlepress_api.core.config import Settings
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_api.main import create_app
from littlepress_generation import InferenceSettings

from test_report_generations import _body as report_body
from test_widget_generations import FakeGenerator, _request as widget_body
from helpers import stored_runs


TOKEN = "lp_test_model_selection_0001"


def _settings() -> Settings:
    return Settings(
        token=TOKEN
    )


def _auth(key: str = "model-run") -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key}


def _configured(model: str, report_model: str | None = None) -> InferenceSettings:
    return InferenceSettings(
        base_url="https://example.invalid/v1", api_key=SecretStr("test-key"),
        model=model, report_model=report_model,
    )


def test_models_lists_only_public_metadata_and_requires_authentication() -> None:
    catalog = _configured("widget-fast", "team/report/accurate")
    with TestClient(
        create_app(_settings(), generator=FakeGenerator(), inference=catalog)
    ) as client:
        assert client.get("/v1/models").status_code == 401
        response = client.get("/v1/models", headers=_auth())

    assert response.status_code == 200
    assert response.json() == {
        "models": [
            {"id": "widget-fast", "provider": "chat_completions", "model": "widget-fast"},
            {
                "id": "team/report/accurate",
                "provider": "chat_completions",
                "model": "team/report/accurate",
            },
        ],
        "defaults": {
            "widget": "widget-fast",
            "report": "team/report/accurate",
        },
    }
    assert "test-key" not in response.text


def test_health_reports_model_count_and_defaults_without_private_settings() -> None:
    catalog = _configured("widget-fast")
    with TestClient(
        create_app(_settings(), generator=FakeGenerator(), inference=catalog)
    ) as client:
        response = client.get("/health")

    body = response.json()
    assert body["model_count"] == 1
    assert body["defaults"] == {
        "widget": "widget-fast",
        "report": "widget-fast",
    }
    assert "test-key" not in response.text
    assert "provider" not in body and "model" not in body and "report_model" not in body


def test_new_unknown_and_offline_model_requests_are_refused_before_quota_or_run() -> None:
    repository = InMemoryGenerationRepository()
    catalog = _configured("known")
    app = create_app(
        _settings(),
        generator=FakeGenerator(),
        repository=repository,
        inference=catalog,
    )
    with TestClient(app) as client:
        cases = (
            (
                "/v1/widget-generations",
                {**widget_body(), "model": "missing"},
                "unknown-widget",
                422,
                "unknown_model",
            ),
            (
                "/v1/report-generations",
                {**report_body(), "model": "missing"},
                "unknown-report",
                422,
                "unknown_model",
            ),
            (
                "/v1/widget-generations?engine=offline",
                {**widget_body(), "model": "missing"},
                "offline-widget",
                400,
                "unsupported_with_offline",
            ),
            (
                "/v1/report-generations?engine=offline",
                {**report_body(), "model": "missing"},
                "offline-report",
                400,
                "unsupported_with_offline",
            ),
        )
        for path, body, key, expected_status, expected_code in cases:
            response = client.post(path, json=body, headers=_auth(key))
            assert response.status_code == expected_status, response.text
            detail = response.json()["error"]["details"][0]
            assert (detail["code"], detail["path"]) == (expected_code, "/model")

        assert stored_runs(client) == 0
    assert repository.unfinished_runs() == ()


def test_replay_uses_the_original_run_after_default_changes_or_model_is_removed() -> None:
    repository = InMemoryGenerationRepository()
    first_catalog = _configured("first")
    with TestClient(
        create_app(
            _settings(),
            generator=FakeGenerator(),
            repository=repository,
            inference=first_catalog,
        )
    ) as first_client:
        first = first_client.post(
            "/v1/widget-generations", json=widget_body(), headers=_auth("stable-default")
        )
    assert first.status_code == 200, first.text
    stored = repository.find_run(first.json()["run_id"])
    assert stored is not None
    assert stored.selected_model_id == "first"
    assert "model" not in stored.request

    # The selected model and old default are both absent now. A replay still compares the
    # original body first and returns the durable run without consulting the new configuration.
    second_catalog = _configured("second")
    with TestClient(
        create_app(
            _settings(),
            generator=FakeGenerator(),
            repository=repository,
            inference=second_catalog,
        )
    ) as second_client:
        replay = second_client.post(
            "/v1/widget-generations", json=widget_body(), headers=_auth("stable-default")
        )

    assert replay.status_code == 200, replay.text
    assert replay.json()["run_id"] == first.json()["run_id"]


def test_changed_model_conflicts_before_the_new_model_is_resolved() -> None:
    repository = InMemoryGenerationRepository()
    first_catalog = _configured("first")
    original = {**widget_body(), "model": "first"}
    with TestClient(
        create_app(
            _settings(), generator=FakeGenerator(), repository=repository,
            inference=first_catalog,
        )
    ) as client:
        first = client.post(
            "/v1/widget-generations", json=original, headers=_auth("changed-model")
        )
    assert first.status_code == 200, first.text

    # `missing` does not exist, but this is first a different use of the old key.
    with TestClient(
        create_app(
            _settings(), generator=FakeGenerator(), repository=repository,
            inference=InferenceSettings.model_construct(),
        )
    ) as client:
        conflict = client.post(
            "/v1/widget-generations",
            json={**widget_body(), "model": "missing"},
            headers=_auth("changed-model"),
        )

    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"]["details"][0]["code"] == "idempotency_conflict"
