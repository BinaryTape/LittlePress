"""Aegis uses the configured text model and independent voice/search keys."""

from pathlib import Path

import pytest

from littlepress_playground.aegis_live import config


@pytest.fixture(autouse=True)
def clean_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "LITTLEPRESS_MODEL_BASE_URL", "LITTLEPRESS_MODEL", "LITTLEPRESS_MODEL_API_KEY",
        "LITTLEPRESS_MODEL_REASONING_EFFORT", "OPENAI_API_KEY", "GEMINI_API_KEY",
        "DEEPSEEK_API_KEY", "LITTLEPRESS_SECRETS_DIR",
    ):
        monkeypatch.delenv(name, raising=False)


def test_reading_chat_settings_does_not_enable_voice(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "https://api.openai.com/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "text-model")
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", " test-key ")
    monkeypatch.setenv("LITTLEPRESS_MODEL_REASONING_EFFORT", "low")
    settings = config.load_settings()

    assert settings.primary is not None
    assert settings.primary.completions_url == "https://api.openai.com/v1/chat/completions"
    assert settings.primary.headers == {"Authorization": "Bearer test-key"}
    assert settings.primary.request_body(max_tokens=8) == {
        "model": "text-model", "reasoning_effort": "low", "max_completion_tokens": 8,
    }
    assert settings.fallback is None
    assert (settings.openai_api_key, settings.gemini_api_key, settings.deepseek_api_key) == (None,) * 3


def test_the_environment_wins_over_the_secrets_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    (tmp_path / "DEEPSEEK_API_KEY").write_text("synthetic-mounted\n")
    monkeypatch.setenv("LITTLEPRESS_SECRETS_DIR", str(tmp_path))
    assert config.load_settings().deepseek_api_key == "synthetic-mounted"

    monkeypatch.setenv("DEEPSEEK_API_KEY", "synthetic-env")
    assert config.load_settings().deepseek_api_key == "synthetic-env"
    monkeypatch.setenv("DEEPSEEK_API_KEY", "  ")
    assert config.load_settings().deepseek_api_key is None


def test_local_endpoint_can_run_without_a_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "http://127.0.0.1:1234/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "local")
    settings = config.load_settings()

    assert settings.primary is not None
    assert settings.primary.headers == {}
    assert settings.primary.request_body(max_tokens=8) == {"model": "local", "max_tokens": 8}
