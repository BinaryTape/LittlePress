"""Format-neutral authoring tree passed from a frontend to a compiler."""

from __future__ import annotations

from pydantic import Field

from .generation import AuthoringFormat, ContractModel


class AuthoringNode(ContractModel):
    tag: str = Field(min_length=1, max_length=120)
    attributes: dict[str, str] = Field(max_length=16)
    # No per-container bound: the caller's node limit (100 for a chat widget) bounds the tree.
    children: list["AuthoringNode"]


class AuthoringDocument(ContractModel):
    format: AuthoringFormat
    root: AuthoringNode


__all__ = ["AuthoringDocument", "AuthoringNode"]
