from __future__ import annotations

import re
from typing import Any, Literal

from jsonschema import Draft202012Validator
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator

from littlepress_contracts.contracts import (
    HOST_COMPONENTS_CAPABILITY,
    HostComponentDeclaration,
    SurfaceArtifact,
)
from littlepress_generation.harness.models import RunTrace
from littlepress_generation.surface.models import PublishPolicyResult, QaReport, ValidationReport

WidgetFootprint = Literal["narrow", "medium", "wide"]
WidgetState = Literal["loading", "success", "empty", "error", "approval"]
WidgetRisk = Literal["low", "medium", "high"]
WidgetActionHandler = Literal["host", "agent"]
WidgetActionBindingSource = Literal["data", "item"]
WidgetActionLoadingBehavior = Literal["none", "component", "container", "surface"]
WidgetFrame = Literal["card", "none"]
WidgetSectionDividers = Literal["none", "subtle", "strong"]
WidgetItemDividers = Literal["none", "inset", "full"]



# A renderer that draws side-by-side ui-list rows (a thumbnail, a text column taking the spare
# width, figures and chips at their own width) declares this. Only then does the prompt offer
# those rows; older renderers draw them badly, so they keep getting single-column rows.
LIST_ROW_THUMBNAIL_CAPABILITY = "list-row-thumbnail"

class WidgetChrome(BaseModel):
    """Host-selected surface chrome; the model never authors these values."""

    model_config = ConfigDict(extra="forbid")

    frame: WidgetFrame = "card"
    section_dividers: WidgetSectionDividers = "subtle"
    item_dividers: WidgetItemDividers = "inset"


class WidgetActionPayloadBinding(BaseModel):
    """One host-owned action payload field bound from validated business data."""

    model_config = ConfigDict(extra="forbid")

    source: WidgetActionBindingSource
    path: str

    @field_validator("path")
    @classmethod
    def valid_json_pointer(cls, value: str) -> str:
        if value == "":
            return value
        if not value.startswith("/"):
            raise ValueError("Action payload binding paths must be absolute RFC 6901 pointers.")
        if re.search(r"~(?![01])", value):
            raise ValueError("Action payload binding paths contain an invalid RFC 6901 escape.")
        return value

    @model_validator(mode="after")
    def item_binding_targets_a_field(self) -> "WidgetActionPayloadBinding":
        if self.source == "item" and self.path == "":
            raise ValueError("Item action bindings must target a field inside the repeated item.")
        return self


class WidgetActionCapability(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120, pattern=r"^[a-z][a-z0-9_.-]*$")
    label: str = Field(min_length=1, max_length=80)
    risk: WidgetRisk = "low"
    handler: WidgetActionHandler = "host"
    loading_behavior: WidgetActionLoadingBehavior = "component"
    invokes_model: bool = False
    payload_schema: dict[str, Any] | None = None
    payload_bindings: dict[str, WidgetActionPayloadBinding] = Field(
        default_factory=dict,
        max_length=16,
    )

    @field_validator("payload_bindings")
    @classmethod
    def valid_payload_keys(
        cls,
        value: dict[str, WidgetActionPayloadBinding],
    ) -> dict[str, WidgetActionPayloadBinding]:
        invalid = sorted(
            key for key in value if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,79}", key)
        )
        if invalid:
            raise ValueError(
                "Action payload binding keys must be simple identifier names: " + ", ".join(invalid)
            )
        return value

    @model_validator(mode="after")
    def validate_payload_contract(self) -> "WidgetActionCapability":
        if self.payload_schema is None:
            if self.payload_bindings:
                raise ValueError("payload_bindings require payload_schema.")
            return self

        Draft202012Validator.check_schema(self.payload_schema)
        if self.payload_schema.get("type") != "object":
            raise ValueError("Action payload_schema must have type object.")
        if self.payload_schema.get("additionalProperties") is not False:
            raise ValueError("Action payload_schema must set additionalProperties to false.")
        properties = self.payload_schema.get("properties")
        if not isinstance(properties, dict):
            raise ValueError("Action payload_schema must declare object properties.")
        unknown = sorted(set(self.payload_bindings) - set(properties))
        if unknown:
            raise ValueError(
                "payload_bindings are missing from payload_schema properties: " + ", ".join(unknown)
            )
        required = self.payload_schema.get("required", [])
        if not isinstance(required, list) or not all(isinstance(key, str) for key in required):
            raise ValueError("Action payload_schema required must be an array of property names.")
        unbound = sorted(set(required) - set(self.payload_bindings))
        if unbound:
            raise ValueError(
                "Required action payload fields need deterministic bindings: " + ", ".join(unbound)
            )
        return self


