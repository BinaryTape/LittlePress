"""Which chat endpoint key this machine's configuration supplies, and where it comes from.

A local studio lists the `.env` endpoint read-only next to endpoints saved through its UI, so
a developer can see that `.env` (or the terminal) already holds one. The value is the one the
settings resolve, with their rules: names in any letter case, a blank `KEY=` that switches the
key off, quotes and `${NAME}` in env files. Only the *source* is worked out here, by finding the
first source (process environment, then env files from the highest priority down, then the
secrets directory) that holds that same value.

The key is read without checking the endpoint: an `.env` saved half-edited must not hide it
(the endpoint check runs where the endpoint is built, on :class:`InferenceSettings`).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
import os
from pathlib import Path
from typing import Literal

# python-dotenv is what pydantic-settings itself parses env files with (one of its dependencies).
from dotenv import dotenv_values
from pydantic import Field, SecretStr
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SecretsSettingsSource,
    SettingsConfigDict,
)

from littlepress_generation.config import InferenceSettings
from littlepress_generation.env_files import secrets_dir


KeyProvider = Literal["model"]
KeySource = Literal["environment", "env_file", "secrets_dir"]


@dataclass(frozen=True, slots=True)
class ProviderKeySpec:
    """One provider key: the settings field it fills and every variable name it is read from."""

    provider: KeyProvider
    #: Field on the reader below.
    field: str
    #: Variable names, highest priority first.
    variables: tuple[str, ...]


PROVIDER_KEYS: tuple[ProviderKeySpec, ...] = (
    ProviderKeySpec("model", "endpoint_api_key", ("LITTLEPRESS_MODEL_API_KEY",)),
)


def provider_key_spec(provider: str) -> ProviderKeySpec | None:
    """The spec for one provider id, or None when the id is not a provider key."""
    return next((spec for spec in PROVIDER_KEYS if spec.provider == provider), None)


@dataclass(frozen=True, slots=True)
class ConfiguredKey:
    """A key the configuration supplies. `location` names the variable, file or directory."""

    provider: KeyProvider
    value: str = field(repr=False)
    source: KeySource
    location: str


class _KeyReader(BaseSettings):
    """The endpoint key, read from the same sources as :class:`InferenceSettings`.

    Only the key: the endpoint fields and their check stay on :class:`InferenceSettings`, so a
    half-edited endpoint never takes the key with it.
    """

    model_config = SettingsConfigDict(
        env_file_encoding="utf-8", extra="ignore", populate_by_name=True, hide_input_in_errors=True
    )

    endpoint_api_key: str | None = Field(default=None, validation_alias="LITTLEPRESS_MODEL_API_KEY")

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        directory = secrets_dir()
        sources = (init_settings, env_settings, dotenv_settings)
        if directory is None:
            return sources
        return (*sources, SecretsSettingsSource(settings_cls, secrets_dir=directory))


def env_files() -> tuple[Path, ...]:
    """The env files the endpoint and its key are read from, lowest priority first."""
    configured = InferenceSettings.model_config.get("env_file")
    if configured is None:
        return ()
    if isinstance(configured, (str, Path)):
        return (Path(configured),)
    return tuple(Path(item) for item in configured)


def _lookup(values: Mapping[str, str | None], names: Iterable[str]) -> str | None:
    wanted = {name.upper() for name in names}
    for key, value in values.items():
        if key.upper() in wanted and value is not None:
            return value
    return None


def _find_source(
    spec: ProviderKeySpec, value: str, files: Sequence[Path], directory: str | None
) -> tuple[KeySource, str]:
    for variable in spec.variables:
        found = _lookup(os.environ, (variable,))
        if found is not None and found.strip() == value:
            return "environment", variable
    for path in reversed(files):
        if not path.is_file():
            continue
        try:
            contents = dotenv_values(path, encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        found = _lookup(contents, spec.variables)
        if found is not None and found.strip() == value:
            return "env_file", str(path)
    if directory:
        return "secrets_dir", directory
    # The value came from somewhere the settings read that is not listed above (it cannot be
    # attributed); calling it the environment is the closest honest answer.
    return "environment", spec.variables[0]


def _text(raw: object) -> str:
    if isinstance(raw, SecretStr):
        raw = raw.get_secret_value()
    return raw.strip() if isinstance(raw, str) else ""


def configured_provider_keys() -> dict[KeyProvider, ConfiguredKey]:
    """The endpoint key the process environment, env files and secrets directory supply.

    Reads the sources again on every call, so a changed `.env` is seen without a restart. Does
    not check the endpoint (`InferenceSettings` does that), so an endpoint that fails its check
    still leaves every key listed.
    """
    files = env_files()
    reader = _KeyReader(_env_file=files or None)  # type: ignore[call-arg]
    directory = secrets_dir()
    keys: dict[KeyProvider, ConfiguredKey] = {}
    for spec in PROVIDER_KEYS:
        value = _text(getattr(reader, spec.field))
        if not value:
            continue
        source, location = _find_source(spec, value, files, directory)
        keys[spec.provider] = ConfiguredKey(spec.provider, value, source, location)
    return keys


__all__ = [
    "ConfiguredKey",
    "KeyProvider",
    "KeySource",
    "PROVIDER_KEYS",
    "ProviderKeySpec",
    "configured_provider_keys",
    "env_files",
    "provider_key_spec",
]
