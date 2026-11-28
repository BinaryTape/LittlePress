from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


IconUsageRole = Literal[
    "header",
    "status",
    "metric",
    "list-leading",
    "field",
    "action-leading",
    "action-trailing",
    "standalone",
]
IconCandidateSource = Literal["rule", "lexical", "vector", "hybrid"]
IconVectorStatus = Literal["available", "unavailable", "incomplete", "failed"]


class IconCatalogEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    canonical_name: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    core: bool
    aliases: tuple[str, ...] = ()
    keywords: dict[str, tuple[str, ...]] = Field(default_factory=dict)
    categories: tuple[str, ...] = ()
    usage_roles: tuple[IconUsageRole, ...] = ()
    meaning: dict[str, str] = Field(default_factory=dict)
    description: str
    search_text: str
    deprecated: bool = False
    synonym_group: str | None = None
    variant_family: str | None = None
    variant_family_limit: int | None = Field(default=None, gt=0)
    selection_owner: Literal["authoring", "component"]
    candidate_eligible: bool
    asset_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class IconModelFile(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    path: str
    bytes: int = Field(gt=0)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class IconCatalogSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    catalog_version: str
    manifest_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    lucide_version: str
    renderer: str
    core: tuple[str, ...]
    entries: tuple[IconCatalogEntry, ...]
    vector_status: IconVectorStatus
    vector_provider: str | None = None
    vector_model: str | None = None
    vector_artifact_repo: str | None = None
    vector_revision: str | None = None
    vector_artifact_tree_sha256: str | None = None
    vector_license: str | None = None
    vector_dimensions: int | None = None
    vector_dtype: str | None = None
    vector_pooling: str | None = None
    vector_row_count: int | None = None
    vector_documents_sha256: str | None = None
    vector_manifest_file: str | None = None
    vector_vectors_file: str | None = None
    vector_required_files: tuple[IconModelFile, ...] = ()
    vector_reason: str | None = None


class IconMatchRequest(BaseModel):
    """Sanitized semantic inputs accepted by the local matcher."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    user_message: str | None = Field(default=None, max_length=2_000)
    intent: str | None = Field(default=None, max_length=1_000)
    tool_name: str | None = Field(default=None, max_length=160)
    tool_argument_keys: tuple[str, ...] = ()
    tool_result: dict[str, Any] = Field(default_factory=dict)
    action_names: tuple[str, ...] = ()
    action_labels: tuple[str, ...] = ()
    preferred_recipe: str | None = Field(default=None, max_length=120)
    locale: str = Field(default="en", min_length=2, max_length=32)
    limit: int = Field(default=10, ge=0, le=10)


class IconQueryTerm(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    value: str
    weight: float = Field(gt=0)
    source: str


class IconQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    terms: tuple[IconQueryTerm, ...]
    usage_roles: tuple[IconUsageRole, ...]
    normalized_text: str
    semantic_text: str
    fingerprint: str
    locale: str


class IconCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str
    score: float
    meaning: str
    usage_roles: tuple[IconUsageRole, ...]
    matched_terms: tuple[str, ...]
    source: IconCandidateSource


class IconMatchResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    catalog_version: str
    manifest_hash: str
    core: tuple[str, ...]
    contextual: tuple[IconCandidate, ...]
    elapsed_ms: float = Field(ge=0)
    strategy: str
    vector_status: IconVectorStatus
    vector_provider: str | None = None
    vector_model: str | None = None
    query_fingerprint: str
    retrieved_names: tuple[str, ...] = ()
    query_encode_ms: float | None = Field(default=None, ge=0)
    matrix_scan_ms: float | None = Field(default=None, ge=0)

    @property
    def allowed_names(self) -> frozenset[str]:
        return frozenset((*self.core, *(candidate.name for candidate in self.contextual)))


class IconSubsystemStatus(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    catalog_version: str
    manifest_hash: str
    icon_count: int = Field(gt=0)
    core_count: int = Field(gt=0)
    vector_status: IconVectorStatus
    vector_provider: str | None = None
    vector_model: str | None = None
    reason: str | None = None


__all__ = [
    "IconCandidate",
    "IconCandidateSource",
    "IconCatalogEntry",
    "IconCatalogSnapshot",
    "IconModelFile",
    "IconMatchRequest",
    "IconMatchResult",
    "IconQuery",
    "IconQueryTerm",
    "IconSubsystemStatus",
    "IconUsageRole",
    "IconVectorStatus",
]
