from pathlib import Path

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.env_files import ENV_FILE_OVERRIDE_VARIABLE, resolve_env_files


def test_repo_root_env_file_comes_first_and_is_independent_of_the_working_directory() -> None:
    from_service = resolve_env_files(repo_root=Path("/repo"), working_dir=Path("/repo/playground/service"))
    from_cli = resolve_env_files(repo_root=Path("/repo"), working_dir=Path("/repo/generation"))

    assert from_service[0] == Path("/repo/.env")
    assert from_cli[0] == Path("/repo/.env")


def test_working_directory_env_file_is_an_optional_override_after_the_shared_one(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ENV_FILE_OVERRIDE_VARIABLE, raising=False)
    files = resolve_env_files(repo_root=Path("/repo"), working_dir=Path("/repo/playground/service"))

    assert files == (Path("/repo/.env"), Path("/repo/playground/service/.env"))


def test_repo_root_is_not_listed_twice_when_the_process_starts_there(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ENV_FILE_OVERRIDE_VARIABLE, raising=False)
    files = resolve_env_files(repo_root=Path("/repo"), working_dir=Path("/repo"))

    assert files == (Path("/repo/.env"),)


def test_explicit_override_wins_over_both_defaults() -> None:
    files = resolve_env_files(
        repo_root=Path("/repo"),
        working_dir=Path("/repo/playground/service"),
        override="/tmp/ci.env",
    )

    assert files[-1] == Path("/tmp/ci.env").resolve()


def test_explicit_override_is_promoted_instead_of_duplicated() -> None:
    files = resolve_env_files(
        repo_root=Path("/repo"),
        working_dir=Path("/repo/playground/service"),
        override="/repo/.env",
    )

    assert files == (Path("/repo/playground/service/.env"), Path("/repo/.env"))


def test_override_variable_is_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_FILE_OVERRIDE_VARIABLE, "/tmp/from-env.env")

    files = resolve_env_files(repo_root=Path("/repo"), working_dir=Path("/repo"))

    assert files[-1] == Path("/tmp/from-env.env").resolve()


def test_settings_read_model_key_from_the_shared_repo_root_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LITTLEPRESS_MODEL_API_KEY", raising=False)
    shared = tmp_path / ".env"
    shared.write_text("LITTLEPRESS_MODEL_API_KEY=from-repo-root\n", encoding="utf-8")
    settings = InferenceSettings(_env_file=shared)  # type: ignore[call-arg]
    assert settings.api_key is not None
    assert settings.api_key.get_secret_value() == "from-repo-root"


def test_module_dotenv_overrides_only_the_values_it_sets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("LITTLEPRESS_MODEL_API_KEY", "LITTLEPRESS_MODEL", "LITTLEPRESS_MODEL_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    shared = tmp_path / ".env"
    shared.write_text(
        "LITTLEPRESS_MODEL_API_KEY=shared\nLITTLEPRESS_MODEL=fixture\n"
        "LITTLEPRESS_MODEL_BASE_URL=https://endpoint.invalid/v1\n", encoding="utf-8"
    )
    local = tmp_path / "local.env"
    local.write_text("LITTLEPRESS_MODEL_API_KEY=service-local\n", encoding="utf-8")
    settings = InferenceSettings(_env_file=(shared, local))  # type: ignore[call-arg]
    assert settings.api_key is not None
    assert settings.api_key.get_secret_value() == "service-local"
    assert settings.model == "fixture"
