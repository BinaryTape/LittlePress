from __future__ import annotations

from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
from typing import Any

from littlepress_foundation.catalog import icon_runtime_manifest

from .models import IconCatalogEntry, IconCatalogSnapshot, IconModelFile


AUTHORING_INDEX_FILENAME = "icon-authoring-index.json"


def catalog_gen_dir() -> Path:
    return Path(__file__).resolve().parents[1] / "resources"


def _load_json(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text())
    if not isinstance(payload, dict):
        raise ValueError(f"{path.name} must contain a JSON object.")
    return payload


def _manifest_hash(runtime: dict[str, Any]) -> str:
    identity = {
        "iconCatalogVersion": runtime.get("iconCatalogVersion"),
        "lucide": runtime.get("lucide"),
        "icons": runtime.get("icons"),
    }
    canonical = json.dumps(identity, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(canonical.encode()).hexdigest()


def snapshot_from_payloads(
    runtime: dict[str, Any],
    authoring: dict[str, Any],
    *,
    renderer: str = "web",
) -> IconCatalogSnapshot:
    catalog_version = runtime.get("iconCatalogVersion")
    manifest_hash = runtime.get("manifestHash")
    if not isinstance(catalog_version, str) or not catalog_version:
        raise ValueError("Icon runtime manifest needs iconCatalogVersion.")
    if not isinstance(manifest_hash, str) or manifest_hash != _manifest_hash(runtime):
        raise ValueError("Icon runtime manifest hash is missing or invalid.")
    if authoring.get("iconCatalogVersion") != catalog_version:
        raise ValueError("Icon runtime and authoring catalog versions differ.")
    if authoring.get("manifestHash") != manifest_hash:
        raise ValueError("Icon runtime and authoring manifest hashes differ.")

    runtime_icons = runtime.get("icons")
    authoring_entries = authoring.get("entries")
    if not isinstance(runtime_icons, list) or not isinstance(authoring_entries, list):
        raise ValueError("Icon generated artifacts need icon arrays.")
    runtime_by_name: dict[str, dict[str, Any]] = {}
    for raw in runtime_icons:
        if not isinstance(raw, dict) or not isinstance(raw.get("name"), str):
            raise ValueError("Icon runtime entries need a string name.")
        name = str(raw["name"])
        if name in runtime_by_name:
            raise ValueError(f"Duplicate icon runtime name: {name}")
        runtime_by_name[name] = raw

    entries: list[IconCatalogEntry] = []
    seen_authoring: set[str] = set()
    for raw in authoring_entries:
        if not isinstance(raw, dict) or not isinstance(raw.get("name"), str):
            raise ValueError("Icon authoring entries need a string name.")
        name = str(raw["name"])
        if name in seen_authoring:
            raise ValueError(f"Duplicate icon authoring name: {name}")
        seen_authoring.add(name)
        runtime_entry = runtime_by_name.get(name)
        if runtime_entry is None:
            raise ValueError(f"Authoring icon {name!r} is absent from the runtime manifest.")
        support = runtime_entry.get("rendererSupport")
        if not isinstance(support, dict) or support.get(renderer) is not True:
            continue
        if bool(raw.get("deprecated")) != bool(runtime_entry.get("deprecated")):
            raise ValueError(f"Icon {name!r} has inconsistent deprecated metadata.")
        is_core = bool(raw.get("core"))
        candidate_eligible = bool(raw.get("candidateEligible", not is_core))
        selection_owner = str(
            raw.get("selectionOwner") or ("authoring" if candidate_eligible else "component")
        )
        if is_core and candidate_eligible:
            raise ValueError(f"Core icon {name!r} cannot also be a contextual candidate.")
        if (selection_owner == "authoring") != candidate_eligible:
            raise ValueError(f"Icon {name!r} has inconsistent selection ownership.")
        entries.append(
            IconCatalogEntry(
                name=name,
                canonical_name=str(raw.get("canonicalName") or name),
                core=is_core,
                aliases=tuple(str(value) for value in raw.get("aliases", [])),
                keywords={
                    str(locale): tuple(str(value) for value in values)
                    for locale, values in raw.get("keywords", {}).items()
                    if isinstance(values, list)
                },
                categories=tuple(str(value) for value in raw.get("categories", [])),
                usage_roles=tuple(raw.get("usageRoles", [])),
                meaning={
                    str(locale): str(value)
                    for locale, value in raw.get("meaning", {}).items()
                    if isinstance(value, str)
                },
                description=str(raw.get("description") or ""),
                search_text=str(raw.get("searchText") or ""),
                deprecated=bool(raw.get("deprecated")),
                synonym_group=(
                    str(raw["synonymGroup"]) if isinstance(raw.get("synonymGroup"), str) else None
                ),
                variant_family=(
                    str(raw["variantFamily"]) if isinstance(raw.get("variantFamily"), str) else None
                ),
                variant_family_limit=(
                    int(raw["variantFamilyLimit"])
                    if isinstance(raw.get("variantFamilyLimit"), int)
                    else None
                ),
                selection_owner=selection_owner,  # type: ignore[arg-type]
                candidate_eligible=candidate_eligible,
                asset_sha256=str(runtime_entry.get("assetSha256", "")),
            )
        )
    if set(runtime_by_name) != seen_authoring:
        missing = sorted(set(runtime_by_name) - seen_authoring)
        raise ValueError(f"Runtime icons missing from authoring index: {', '.join(missing[:5])}")

    core_names = tuple(entry.name for entry in entries if entry.core and not entry.deprecated)
    if len(core_names) != 60:
        raise ValueError(
            f"Atlas icon catalog must expose 60 supported core icons; got {len(core_names)}."
        )
    vector = authoring.get("vector")
    if not isinstance(vector, dict):
        vector = {}
    lucide = runtime.get("lucide")
    if not isinstance(lucide, dict) or not isinstance(lucide.get("version"), str):
        raise ValueError("Icon runtime manifest needs a pinned Lucide version.")
    status = str(vector.get("status") or "unavailable")
    if status not in {"available", "unavailable", "incomplete", "failed"}:
        raise ValueError(f"Unsupported icon vector status: {status}")
    required_files = vector.get("requiredFiles")
    if not isinstance(required_files, list):
        required_files = []
    model_files = tuple(IconModelFile.model_validate(value) for value in required_files)
    return IconCatalogSnapshot(
        catalog_version=catalog_version,
        manifest_hash=manifest_hash,
        lucide_version=str(lucide["version"]),
        renderer=renderer,
        core=core_names,
        entries=tuple(entries),
        vector_status=status,  # type: ignore[arg-type]
        vector_provider=(str(vector["provider"]) if vector.get("provider") else None),
        vector_model=(str(vector["model"]) if vector.get("model") else None),
        vector_artifact_repo=(str(vector["artifactRepo"]) if vector.get("artifactRepo") else None),
        vector_revision=(str(vector["revision"]) if vector.get("revision") else None),
        vector_artifact_tree_sha256=(
            str(vector["artifactTreeSha256"]) if vector.get("artifactTreeSha256") else None
        ),
        vector_license=(str(vector["license"]) if vector.get("license") else None),
        vector_dimensions=(
            int(vector["dimensions"]) if isinstance(vector.get("dimensions"), int) else None
        ),
        vector_dtype=(str(vector["dtype"]) if vector.get("dtype") else None),
        vector_pooling=(str(vector["pooling"]) if vector.get("pooling") else None),
        vector_row_count=(
            int(vector["rowCount"]) if isinstance(vector.get("rowCount"), int) else None
        ),
        vector_documents_sha256=(
            str(vector["documentsSha256"]) if vector.get("documentsSha256") else None
        ),
        vector_manifest_file=(str(vector["manifestFile"]) if vector.get("manifestFile") else None),
        vector_vectors_file=(str(vector["vectorsFile"]) if vector.get("vectorsFile") else None),
        vector_required_files=model_files,
        vector_reason=(str(vector["reason"]) if vector.get("reason") else None),
    )


@lru_cache(maxsize=3)
def load_icon_catalog(renderer: str = "web") -> IconCatalogSnapshot:
    directory = catalog_gen_dir()
    return snapshot_from_payloads(
        icon_runtime_manifest(),
        _load_json(directory / AUTHORING_INDEX_FILENAME),
        renderer=renderer,
    )


__all__ = [
    "AUTHORING_INDEX_FILENAME",
    "catalog_gen_dir",
    "load_icon_catalog",
    "snapshot_from_payloads",
]
