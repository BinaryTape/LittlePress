"""Local endpoint management: the chat endpoint a developer's studio generates through.

On only with `LITTLEPRESS_LOCAL_KEY_MANAGEMENT=true` (`./scripts/dev.sh` sets it). The
candidates are the endpoint the configuration supplies (`.env`, the terminal, the secrets
directory: read-only here) and the endpoints saved through the studio
(`<data dir>/provider-keys.json`); exactly one of them is selected, the last one picked.

Generation runs through one OpenAI-compatible chat endpoint (see
`server/README.md`). A candidate (provider `model`) is a whole endpoint: base URL,
model and key, plus a Report model and reasoning effort when `.env` sets them. Studio Settings
is where endpoints are configured; an endpoint in `.env` (`LITTLEPRESS_MODEL_BASE_URL` and friends) is listed
read-only for compatibility. The selected endpoint is used as it is, never merged field by
field with `.env`. The manager reads the configuration again about once a second (`watch`);
when anything changed it builds `InferenceSettings` from the selected endpoint. The models are
that endpoint's widget and report model ids. A run keeps the generator it resolved when it was
accepted. The Aegis assistant's voice and search keys are not managed here: the Playground reads
them from its environment.

When the configuration or the key file cannot be read, the previous keys, selection and endpoint
stay in use and `error` says why; writes are refused until the key file can be read again.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
import hashlib
import logging
import os
from pathlib import Path
import threading
import time
from typing import Any, Literal

from littlepress_generation import (
    PROVIDER_KEYS,
    ConfiguredKey,
    InferenceSettings,
    ProbeStatus,
    checked_at,
    configured_provider_keys,
    env_files,
    probe_provider_key,
)
from pydantic import SecretStr, ValidationError

from littlepress_api.local_keys.store import (
    STORE_FILE_NAME,
    KeyStore,
    KeyStoreError,
    SavedEndpoint,
    SavedKey,
    StoredKeys,
    configured_key_id,
)

logger = logging.getLogger(__name__)

WATCH_INTERVAL_SECONDS = 1.0
KeyOrigin = Literal["environment", "env_file", "secrets_dir", "saved"]
EndpointSource = Literal["environment", "selected"]


@dataclass(frozen=True, slots=True)
class KeyHealth:
    """The last thing a provider said about one key (see `probe`)."""

    status: ProbeStatus
    model_count: int | None
    message: str | None
    checked_at: str


@dataclass(frozen=True, slots=True)
class KeyEntry:
    id: str
    provider: str
    origin: KeyOrigin
    #: Where a configured key comes from: a variable name, an env file or the secrets directory.
    location: str | None
    label: str | None
    #: The last four characters, for telling keys apart; None for keys too short to show any.
    hint: str | None
    created_at: str | None
    selected: bool
    #: None until this process asked the provider about this key.
    health: KeyHealth | None = None
    #: For a chat endpoint (`model`): where it is and which models it runs. Never the key.
    endpoint: SavedEndpoint | None = None


@dataclass(frozen=True, slots=True)
class KeyListing:
    revision: int
    providers: dict[str, tuple[KeyEntry, ...]]
    #: The models the live endpoint exposes: its widget model, then its report model.
    models: tuple[str, ...]
    #: Whether the endpoint in use is the one in `.env` or one saved in the studio.
    endpoint_source: EndpointSource
    #: Why the latest configuration could not be used (the previous endpoint stays), if it failed.
    error: str | None


def _hint(value: str) -> str | None:
    return value[-4:] if len(value) >= 12 else None


def _value_fingerprint(value: str, endpoint: SavedEndpoint | None = None) -> str:
    """What a probe result belongs to: the value it was tested with and, for a chat endpoint,
    where it was asked.

    A configured key keeps its id when `.env` changes it, so the value is part of the key here:
    a rotated key (or a moved endpoint) starts out unchecked rather than inheriting the old
    answer. Two keyless endpoints are told apart by their address.
    """
    where = f"{endpoint.base_url}\n{endpoint.model}\n" if endpoint is not None else ""
    return hashlib.sha256(f"{where}{value}".encode("utf-8")).hexdigest()[:16]


def _display_path(path: str) -> str:
    home = str(Path.home())
    return "~" + path[len(home):] if path.startswith(home + "/") else path


def _stat(path: Path | None) -> tuple[str, int, int] | None:
    if path is None:
        return None
    try:
        info = path.stat()
    except OSError:
        return (str(path), -1, -1)
    return (str(path), info.st_mtime_ns, info.st_size)


#: Every endpoint field by the name the environment uses. Given by these names, they replace
#: the environment's values (by field name, the environment's alias would still win).
_ENDPOINT_FIELDS = {
    "base_url": "LITTLEPRESS_MODEL_BASE_URL",
    "model": "LITTLEPRESS_MODEL",
    "reasoning_effort": "LITTLEPRESS_MODEL_REASONING_EFFORT",
    "report_model": "LITTLEPRESS_REPORT_MODEL",
    "report_reasoning_effort": "LITTLEPRESS_REPORT_REASONING_EFFORT",
    "api_key": "LITTLEPRESS_MODEL_API_KEY",
}


def endpoint_settings(endpoint: SavedEndpoint | None, key: str = "") -> InferenceSettings:
    """`InferenceSettings` for exactly this endpoint and key (none: no live endpoint at all).

    Every endpoint field is given, so nothing of the `.env` endpoint is mixed in; the rest
    (timeouts, workflow version) is the deployment's. Raises the settings' own errors for an
    endpoint they refuse (a base URL that is not http(s), for example).
    """
    values: dict[str, Any] = dict.fromkeys(_ENDPOINT_FIELDS)
    if endpoint is not None:
        values.update(
            base_url=endpoint.base_url,
            model=endpoint.model,
            report_model=endpoint.report_model,
            reasoning_effort=endpoint.reasoning_effort,
            api_key=SecretStr(key) if key else None,
        )
    return InferenceSettings(**{_ENDPOINT_FIELDS[name]: value for name, value in values.items()})


def _env_endpoint(settings: InferenceSettings) -> SavedEndpoint | None:
    if settings.base_url is None or settings.model is None:
        return None
    return SavedEndpoint(
        base_url=settings.base_url,
        model=settings.model,
        report_model=settings.report_model,
        reasoning_effort=settings.reasoning_effort,
    )


def _env_endpoint_key(key: ConfiguredKey | None) -> ConfiguredKey:
    """The `.env` endpoint as a configured entry: its key (maybe none) and where it is set."""
    if key is not None:
        return key
    if any(name.upper() == "LITTLEPRESS_MODEL_BASE_URL" for name in os.environ):
        return ConfiguredKey("model", "", "environment", "LITTLEPRESS_MODEL_BASE_URL")
    files = [path for path in env_files() if path.is_file()]
    if files:
        return ConfiguredKey("model", "", "env_file", str(files[-1]))
    return ConfiguredKey("model", "", "environment", "LITTLEPRESS_MODEL_BASE_URL")


def _settings_digest(settings: InferenceSettings | None) -> str | None:
    """Every endpoint setting (the key aside: the selection covers it), for change detection."""
    if settings is None:
        return None
    dumped = settings.model_dump_json(exclude={"api_key"})
    return hashlib.sha256(dumped.encode("utf-8")).hexdigest()


def _model_ids(settings: InferenceSettings) -> tuple[str, ...]:
    if settings.base_url is None:
        return ()
    return tuple(
        dict.fromkeys(model for model in (settings.model, settings.report_model or settings.model) if model)
    )


class LocalKeyManager:
    def __init__(self, data_dir: Path) -> None:
        self.store = KeyStore(data_dir / STORE_FILE_NAME)
        self._lock = threading.RLock()
        self._fingerprint: object = None
        self._snapshot: object = None
        # Starts at this process's start time, not 0: a client that outlives a server restart
        # (the Playground service's Aegis compares revisions for equality) must not take the
        # new process's revision for one it already applied.
        self._revision = time.time_ns() // 1_000_000
        self._configured: dict[str, ConfiguredKey] = {}
        #: The endpoint `.env` describes, read-only here; None when it describes none.
        self._env_endpoint: SavedEndpoint | None = None
        self._env_settings: InferenceSettings | None = None
        self._stored = StoredKeys()
        self._settings: InferenceSettings | None = None
        self._models: tuple[str, ...] = ()
        self._endpoint_source: EndpointSource = "environment"
        self._error: str | None = None
        self._listeners: list[Callable[[InferenceSettings | None, tuple[str, ...]], None]] = []
        #: What the provider said about a key: (provider, key value fingerprint) -> answer, for
        #: this process only. A rotated key has a new fingerprint and starts out unchecked.
        self._health: dict[tuple[str, str], KeyHealth] = {}

    @property
    def settings(self) -> InferenceSettings | None:
        return self._settings

    @property
    def models(self) -> tuple[str, ...]:
        return self._models

    @property
    def endpoint_source(self) -> EndpointSource:
        return self._endpoint_source

    def on_change(
        self, listener: Callable[[InferenceSettings | None, tuple[str, ...]], None]
    ) -> None:
        """Call `listener` with the new settings and model ids after every change."""
        self._listeners.append(listener)

    def _fingerprint_now(self) -> object:
        return (
            tuple(_stat(path) for path in env_files()),
            _stat(self.store.path),
        )

    def refresh(self, *, force: bool = False) -> bool:
        """Read the configuration again when a watched file changed. True when key selection or
        the endpoint changed. The first call raises when the configured endpoint cannot be read,
        as startup without this manager would."""
        with self._lock:
            fingerprint = self._fingerprint_now()
            if not force and fingerprint == self._fingerprint:
                return False
            first = self._fingerprint is None
            self._fingerprint = fingerprint
            errors: list[str] = []
            try:
                configured = {str(provider): key for provider, key in configured_provider_keys().items()}
            except (ValidationError, ValueError) as exc:
                configured = dict(self._configured)
                errors.append(f"The key configuration cannot be read: {_safe_message(exc)}")
            else:
                env_key = configured.pop("model", None)
                try:
                    env_settings = InferenceSettings()
                except (ValidationError, ValueError) as exc:
                    # The `.env` endpoint stays what it last was, its key with it, so the
                    # address and the key never come from two versions of the file. A saved
                    # endpoint is unaffected.
                    errors.append(f"The endpoint in .env cannot be read: {_safe_message(exc)}")
                    previous = self._configured.get("model")
                    if previous is not None:
                        configured["model"] = previous
                else:
                    self._env_settings = env_settings
                    self._env_endpoint = _env_endpoint(env_settings)
                    # A `.env` key without a `.env` endpoint has nothing to run on: only a whole
                    # endpoint is a candidate.
                    if self._env_endpoint is not None:
                        configured["model"] = _env_endpoint_key(env_key)
            try:
                stored = self.store.load()
            except KeyStoreError as exc:
                stored = self._stored
                errors.append(f"{exc} Fix or remove it; saving keys is off until then.")
            selected = self._selected_values(configured, stored)
            settings = self._settings
            models = self._models
            endpoint_source = self._endpoint_source
            selected_endpoint_id = _selected_id("model", configured, stored)
            try:
                if selected_endpoint_id is None:
                    built = endpoint_settings(None)
                elif selected_endpoint_id == configured_key_id("model"):
                    built = endpoint_settings(self._env_endpoint, selected.get("model", ""))
                else:
                    saved = next(key for key in stored.keys if key.id == selected_endpoint_id)
                    built = endpoint_settings(saved.endpoint, saved.value)
            except (ValidationError, ValueError) as exc:
                if first:
                    raise
                errors.append(f"The selected endpoint cannot be used: {_safe_message(exc)}")
            else:
                settings = built
                models = _model_ids(built)
                endpoint_source = (
                    "selected"
                    if selected_endpoint_id not in (None, configured_key_id("model"))
                    else "environment"
                )
            error = " ".join(errors) or None
            self._configured = configured
            self._stored = stored
            self._prune_health()
            self._error = error
            snapshot = (
                tuple(sorted(selected.items())),
                tuple(sorted((key.provider, key.source, key.location) for key in configured.values())),
                tuple((key.id, key.label) for key in stored.keys),
                models,
                endpoint_source,
                _settings_digest(settings),
                error,
            )
            if snapshot == self._snapshot:
                return False
            self._snapshot = snapshot
            self._revision += 1
            changed = settings is not self._settings or models != self._models
            self._settings = settings
            self._models = models
            self._endpoint_source = endpoint_source
            if changed:
                logger.info(
                    "event=local_keys.endpoint_loaded models=%d revision=%d source=%s",
                    len(models), self._revision, endpoint_source,
                )
                # Under the lock, so two refreshes hand their endpoints over in the order they
                # committed them; a failing listener never undoes the commit or the others.
                for listener in self._listeners:
                    try:
                        listener(settings, models)
                    except Exception:  # noqa: BLE001 - the next change rebinds again
                        logger.exception("event=local_keys.listener_failed revision=%d", self._revision)
        return True

    async def watch(self, stop: asyncio.Event, interval: float = WATCH_INTERVAL_SECONDS) -> None:
        while not stop.is_set():
            try:
                await asyncio.to_thread(self.refresh)
            except Exception:  # noqa: BLE001 - keep watching; the next change may fix it
                logger.exception("event=local_keys.refresh_failed")
            try:
                await asyncio.wait_for(stop.wait(), timeout=interval)
            except TimeoutError:
                pass

    @staticmethod
    def _selected_values(
        configured: Mapping[str, ConfiguredKey], stored: StoredKeys
    ) -> dict[str, str]:
        values: dict[str, str] = {}
        for spec in PROVIDER_KEYS:
            entry = _selected_entry(spec.provider, configured, stored)
            if entry:  # a keyless endpoint has no key to hand out
                values[spec.provider] = entry
        return values

    def _endpoint_of(self, provider: str, key_id: str) -> SavedEndpoint | None:
        """Where a listed chat endpoint is; None for any other provider's key."""
        if provider != "model":
            return None
        if key_id == configured_key_id(provider):
            return self._env_endpoint
        return next((key.endpoint for key in self._stored.keys if key.id == key_id), None)

    def _prune_health(self) -> None:
        """Forget what a provider said about keys that are gone: a removed key, a cleared `.env`."""
        live: set[tuple[str, str]] = {
            (
                spec.provider,
                _value_fingerprint(
                    configured.value,
                    self._endpoint_of(spec.provider, configured_key_id(spec.provider)),
                ),
            )
            for spec in PROVIDER_KEYS
            if (configured := self._configured.get(spec.provider)) is not None
        }
        live.update(
            (key.provider, _value_fingerprint(key.value, key.endpoint)) for key in self._stored.keys
        )
        for entry in [item for item in self._health if item not in live]:
            del self._health[entry]

    def _health_of(
        self, provider: str, value: str, endpoint: SavedEndpoint | None = None
    ) -> KeyHealth | None:
        return self._health.get((provider, _value_fingerprint(value, endpoint)))

    def _value_of(self, provider: str, key_id: str) -> str | None:
        """The key behind `key_id` for `provider`, or None when no such key is listed."""
        configured = self._configured.get(provider)
        if configured is not None and key_id == configured_key_id(provider):
            return configured.value
        return next(
            (key.value for key in self._stored.keys if key.id == key_id and key.provider == provider),
            None,
        )

    def probe(
        self,
        provider: str,
        *,
        value: str | None = None,
        key_id: str | None = None,
        endpoint: SavedEndpoint | None = None,
    ) -> KeyHealth | None:
        """Ask `provider` whether it accepts a key: the one in `value`, else the listed `key_id`.

        For the chat endpoint, `endpoint` says where to ask about a value not saved yet; a listed
        endpoint is asked where it is. A listed key keeps its answer until the key (or the
        endpoint's address) changes, so a page showing the settings does not ask again on every
        poll. The call itself runs outside the lock: the watcher and the listings must not wait
        on a provider that is slow to answer. None when `key_id` names no key of `provider`.
        Raises the settings' errors for an `endpoint` they refuse.
        """
        with self._lock:
            self.refresh()
            if value is None:
                if key_id is None:
                    return None
                value = self._value_of(provider, key_id)
                if value is None:
                    return None
                endpoint = self._endpoint_of(provider, key_id)
            tested = value
            settings = self._settings
        if provider == "model":
            # Asked where this endpoint is, never where the selected one is. Listing its models
            # needs no model yet; the placeholder only lets the address be checked (http(s)).
            settings = endpoint_settings(
                None if endpoint is None else replace(endpoint, model=endpoint.model or "-")
            )
        result = probe_provider_key(provider, tested, settings=settings)
        health = KeyHealth(
            result.status, result.model_count, result.message, checked_at()
        )
        with self._lock:
            self._health[(provider, _value_fingerprint(tested, endpoint))] = health
        logger.info(
            "event=local_keys.probed provider=%s status=%s", provider, health.status
        )
        return health

    def listing(self) -> KeyListing:
        with self._lock:
            providers: dict[str, tuple[KeyEntry, ...]] = {}
            for spec in PROVIDER_KEYS:
                selected_id = _selected_id(spec.provider, self._configured, self._stored)
                entries: list[KeyEntry] = []
                configured = self._configured.get(spec.provider)
                if configured is not None:
                    location = (
                        _display_path(configured.location)
                        if configured.source != "environment"
                        else configured.location
                    )
                    key_id = configured_key_id(spec.provider)
                    entries.append(
                        KeyEntry(
                            id=key_id, provider=spec.provider, origin=configured.source,
                            location=location, label=None, hint=_hint(configured.value),
                            created_at=None, selected=key_id == selected_id,
                            health=self._health_of(
                                spec.provider, configured.value, self._endpoint_of(spec.provider, key_id)
                            ),
                            endpoint=self._endpoint_of(spec.provider, key_id),
                        )
                    )
                for key in self._stored.keys:
                    if key.provider != spec.provider:
                        continue
                    entries.append(
                        KeyEntry(
                            id=key.id, provider=key.provider, origin="saved", location=None,
                            label=key.label, hint=_hint(key.value), created_at=key.created_at,
                            selected=key.id == selected_id,
                            health=self._health_of(key.provider, key.value, key.endpoint),
                            endpoint=key.endpoint,
                        )
                    )
                providers[spec.provider] = tuple(entries)
            return KeyListing(
                revision=self._revision,
                providers=providers,
                models=self._models,
                endpoint_source=self._endpoint_source,
                error=self._error,
            )

    def selected_endpoint(self) -> tuple[int, InferenceSettings | None]:
        """The revision and the endpoint in use, with its own key: while a broken `.env` keeps the
        previous endpoint, its key stays with it, so a consumer never pairs one endpoint's address
        with another's key."""
        with self._lock:
            return self._revision, self._settings

    def _writable(self) -> None:
        """Refuse a write while the key file cannot be read (`KeyStoreError`)."""
        self.refresh()
        self.store.load()

    def add(
        self, provider: str, value: str, label: str | None, endpoint: SavedEndpoint | None = None
    ) -> SavedKey:
        """Save a key, or for `model` a whole endpoint, and select it. Raises the settings' own
        errors for an endpoint they refuse, before anything is written."""
        if (provider == "model") != (endpoint is not None):
            raise ValueError("A chat endpoint is saved with its base URL and model, a key without.")
        if endpoint is not None:
            endpoint_settings(endpoint, value)
        with self._lock:
            self._writable()
            key = self.store.add(provider, value, label, endpoint)
            self.refresh(force=True)
            return key

    def select(self, provider: str, key_id: str) -> bool:
        """Select a key; False when `key_id` is not one of the provider's keys."""
        with self._lock:
            self._writable()
            ids = {
                entry.id for entry in self.listing().providers.get(provider, ())
            }
            if key_id not in ids:
                return False
            self.store.select(provider, key_id)
            self.refresh(force=True)
            return True

    def remove(self, key_id: str) -> bool:
        with self._lock:
            self._writable()
            removed = self.store.remove(key_id)
            self.refresh(force=True)
            return removed is not None


