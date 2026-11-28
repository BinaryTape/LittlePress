"""Typed, format-neutral surface IR consumed by the deterministic runtime."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, model_validator

from .generation import AuthoringFormat, CatalogReference, ContractModel


class SurfaceIR(ContractModel):
    contract_version: Literal["1.0"]
    surface_id: str = Field(min_length=1, max_length=160)
    catalog: CatalogReference
    renderer_hints: dict[str, Any]
    # No upper bound: a surface holds as many components as its content needs. Callers
    # that want a budget (a chat widget) set it in their own compile limits.
    components: list[dict[str, Any]] = Field(min_length=1)
    data_model: dict[str, Any]
    authoring: AuthoringFormat

    @model_validator(mode="after")
    def validate_component_headers(self) -> "SurfaceIR":
        ids: list[str] = []
        for index, component in enumerate(self.components):
            if not isinstance(component.get("id"), str) or not component["id"]:
                raise ValueError(f"component {index} needs a non-empty id")
            if not isinstance(component.get("component"), str) or not component["component"]:
                raise ValueError(f"component {index} needs a non-empty component name")
            ids.append(component["id"])
        if len(ids) != len(set(ids)):
            raise ValueError("SurfaceIR component ids must be unique")
        if ids.count("root") != 1:
            raise ValueError("SurfaceIR needs exactly one component with id 'root'")
        known = set(ids)
        static_child_ids: set[str] = set()
        repeated_row_roots: set[str] = set()
        for index, component in enumerate(self.components):
            children = component.get("children")
            if isinstance(children, list):
                references = [child for child in children if isinstance(child, str)]
                static_child_ids.update(references)
            elif isinstance(children, dict) and isinstance(children.get("componentId"), str):
                references = [children["componentId"]]
                repeated_row_roots.add(children["componentId"])
            else:
                references = []
            if isinstance(component.get("child"), str):
                references.append(component["child"])
                static_child_ids.add(component["child"])
            missing = next((child for child in references if child not in known), None)
            if missing is not None:
                raise ValueError(f"component {index} references missing child {missing!r}")
        for index, component in enumerate(self.components):
            if (
                component.get("component") in {"lp.card", "LPCard_Default", "lp.stack", "LPStack_Default"}
                and component.get("tapAction") is not None
            ):
                cid = component["id"]
                if cid == "root" or cid not in repeated_row_roots or cid in static_child_ids:
                    raise ValueError(
                        f"component {index}: {component['component']} tapAction is only allowed on a repeated list row root"
                    )
        return self


__all__ = ["SurfaceIR"]
