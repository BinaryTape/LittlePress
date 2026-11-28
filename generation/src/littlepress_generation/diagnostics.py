"""Internal callback shape used to pass diagnostics through private workflows."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Literal, TypeAlias


JsonValue: TypeAlias = (
    None | bool | int | float | str | list["JsonValue"] | Mapping[str, "JsonValue"]
)
DiagnosticOutcome: TypeAlias = Literal["started", "success", "failed", "partial", "cancelled"]
DiagnosticEmitter: TypeAlias = Callable[..., None]


__all__ = ["DiagnosticEmitter", "DiagnosticOutcome", "JsonValue"]
