"""Provider keys a developer saved through the local studio, kept in `<data dir>/provider-keys.json`.

A saved `model` entry is a whole chat endpoint: base URL, model, optional Report model and
reasoning effort, and its key (which may be empty for a gateway that needs none).

The file is written readable by this user only (mode 0600), like the local token. It holds the
saved keys and, per provider, which key is selected: a saved key's id or the configured key's
id (`env-<provider>`, the key `.env` or the terminal supplies). Keys from `.env` and the
terminal are never copied into it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
import logging
from pathlib import Path
import secrets
from typing import Any

from littlepress_api.core.token import write_private

logger = logging.getLogger(__name__)

STORE_FILE_NAME = "provider-keys.json"
STORE_VERSION = 1


def configured_key_id(provider: str) -> str:
    """The id of the key `.env`, the terminal or the secrets directory supplies for `provider`."""
    return f"env-{provider}"


@dataclass(frozen=True, slots=True)
class SavedEndpoint:
    """Where a saved chat endpoint is and which models it runs; its key is the entry's value."""

    base_url: str
    model: str
    report_model: str | None = None
    reasoning_effort: str | None = None

    def as_dict(self) -> dict[str, str | None]:
        return {
            "base_url": self.base_url,
            "model": self.model,
            "report_model": self.report_model,
            "reasoning_effort": self.reasoning_effort,
        }


@dataclass(frozen=True, slots=True)
class SavedKey:
    id: str
    provider: str
    value: str = field(repr=False)
    label: str | None
    created_at: str
    #: Set for `model` entries, None for every other provider.
    endpoint: SavedEndpoint | None = None


def _endpoint(raw: object) -> SavedEndpoint | None:
    if raw is None:
        return None
    item = dict(raw)  # type: ignore[call-overload]
    optional = {
        name: str(item[name]) if item.get(name) else None
        for name in ("report_model", "reasoning_effort")
    }
    return SavedEndpoint(base_url=str(item["base_url"]), model=str(item["model"]), **optional)


@dataclass(frozen=True, slots=True)
class StoredKeys:
    keys: tuple[SavedKey, ...] = ()
    #: provider -> selected key id
    selected: dict[str, str] = field(default_factory=dict)


class KeyStoreError(Exception):
    """The key file exists but cannot be read. Never carries the file's content."""


class KeyStore:
    def __init__(self, path: Path) -> None:
        self.path = path

    def load(self) -> StoredKeys:
        """The saved keys; none when the file does not exist yet.

        Raises `KeyStoreError` for a file that exists but cannot be read or parsed: treating it
        as empty would hide the keys, and the next write would overwrite them.
        """
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return StoredKeys()
        except (OSError, UnicodeError) as exc:
            logger.warning("event=local_keys.unreadable path=%s error=%s", self.path, type(exc).__name__)
            raise KeyStoreError(f"{self.path.name} cannot be read ({type(exc).__name__}).") from None
        try:
            document: Any = json.loads(raw)
            keys = tuple(
                SavedKey(
                    id=str(item["id"]),
                    provider=str(item["provider"]),
                    value=str(item["value"]),
                    label=str(item["label"]) if item.get("label") else None,
                    created_at=str(item.get("created_at") or ""),
                    endpoint=_endpoint(item.get("endpoint")),
                )
                for item in document.get("keys", [])
            )
            if any((key.provider == "model") != (key.endpoint is not None) for key in keys):
                raise ValueError("a chat endpoint entry needs its endpoint, no other entry has one")
            selected = {
                str(provider): str(key_id)
                for provider, key_id in dict(document.get("selected", {})).items()
            }
        except (ValueError, TypeError, KeyError, AttributeError):
            # Never log the content: it holds keys.
            logger.warning("event=local_keys.malformed path=%s", self.path)
            raise KeyStoreError(f"{self.path.name} is not a valid key file.") from None
        return StoredKeys(keys, selected)

    def save(self, stored: StoredKeys) -> None:
        document = {
            "version": STORE_VERSION,
            "keys": [
                {
                    "id": key.id,
                    "provider": key.provider,
                    "value": key.value,
                    "label": key.label,
                    "created_at": key.created_at,
                    **({"endpoint": key.endpoint.as_dict()} if key.endpoint is not None else {}),
                }
                for key in stored.keys
            ],
            "selected": dict(sorted(stored.selected.items())),
        }
        write_private(self.path, json.dumps(document, indent=2) + "\n")

    # Every write starts from `load()`, so a file that cannot be read is never overwritten.

    def add(
        self, provider: str, value: str, label: str | None, endpoint: SavedEndpoint | None = None
    ) -> SavedKey:
        """Save a key (for `model`, a whole endpoint) and select it for its provider."""
        stored = self.load()
        key = SavedKey(
            id=f"key-{secrets.token_hex(6)}",
            provider=provider,
            value=value,
            label=label,
            created_at=datetime.now(UTC).isoformat(timespec="seconds"),
            endpoint=endpoint,
        )
        self.save(StoredKeys((*stored.keys, key), {**stored.selected, provider: key.id}))
        return key

    def select(self, provider: str, key_id: str) -> None:
        stored = self.load()
        self.save(StoredKeys(stored.keys, {**stored.selected, provider: key_id}))

    def remove(self, key_id: str) -> SavedKey | None:
        stored = self.load()
        removed = next((key for key in stored.keys if key.id == key_id), None)
        if removed is None:
            return None
        selected = {
            provider: selected_id
            for provider, selected_id in stored.selected.items()
            if selected_id != key_id
        }
        self.save(StoredKeys(tuple(key for key in stored.keys if key.id != key_id), selected))
        return removed


__all__ = ["KeyStore", "KeyStoreError", "STORE_FILE_NAME", "SavedEndpoint", "SavedKey", "StoredKeys", "configured_key_id"]
