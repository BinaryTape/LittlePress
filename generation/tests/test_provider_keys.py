"""`configured_provider_keys`: the chat endpoint key the configuration supplies, and its source."""

from __future__ import annotations

from pathlib import Path

import pytest

from littlepress_generation import InferenceSettings, configured_provider_keys

KEY_NAMES = (
    "LITTLEPRESS_MODEL_API_KEY", "LITTLEPRESS_MODEL_BASE_URL", "LITTLEPRESS_MODEL",
    "LITTLEPRESS_SECRETS_DIR",
)


@pytest.fixture(autouse=True)
def no_exported_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in KEY_NAMES:
        monkeypatch.delenv(name, raising=False)


def _use_env_file(monkeypatch: pytest.MonkeyPatch, path: Path) -> None:
    monkeypatch.setitem(InferenceSettings.model_config, "env_file", (path,))


def test_the_endpoint_key_is_attributed_to_the_env_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = tmp_path / ".env"
    env.write_text(
        "LITTLEPRESS_MODEL_BASE_URL=https://gateway.example/v1\n"
        "LITTLEPRESS_MODEL=gateway-model\n"
        "LITTLEPRESS_MODEL_API_KEY='endpoint-key'\n",
        encoding="utf-8",
    )
    _use_env_file(monkeypatch, env)

    key = configured_provider_keys()["model"]

    assert (key.value, key.source, key.location) == ("endpoint-key", "env_file", str(env))
    assert "endpoint-key" not in repr(key)


def test_the_environment_wins_over_the_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env = tmp_path / ".env"
    env.write_text("LITTLEPRESS_MODEL_API_KEY=from-file\n", encoding="utf-8")
    _use_env_file(monkeypatch, env)
    monkeypatch.setenv("littlepress_model_api_key", "from-terminal")

    key = configured_provider_keys()["model"]

    assert (key.value, key.source) == ("from-terminal", "environment")


def test_a_changed_env_file_is_read_again_and_a_blank_key_is_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = tmp_path / ".env"
    env.write_text("LITTLEPRESS_MODEL_API_KEY=first\n", encoding="utf-8")
    _use_env_file(monkeypatch, env)
    assert configured_provider_keys()["model"].value == "first"

    env.write_text("LITTLEPRESS_MODEL_API_KEY=\n", encoding="utf-8")

    assert configured_provider_keys() == {}


def test_an_endpoint_that_fails_its_check_still_leaves_the_key_readable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = tmp_path / ".env"
    # Half-edited: the model without its base URL fails InferenceSettings' endpoint check.
    env.write_text("LITTLEPRESS_MODEL=chat\nLITTLEPRESS_MODEL_API_KEY=model-key\n", encoding="utf-8")
    _use_env_file(monkeypatch, env)
    with pytest.raises(ValueError):
        InferenceSettings()

    assert configured_provider_keys()["model"].value == "model-key"


def test_the_voice_and_search_keys_are_not_read_here(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-key")
    monkeypatch.setitem(InferenceSettings.model_config, "env_file", ())

    assert configured_provider_keys() == {}
