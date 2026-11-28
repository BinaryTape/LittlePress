"""Small atomic JSON store for the customer integration example."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import json
import hashlib
import logging
import os
from pathlib import Path
import tempfile
from typing import Any, Literal
from uuid import uuid4


SavedKind = Literal["widget", "report"]
logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class SavedRecord:
    saved_id: str
    saved_at: str
    kind: SavedKind
    run_id: str
    request: dict[str, Any]
    result: dict[str, Any]

    def to_json(self) -> dict[str, Any]:
        return {
            "saved_id": self.saved_id,
            "saved_at": self.saved_at,
            "kind": self.kind,
            "run_id": self.run_id,
            "request": self.request,
            "result": self.result,
        }


class JsonResultStore:
    """Write one immutable JSON file per successful terminal result."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)

    def save(
        self,
        *,
        kind: SavedKind,
        run_id: str,
        request: dict[str, Any],
        result: dict[str, Any],
    ) -> SavedRecord:
        saved_id = f"saved_{uuid4().hex}"
        record = SavedRecord(
            saved_id=saved_id,
            saved_at=datetime.now(UTC).isoformat(),
            kind=kind,
            run_id=run_id,
            request=request,
            result=result,
        )
        payload = json.dumps(
            record.to_json(), ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode()
        with tempfile.NamedTemporaryFile(
            dir=self.directory, prefix=".writing-", delete=False
        ) as out:
            temporary = Path(out.name)
            try:
                out.write(payload)
                out.flush()
                os.fsync(out.fileno())
                os.replace(temporary, self._path(saved_id))
            except BaseException:
                temporary.unlink(missing_ok=True)
                raise
        return record

    def list(self) -> list[dict[str, str]]:
        records = []
        for path in self.directory.glob("saved_*.json"):
            try:
                records.append(self._read(path))
            except (KeyError, OSError):
                logger.warning("Skipping unreadable saved result: %s", path.name)
        records.sort(key=lambda item: item.saved_at, reverse=True)
        return [
            {
                "saved_id": item.saved_id,
                "saved_at": item.saved_at,
                "kind": item.kind,
                "run_id": item.run_id,
            }
            for item in records
        ]

    def get(self, saved_id: str) -> SavedRecord:
        return self._read(self._path(saved_id))

    def save_action_receipt(
        self, operation_scope: str, invocation_id: str, receipt: dict[str, Any]
    ) -> None:
        """The demo's business write is its receipt; production Hosts own their transaction."""
        path = self._action_path(operation_scope, invocation_id)
        with tempfile.NamedTemporaryFile(
            dir=self.directory, prefix=".receipt-", delete=False
        ) as out:
            temporary = Path(out.name)
            try:
                out.write(json.dumps(receipt, ensure_ascii=False).encode())
                out.flush()
                os.fsync(out.fileno())
                os.replace(temporary, path)
            except BaseException:
                temporary.unlink(missing_ok=True)
                raise

    def get_action_receipt(self, operation_scope: str, invocation_id: str) -> dict[str, Any] | None:
        try:
            value = json.loads(
                self._action_path(operation_scope, invocation_id).read_text(encoding="utf-8")
            )
        except FileNotFoundError:
            return None
        return value if isinstance(value, dict) else None

    def _action_path(self, operation_scope: str, invocation_id: str) -> Path:
        digest = hashlib.sha256(json.dumps([operation_scope, invocation_id]).encode()).hexdigest()
        return self.directory / f"action_{digest}.json"

    def _path(self, saved_id: str) -> Path:
        if not saved_id.startswith("saved_") or not saved_id.removeprefix("saved_").isalnum():
            raise KeyError(saved_id)
        return self.directory / f"{saved_id}.json"

    def _read(self, path: Path) -> SavedRecord:
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if (
                not isinstance(value, dict)
                or not all(
                    isinstance(value.get(key), str) for key in ("saved_id", "saved_at", "run_id")
                )
                or value.get("kind") not in {"widget", "report"}
                or not isinstance(value.get("request"), dict)
                or not isinstance(value.get("result"), dict)
            ):
                raise ValueError("Invalid saved result fields.")
            record = SavedRecord(
                saved_id=value["saved_id"],
                saved_at=value["saved_at"],
                kind=value["kind"],
                run_id=value["run_id"],
                request=value["request"],
                result=value["result"],
            )
        except (FileNotFoundError, KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise KeyError(path.stem) from exc
        if path != self._path(record.saved_id):
            raise KeyError(path.stem)
        return record
