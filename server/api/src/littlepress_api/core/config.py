import os
from pathlib import Path
from typing import Any

from pydantic import Field
from pydantic.fields import FieldInfo
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SecretsSettingsSource,
    SettingsConfigDict,
)

from littlepress_api.core.versioning import load_workflow_version


def _default_data_dir() -> Path:
    return Path.home() / ".littlepress"


class _ArgumentsByAlias(PydanticBaseSettingsSource):
    """Keyword arguments, keyed the way the environment spells them.

    A field read from an unprefixed variable (`token` from `LITTLEPRESS_TOKEN`) arrives from the
    environment under its alias. Left under the field name, an argument would lose to that alias
    during validation, so `Settings(token=...)` would be ignored whenever the variable is set.
    """

    def __init__(self, settings_cls: type[BaseSettings], arguments: PydanticBaseSettingsSource):
        super().__init__(settings_cls)
        self._arguments = arguments

    def get_field_value(self, field: FieldInfo, field_name: str) -> tuple[Any, str, bool]:
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        values: dict[str, Any] = {}
        for key, value in self._arguments().items():
            field = self.settings_cls.model_fields.get(key)
            alias = field.validation_alias if field is not None else None
            values[alias if isinstance(alias, str) else key] = value
        return values


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="LITTLEPRESS_CLOUD_",
        extra="ignore",
        populate_by_name=True,
        # A refusal at startup must not print the input: the token is in it.
        hide_input_in_errors=True,
    )

    # The one shared secret every route except `GET /health` requires, as
    # `Authorization: Bearer <token>`. The same `LITTLEPRESS_TOKEN` the Playground service and
    # Atlas read, hence no CLOUD prefix. Unset, the server makes one and keeps it in
    # `<data_dir>/token` (`littlepress_api.core.token`), and then only listens on loopback.
    token: str | None = Field(
        default=None, min_length=16, validation_alias="LITTLEPRESS_TOKEN", repr=False
    )
    # Where a generated token is kept for other local processes to read.
    data_dir: Path = Field(
        default_factory=_default_data_dir, validation_alias="LITTLEPRESS_DATA_DIR"
    )
    # A developer's studio (`./scripts/dev.sh`): list, save and test the selected provider keys,
    # and follow `.env` and the saved keys without a restart. Off for deployments, whose keys
    # belong to their environment (secrets, mounted files) and change only on redeploy.
    local_key_management: bool = Field(
        default=False, validation_alias="LITTLEPRESS_LOCAL_KEY_MANAGEMENT"
    )
    env: str = "local"
    workflow_version: str = Field(default_factory=load_workflow_version)
    event_retention_limit: int = Field(default=128, ge=8, le=4096)
    # Runs live in this process's memory only. A finished run is kept this long after it last
    # changed, and at most this many runs are kept (the oldest finished first; unfinished runs
    # never go). Memory grows with what is kept: a large Report keeps its request, events and
    # artifact, so lower the count, or give the container memory to match, for big reports.
    run_retention_count: int = Field(default=500, ge=10, le=100_000)
    run_retention_hours: float = Field(default=24.0, gt=0, le=720)
    # Longest a synchronous POST /v1/widget-generations waits before answering 202.
    sync_wait_seconds: float = Field(default=30.0, ge=1.0, le=120.0)
    # The same for POST /v1/report-generations. One report takes tens of seconds to a few
    # minutes, and Report customers want one POST that answers with the report, so the wait
    # is longer (backend design section 11.4). `Prefer: wait=<seconds>` can only lower it.
    report_sync_wait_seconds: float = Field(default=300.0, ge=1.0, le=600.0)
    # How long shutdown waits for in-flight generations before cancelling them hard.
    #
    # The container runtime sends SIGTERM and then SIGKILL after its own stop timeout,
    # whatever the process is doing. Everything after the signal, this wait and the
    # interpreter exiting, has to fit inside that timeout. The small default suits a runtime
    # with Docker's 10-second default; the on-prem bundle sets 120 with a 150-second
    # stop_grace_period (docs/backend-design.md section 6).
    shutdown_grace_seconds: float = Field(default=5.0, ge=0.0, le=120.0)
    # A private operator control, hence no CLOUD prefix: keep each run's model output and
    # checks for `/internal/diagnostics/runs/{run_id}`, behind the same token.
    internal_diagnostics_enabled: bool = Field(
        default=False,
        validation_alias="LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED",
    )
    # `POST /internal/aegis-programs` for the Playground's Aegis Live, behind the same token. Off by
    # default; when off the route does not exist. Hence no CLOUD prefix, like diagnostics.
    aegis_programs_enabled: bool = Field(
        default=False, validation_alias="LITTLEPRESS_AEGIS_PROGRAMS_ENABLED"
    )
    # Prometheus `/metrics` (aggregate counters and histograms only), behind the same token. Off
    # by default; when off the route does not exist. Hence no CLOUD prefix, like diagnostics.
    metrics_enabled: bool = Field(default=False, validation_alias="LITTLEPRESS_METRICS_ENABLED")

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """Also read one secret per file from `LITTLEPRESS_SECRETS_DIR` when it is set.

        The same directory the model key comes from (Generation Core's `InferenceSettings`
        reads it too): each file is named after its variable, for example
        `LITTLEPRESS_TOKEN`, which is how docker compose and Kubernetes mount secrets.
        Environment variables win over it.
        """
        arguments = _ArgumentsByAlias(settings_cls, init_settings)
        directory = os.environ.get("LITTLEPRESS_SECRETS_DIR", "").strip()
        if not directory:
            return arguments, env_settings, dotenv_settings
        return (
            arguments,
            env_settings,
            dotenv_settings,
            SecretsSettingsSource(settings_cls, secrets_dir=directory),
        )