def _selected_id(
    provider: str, configured: Mapping[str, ConfiguredKey], stored: StoredKeys
) -> str | None:
    """The selected key's id: the one picked if it still exists, else the configured key, else
    the most recently saved key."""
    candidates = [configured_key_id(provider)] if provider in configured else []
    candidates += [key.id for key in stored.keys if key.provider == provider]
    picked = stored.selected.get(provider)
    if picked in candidates:
        return picked
    if provider in configured:
        return configured_key_id(provider)
    return candidates[-1] if candidates else None


def _selected_entry(
    provider: str, configured: Mapping[str, ConfiguredKey], stored: StoredKeys
) -> str | None:
    key_id = _selected_id(provider, configured, stored)
    if key_id is None:
        return None
    if key_id == configured_key_id(provider):
        return configured[provider].value
    return next(key.value for key in stored.keys if key.id == key_id)


def _safe_message(exc: Exception) -> str:
    """A configuration error without input values (settings errors hide them already)."""
    if isinstance(exc, ValidationError):
        first = exc.errors(include_url=False, include_context=False, include_input=False)[0]
        location = ".".join(str(part) for part in first["loc"]) or "settings"
        return f"{location}: {first['msg']}"
    return str(exc)


__all__ = ["KeyEntry", "KeyListing", "LocalKeyManager", "endpoint_settings", "WATCH_INTERVAL_SECONDS"]
