"""Common interface and resource limits for authoring frontends."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from littlepress_foundation.contracts import AuthoringDocument, AuthoringFormat


@dataclass(frozen=True, slots=True)
class AuthoringLimits:
    # None: no limit, for a caller that bounds its input another way (a Flow Report body is
    # bounded by the model's output ceiling). The Widget LPML spec keeps these defaults.
    max_bytes: int | None = 30_000
    max_nodes: int | None = 100
    max_depth: int = 8
    max_attributes_per_node: int = 16


class AuthoringParseError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class AuthoringFrontend(Protocol):
    @property
    def format(self) -> AuthoringFormat: ...

    def parse(self, source: str) -> AuthoringDocument: ...


__all__ = ["AuthoringFrontend", "AuthoringLimits", "AuthoringParseError"]
