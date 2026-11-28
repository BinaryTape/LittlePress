from pathlib import Path

import pytest
from pydantic import ValidationError

from littlepress_generation.config import InferenceSettings
from littlepress_generation.report.workflow import report_settings


def test_no_model_means_offline() -> None:
    settings = InferenceSettings.model_construct()
    assert settings.provider == "deterministic"


@pytest.mark.parametrize(
    "variable",
    [
        "LITTLEPRESS_REPORT_MODEL",
        "LITTLEPRESS_MODEL_REASONING_EFFORT",
        "LITTLEPRESS_REPORT_REASONING_EFFORT",
    ],
)
def test_model_options_require_a_base_url_and_model(
    variable: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(variable, "fixture")
    monkeypatch.delenv("LITTLEPRESS_MODEL_BASE_URL", raising=False)
    monkeypatch.delenv("LITTLEPRESS_MODEL", raising=False)
    with pytest.raises(ValidationError, match="LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL"):
        InferenceSettings(_env_file=None)  # type: ignore[call-arg]


def test_model_is_independent_of_the_report_override() -> None:
    settings = InferenceSettings(
        base_url="http://127.0.0.1:1234/v1", model="short", reasoning_effort="none",
        report_model="long", report_reasoning_effort="low",
    )
    assert settings.provider == "chat_completions"
    assert settings.model == "short"
    assert settings.reasoning_effort == "none"
    report = report_settings(settings)
    assert report.model == "long"
    assert report.reasoning_effort == "low"
    assert report.timeout_seconds == 600
    assert report.max_output_tokens == 48_000


def test_secrets_file_and_environment_precedence(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    (tmp_path / "LITTLEPRESS_MODEL_API_KEY").write_text("fixture-file-key\n")
    monkeypatch.setenv("LITTLEPRESS_SECRETS_DIR", str(tmp_path))
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "http://127.0.0.1:1234/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "local")
    settings = InferenceSettings()
    assert settings.api_key is not None
    assert settings.api_key.get_secret_value().strip() == "fixture-file-key"
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "fixture-environment-key")
    settings = InferenceSettings()
    assert settings.api_key is not None
    assert settings.api_key.get_secret_value() == "fixture-environment-key"


def test_a_refusal_at_startup_does_not_print_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    key = "fixture-secret-0123456789"
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", key)
    with pytest.raises(ValidationError, match="LITTLEPRESS_MODEL_BASE_URL") as caught:
        InferenceSettings(base_url="ftp://example.invalid", model="fixture")
    assert key not in str(caught.value)