def _validate_action_contract(
    allowed_actions: list[WidgetActionCapability],
    required_actions: list[str],
) -> None:
    allowed_names = [action.name for action in allowed_actions]
    if len(allowed_names) != len(set(allowed_names)):
        raise ValueError("allowed_actions names must be unique.")
    if len(required_actions) != len(set(required_actions)):
        raise ValueError("required_actions names must be unique.")
    undeclared = sorted(set(required_actions) - set(allowed_names))
    if undeclared:
        raise ValueError(
            f"required_actions must be declared in allowed_actions: {', '.join(undeclared)}"
        )


class WidgetSurfaceRequest(BaseModel):
    """Question and Host materials entering the single Widget authoring workflow."""

    model_config = ConfigDict(extra="forbid")
    project_id: str = Field(default="playground", min_length=1)
    question: str = Field(min_length=1, max_length=1_000)
    answer: str | None = None
    data: Any = None
    instructions: str | None = Field(default=None, max_length=10_000)
    allowed_actions: list[WidgetActionCapability] = Field(default_factory=list, max_length=8)
    required_actions: list[str] = Field(default_factory=list, max_length=8)
    footprint: WidgetFootprint = "medium"
    state: WidgetState = "success"
    style_ref: str = Field(default="neutral", min_length=1, max_length=80)
    locale: str = Field(default="en", min_length=2, max_length=32)
    benchmark_id: str | None = Field(default=None, max_length=120)
    chrome: WidgetChrome = Field(default_factory=WidgetChrome)
    render_capabilities: list[str] = Field(default_factory=list, max_length=32)
    #: The Host components this request declares, already validated by ``GenerateRequest``.
    host_components: list[HostComponentDeclaration] = Field(default_factory=list, max_length=8)

    _report_projection: bool = PrivateAttr(default=False)

    @model_validator(mode="after")
    def validate_materials(self) -> "WidgetSurfaceRequest":
        if self._report_projection:
            return self  # Already-validated Report runtime views are not new Widget inputs.
        # Reuse the public contract's input checks; do not infer a schema from facts.
        from littlepress_contracts.contracts import CONTRACT_VERSION, GenerateRequest

        GenerateRequest.model_validate(
            {
                "contract_version": CONTRACT_VERSION,
                "request_id": "core.validation",
                "question": self.question,
                "locale": self.locale,
                "answer": self.answer,
                "data": self.data,
                "instructions": self.instructions,
                "actions": {"allowed": [], "required": []},
                "footprint": self.footprint,
                "state": self.state,
                "chrome": self.chrome.model_dump(mode="json"),
                "render_target": {
                    "protocol": "a2ui",
                    "protocol_version": "1.0",
                    "catalog": {
                        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                        "version": "1.0.0",
                    },
                    "capabilities": self.render_capabilities,
                },
            }
        )
        self.answer = self.answer.strip() if self.answer and self.answer.strip() else None
        _validate_action_contract(self.allowed_actions, self.required_actions)
        if self.host_components:
            if HOST_COMPONENTS_CAPABILITY not in self.render_capabilities:
                raise ValueError(
                    f"host_components need the {HOST_COMPONENTS_CAPABILITY} render capability"
                )
            allowed = {action.name: action for action in self.allowed_actions}
            for declaration in self.host_components:
                missing = [name for name in declaration.actions if name not in allowed]
                if missing:
                    raise ValueError(
                        f"host component {declaration.name} actions must be allowed: "
                        + ", ".join(missing)
                    )
                # A Host component never sits in a list row, so it has no item to read.
                item_bound = [
                    name
                    for name in declaration.actions
                    if any(
                        binding.source == "item"
                        for binding in allowed[name].payload_bindings.values()
                    )
                ]
                if item_bound:
                    raise ValueError(
                        f"host component {declaration.name} actions cannot read a list item: "
                        + ", ".join(item_bound)
                    )
        return self


class WidgetCompileRequest(BaseModel):
    request: WidgetSurfaceRequest
    # How much markup a surface may parse is the compiler's limit for that surface
    # (``WidgetCompileLimits.max_bytes``): 30,000 bytes for a Widget card, none for a Flow
    # Report body compiled through this same request.
    widget_lpml: str = Field(min_length=1)


class WidgetSurfaceOutput(BaseModel):
    request: WidgetSurfaceRequest
    widget_lpml: str
    a2ui: dict[str, Any]
    # The exact pinned artifact produced by the same compile. Older saved debug results
    # omit it and remain readable, but they cannot be sent to a native renderer.
    surface_artifact: SurfaceArtifact | None = None
    validation_report: ValidationReport
    qa_report: QaReport
    publish_policy: PublishPolicyResult
    trace: RunTrace
    repair_count: int = Field(default=0, ge=0, le=1)
    timings_ms: dict[str, int] = Field(default_factory=dict)
    projection_plan: dict[str, Any] = Field(default_factory=dict, exclude=True)


class WidgetScenarioEntry(BaseModel):
    id: str
    title: str
    category: str
    description: str
    prompt: str
    request: WidgetSurfaceRequest


class WidgetScenarioListOutput(BaseModel):
    scenarios: list[WidgetScenarioEntry]
