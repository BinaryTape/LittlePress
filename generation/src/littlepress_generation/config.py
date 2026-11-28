"""Configuration for the offline engine and OpenAI-compatible text generation."""

from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SecretsSettingsSource,
    SettingsConfigDict,
)

from littlepress_generation.env_files import resolve_env_files, secrets_dir
from littlepress_generation.versioning import load_workflow_version


class InferenceSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=resolve_env_files(),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
        hide_input_in_errors=True,
    )

    base_url: str | None = Field(default=None, validation_alias="LITTLEPRESS_MODEL_BASE_URL")
    api_key: SecretStr | None = Field(default=None, validation_alias="LITTLEPRESS_MODEL_API_KEY")
    model: str | None = Field(default=None, validation_alias="LITTLEPRESS_MODEL")
    reasoning_effort: str | None = Field(
        default=None, validation_alias="LITTLEPRESS_MODEL_REASONING_EFFORT"
    )
    report_model: str | None = Field(default=None, validation_alias="LITTLEPRESS_REPORT_MODEL")
    report_reasoning_effort: str | None = Field(
        default=None, validation_alias="LITTLEPRESS_REPORT_REASONING_EFFORT"
    )
    workflow_version: str = Field(default_factory=load_workflow_version)
    timeout_seconds: float = Field(default=120.0, gt=0)
    max_output_tokens: int = Field(default=6000, ge=1)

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

    @field_validator(
        "base_url", "model", "reasoning_effort", "report_model", "report_reasoning_effort",
        mode="before",
    )
    @classmethod
    def trim_text(cls, value: object) -> object:
        return (value.strip() or None) if isinstance(value, str) else value

    @field_validator("api_key", mode="before")
    @classmethod
    def strip_key(cls, value: object) -> object:
        return (value.strip() or None) if isinstance(value, str) else value

    @model_validator(mode="after")
    def validate_endpoint(self) -> "InferenceSettings":
        if self.base_url is None:
            if any((self.model, self.reasoning_effort, self.report_model, self.report_reasoning_effort)):
                raise ValueError("Set LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL to use model generation.")
            return self
        if self.model is None:
            raise ValueError("Set LITTLEPRESS_MODEL to use the configured model endpoint.")
        url = urlsplit(self.base_url)
        if (
            url.scheme not in {"http", "https"}
            or not url.hostname
            or url.username is not None
            or url.password is not None
            or url.query
            or url.fragment
        ):
            raise ValueError("LITTLEPRESS_MODEL_BASE_URL must be an HTTP(S) API base URL.")
        return self

    @property
    def provider(self) -> Literal["deterministic", "chat_completions"]:
        return "chat_completions" if self.base_url is not None else "deterministic"


def configured_model(settings: InferenceSettings) -> str | None:
    return settings.model


def configured_max_output_tokens(settings: InferenceSettings) -> int | None:
    return settings.max_output_tokens if settings.model is not None else None
