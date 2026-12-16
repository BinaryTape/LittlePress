"""Stable, provider-neutral contracts for generating and operating a surface."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from dataclasses import dataclass as stdlib_dataclass
from functools import lru_cache
import math
from typing import Annotated, Any, ClassVar, Final, Literal, TypeAlias
from urllib.parse import unquote

from .host_values import MAX_HTTPS_URL_LENGTH, display_text as _valid_display_text, image_reference, link_reference

from jsonschema import Draft202012Validator, SchemaError
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic.dataclasses import dataclass
from pydantic_core import InitErrorDetails, PydanticCustomError
from referencing import Registry
from referencing.exceptions import Unresolvable

from .a2ui import protocol_descriptor, validate_a2ui_envelope_messages

# The partner contract version. Pydantic fields spell it as Literal["1.0"] (a Literal cannot
# take a variable); tests/test_generation_contracts.py keeps them equal to this constant.
CONTRACT_VERSION: Final = "1.0"
ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$"
ACTION_NAME_PATTERN = r"^[a-z][a-z0-9_.-]{0,119}$"

JsonObject: TypeAlias = dict[str, Any]
Footprint: TypeAlias = Literal["narrow", "medium", "wide"]
SurfaceState: TypeAlias = Literal["loading", "success", "empty", "error", "approval"]
ActionRisk: TypeAlias = Literal["low", "medium", "high"]
ActionLoadingBehavior: TypeAlias = Literal["none", "component", "container", "surface"]
ActionBindingSource: TypeAlias = Literal["data", "item"]


class ContractModel(BaseModel):
    """Base for what a Host sends: an unknown field is a mistake, so it is refused."""

    model_config = ConfigDict(extra="forbid", strict=True)


class ResponseContractModel(ContractModel):
    """Base for what a Host receives: an unknown field is a newer server, so it is ignored.

    The contract only ever adds fields within a version. A client compiled against an
    older schema must keep working when the server starts sending a field it has not
    heard of, so the response side parses leniently. Values are still checked strictly;
    only unknown keys are dropped. The exported JSON Schema for these models therefore
    carries no `additionalProperties: false`.
    """

    model_config = ConfigDict(extra="ignore", strict=True)


class CatalogReference(ContractModel):
    id: str = Field(min_length=1, max_length=500)
    version: str = Field(min_length=1, max_length=80)


@dataclass(config=ConfigDict(extra="forbid"))
class ProtocolDescriptor:
    version: Literal["v1.0"]
    schema: Literal["agent_to_renderer"]
    schema_commit: Literal["05437cb7283a5f6e09eec4c4cd627d3f88072e48"]
    media_type: Literal["application/a2ui+json"]


_PROTOCOL_DESCRIPTOR_ADAPTER = TypeAdapter(ProtocolDescriptor)


#: A Host component name: ``host:<org>.<name>``. The ``host:`` prefix keeps it apart from every
#: catalog component (``lp.*``, ``LP*_Default``), so a declaration can never shadow one.
HOST_COMPONENT_NAME_PATTERN = r"^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$"
MAX_HOST_COMPONENTS: Final = 8
MAX_HOST_COMPONENT_ACTIONS: Final = 4
MAX_HOST_COMPONENT_PROPS: Final = 12
#: A top-level prop is written as an LPML attribute, so its name must be a plain XML name.
HOST_COMPONENT_PROP_NAME_PATTERN: Final = r"^[a-z][a-zA-Z0-9_]{0,31}$"
#: LPML ``<ui-host>`` attributes that are not props. ``xmlns`` is an XML namespace declaration.
HOST_COMPONENT_RESERVED_PROP_NAMES: Final = frozenset({"name", "action", "fallback", "xmlns"})
MAX_HOST_COMPONENT_SCHEMA_BYTES: Final = 4 * 1024
MAX_HOST_COMPONENTS_BYTES: Final = 16 * 1024
_HOST_PROP_TYPES: Final = frozenset({"string", "number", "integer", "boolean", "array", "object"})
_HOST_SCHEMA_KEYWORDS: Final = frozenset(
    {
        "type",
        "title",
        "description",
        "properties",
        "required",
        "additionalProperties",
        "items",
        "enum",
        "minimum",
        "maximum",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
    }
)
_HOST_OBJECT_ONLY_KEYWORDS: Final = frozenset({"properties", "required", "additionalProperties"})
_HOST_ARRAY_ONLY_KEYWORDS: Final = frozenset({"items", "minItems", "maxItems"})
#: Nested object keys the compiler and renderers read as a binding or a value function.
_HOST_RESERVED_PROPERTY_NAMES: Final = frozenset({"path", "call"})
_HOST_SCHEMA_MAX_DEPTH: Final = 4


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _host_props_schema_problem(schema: Any, depth: int = 0) -> str | None:
    """Why ``schema`` is outside the Host component JSON Schema subset, or None.

    The subset is closed and reference-free: no ``$ref``, ``pattern``, ``format``,
    combinators or open objects, so evaluation is bounded and never fetches anything.
    """
    if not isinstance(schema, dict):
        return "every schema node must be an object"
    if depth > _HOST_SCHEMA_MAX_DEPTH:
        return f"nests deeper than {_HOST_SCHEMA_MAX_DEPTH} levels"
    unsupported = sorted(set(schema) - _HOST_SCHEMA_KEYWORDS)
    if unsupported:
        return "uses unsupported keywords: " + ", ".join(unsupported)
    kind = schema.get("type")
    if not isinstance(kind, str) or kind not in _HOST_PROP_TYPES:
        return "every schema node needs one of the types " + ", ".join(sorted(_HOST_PROP_TYPES))
    if kind != "object":
        stray = sorted(set(schema) & _HOST_OBJECT_ONLY_KEYWORDS)
        if stray:
            return f"{', '.join(stray)} only belong on object nodes"
    if kind != "array":
        stray = sorted(set(schema) & _HOST_ARRAY_ONLY_KEYWORDS)
        if stray:
            return f"{', '.join(stray)} only belong on array nodes"
    for keyword in ("minimum", "maximum"):
        if keyword in schema and not _is_number(schema[keyword]):
            return f"{keyword} must be a number"
    for keyword in ("minLength", "maxLength", "minItems", "maxItems"):
        bound = schema.get(keyword, 0)
        if not (_is_number(bound) and isinstance(bound, int) and bound >= 0):
            return f"{keyword} must be a non-negative integer"
    if "enum" in schema and (not isinstance(schema["enum"], list) or not schema["enum"]):
        return "enum must be a non-empty array"
    if kind == "object":
        properties = schema.get("properties")
        if not isinstance(properties, dict) or not properties:
            return "object nodes must declare properties"
        if schema.get("additionalProperties") is not False:
            return "object nodes must set additionalProperties to false"
        if depth > 0 and _HOST_RESERVED_PROPERTY_NAMES & set(properties):
            return "nested objects cannot declare the reserved property names path or call"
        required = schema.get("required", [])
        if (
            not isinstance(required, list)
            or any(not isinstance(key, str) or key not in properties for key in required)
            or len(required) != len(set(required))
        ):
            return "required must list declared property names once each"
        for child in properties.values():
            problem = _host_props_schema_problem(child, depth + 1)
            if problem is not None:
                return problem
    elif kind == "array":
        if "items" not in schema:
            return "array nodes must declare items"
        return _host_props_schema_problem(schema["items"], depth + 1)
    elif "properties" in schema or "items" in schema:
        return "only object and array nodes may nest schemas"
    return None


class HostComponentDeclaration(ContractModel):
    """A Host-rendered component the model may place on this request's surface.

    The Host owns the native renderer. LittlePress only compiles and validates the node: its
    props against ``props_schema`` and its actions against ``actions``, each of which must be
    one of the request's ``actions.allowed``.
    """

    name: str = Field(pattern=HOST_COMPONENT_NAME_PATTERN)
    summary: str = Field(min_length=1, max_length=160)
    #: Authoring guidance for the model: when to place the component and what to bind.
    guidance: str = Field(max_length=1200)
    props_schema: JsonObject
    #: Actions the component draws its own control for. A card that places the component
    #: drops a separate button for one of them unless it is in ``actions.required``.
    actions: list[str] = Field(max_length=MAX_HOST_COMPONENT_ACTIONS)
    #: What a client without this renderer draws instead. It carries no actions.
    fallback_text: str = Field(min_length=1, max_length=200)

    @field_validator("summary")
    @classmethod
    def visible_summary(cls, value: str) -> str:
        return _validate_display_text(value, "host component summary", 160)

    @field_validator("fallback_text")
    @classmethod
    def visible_fallback_text(cls, value: str) -> str:
        return _validate_display_text(value, "host component fallback_text", 200)

    @field_validator("props_schema")
    @classmethod
    def closed_props_schema(cls, value: JsonObject) -> JsonObject:
        if value.get("type") != "object":
            raise ValueError("host component props_schema must have type object")
        problem = _host_props_schema_problem(value)
        if problem is not None:
            raise ValueError("host component props_schema " + problem)
        try:
            Draft202012Validator.check_schema(value)
        except SchemaError as error:
            raise ValueError(
                "host component props_schema is not a valid JSON Schema: " + error.message
            ) from None
        if len(value["properties"]) > MAX_HOST_COMPONENT_PROPS:
            raise ValueError(
                f"host component props_schema allows at most {MAX_HOST_COMPONENT_PROPS} props"
            )
        for prop in value["properties"]:
            if not re.fullmatch(HOST_COMPONENT_PROP_NAME_PATTERN, prop):
                raise ValueError(
                    f"host component prop {prop!r} must match {HOST_COMPONENT_PROP_NAME_PATTERN}"
                )
            if prop in HOST_COMPONENT_RESERVED_PROP_NAMES:
                raise ValueError(
                    f"host component prop {prop!r} is reserved: "
                    + ", ".join(sorted(HOST_COMPONENT_RESERVED_PROP_NAMES))
                )
        if _json_byte_size(value) > MAX_HOST_COMPONENT_SCHEMA_BYTES:
            raise ValueError("host component props_schema exceeds 4 KiB")
        return value

    @field_validator("actions")
    @classmethod
    def valid_action_names(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)):
            raise ValueError("host component actions must be unique")
        pattern = re.compile(ACTION_NAME_PATTERN)
        if any(not pattern.fullmatch(name) for name in value):
            raise ValueError("host component actions must be valid action names")
        return value


class RenderTarget(ContractModel):
    protocol: Literal["a2ui"]
    protocol_version: Literal["1.0"]
    catalog: CatalogReference
    capabilities: list[str] = Field(max_length=32)
    #: Host-rendered components the model may use. Omitted, the surface uses catalog
    #: components only.
    host_components: list[HostComponentDeclaration] | None = Field(
        default=None, max_length=MAX_HOST_COMPONENTS
    )

    @model_serializer(mode="wrap")
    def omit_absent_host_components(self, handler: SerializerFunctionWrapHandler) -> Any:
        data = handler(self)
        if isinstance(data, dict) and data.get("host_components") is None:
            data.pop("host_components", None)
        return data

    @field_validator("capabilities")
    @classmethod
    def unique_capabilities(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)):
            raise ValueError("render target capabilities must be unique")
        if any(not capability or len(capability) > 120 for capability in value):
            raise ValueError("render target capabilities must be 1-120 characters")
        return value

    @model_validator(mode="after")
    def valid_host_components(self) -> "RenderTarget":
        if not self.host_components:
            return self
        names = [component.name for component in self.host_components]
        if len(names) != len(set(names)):
            raise ValueError("host component names must be unique")
        declared = [component.model_dump(mode="json") for component in self.host_components]
        if _json_byte_size(declared) > MAX_HOST_COMPONENTS_BYTES:
            raise ValueError("host_components exceed 16 KiB")
        return self


class RootChrome(ContractModel):
    frame: Literal["card", "none"]
    section_dividers: Literal["none", "subtle", "strong"]
    item_dividers: Literal["none", "inset", "full"]


class ActionPayloadBinding(ContractModel):
    source: ActionBindingSource
    path: str

    @field_validator("path")
    @classmethod
    def valid_json_pointer(cls, value: str) -> str:
        if value == "":
            return value
        if not value.startswith("/"):
            raise ValueError("action binding paths must be absolute RFC 6901 pointers")
        index = 0
        while index < len(value):
            if value[index] == "~" and (index + 1 >= len(value) or value[index + 1] not in "01"):
                raise ValueError("action binding path contains an invalid RFC 6901 escape")
            index += 1
        return value

    @model_validator(mode="after")
    def item_binding_targets_a_field(self) -> "ActionPayloadBinding":
        if self.source == "item" and self.path == "":
            raise ValueError("item action bindings must target a field")
        return self


def _check_closed_payload_schema(name: str, schema: JsonObject) -> None:
    """Raise unless ``schema`` is a usable, closed object schema for action ``name``."""
    label = f"action {name!r} payload_schema"
    problem = _payload_schema_problem(schema)
    if problem is not None:
        prefix = f"action {name!r} " if problem.startswith("payload_schema ") else f"{label} "
        raise ValueError(prefix + problem)
    if schema.get("type") != "object":
        raise ValueError("action payload_schema must have type object")
    if schema.get("additionalProperties") is not False:
        raise ValueError("action payload_schema must set additionalProperties to false")
    if not isinstance(schema.get("properties"), dict):
        raise ValueError("action payload_schema must declare object properties")
    required = schema.get("required", [])
    if not isinstance(required, list) or not all(isinstance(key, str) for key in required):
        raise ValueError("action payload_schema required must be an array of property names")


class HostAction(ContractModel):
    name: str = Field(pattern=ACTION_NAME_PATTERN)
    label: str = Field(min_length=1, max_length=80)
    risk: ActionRisk
    loading_behavior: ActionLoadingBehavior
    invokes_model: bool
    payload_schema: JsonObject
    payload_bindings: dict[str, ActionPayloadBinding] = Field(max_length=16)

    @model_validator(mode="after")
    def validate_payload_contract(self) -> "HostAction":
        _check_closed_payload_schema(self.name, self.payload_schema)
        properties = self.payload_schema["properties"]
        required = self.payload_schema.get("required", [])
        unknown = sorted(set(self.payload_bindings) - set(properties))
        if unknown:
            raise ValueError(
                "action bindings are absent from payload_schema: " + ", ".join(unknown)
            )
        unbound = sorted(set(required) - set(self.payload_bindings))
        if unbound:
            raise ValueError("required action payload fields need bindings: " + ", ".join(unbound))
        return self


class HostActions(ContractModel):
    allowed: list[HostAction] = Field(max_length=8)
    required: list[str] = Field(max_length=8)

    @model_validator(mode="after")
    def validate_action_set(self) -> "HostActions":
        names = [action.name for action in self.allowed]
        if len(names) != len(set(names)):
            raise ValueError("allowed action names must be unique")
        if len(self.required) != len(set(self.required)):
            raise ValueError("required action names must be unique")
        undeclared = sorted(set(self.required) - set(names))
        if undeclared:
            raise ValueError("required actions must be allowed: " + ", ".join(undeclared))
        return self


class GenerateRequest(ContractModel):
    #: A partner request must carry ``answer`` or ``data``; a question alone is
    #: ``missing_material``. Cloud's Widget route parses with a subclass that turns this off
    #: and decides itself, because our Playground may ask the model to supply the material.
    material_required: ClassVar[bool] = True

    contract_version: Literal["1.0"]
    request_id: str = Field(pattern=ID_PATTERN)
    model: str | None = None
    question: str = Field(min_length=1, max_length=1_000)
    answer: str | None = None
    data: Any = None
    instructions: str | None = Field(default=None, max_length=10_000)
    actions: HostActions
    locale: str = Field(min_length=2, max_length=32)
    footprint: Footprint
    state: SurfaceState
    chrome: RootChrome
    render_target: RenderTarget

    @model_validator(mode="before")
    @classmethod
    def input_budget(cls, value: Any) -> Any:
        if isinstance(value, dict):
            value = {
                key: item.model_dump(mode="json") if isinstance(item, BaseModel) else item
                for key, item in value.items()
            }
            validate_input_json(value)
            if _json_byte_size(value) > 1024 * 1024:
                raise PydanticCustomError("input_size", "request JSON exceeds 1 MiB")
        return value

    @field_validator("answer")
    @classmethod
    def normalize_answer(cls, value: str | None) -> str | None:
        return value if value and _has_text(value) else None

    @field_validator("question")
    @classmethod
    def question_required(cls, value: str) -> str:
        if not _has_text(value):
            raise PydanticCustomError("missing_question", "question must contain text")
        return value

    @field_validator("data")
    @classmethod
    def json_material(cls, value: Any) -> Any:
        validate_input_json(value)
        return value

    @model_validator(mode="after")
    def host_component_actions_allowed(self) -> "GenerateRequest":
        allowed = {action.name: action for action in self.actions.allowed}
        errors: list[InitErrorDetails] = []
        for index, component in enumerate(self.render_target.host_components or []):
            loc = ("render_target", "host_components", index, "actions")
            undeclared = sorted(set(component.actions) - set(allowed))
            if undeclared:
                errors.append(
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "value_error",
                            f"host component {component.name} actions must be allowed: "
                            + ", ".join(undeclared),
                        ),
                        loc=loc,
                        input=component.actions,
                    )
                )
                continue
            # A Host component never sits in a list row, so it has no item to read.
            item_bound = sorted(
                name
                for name in component.actions
                if any(
                    binding.source == "item"
                    for binding in allowed[name].payload_bindings.values()
                )
            )
            if item_bound:
                errors.append(
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "value_error",
                            f"host component {component.name} actions cannot read a list item: "
                            + ", ".join(item_bound),
                        ),
                        loc=loc,
                        input=component.actions,
                    )
                )
        if errors:
            raise ValidationError.from_exception_data(self.__class__.__name__, errors)
        return self

    def question_only(self) -> bool:
        """Neither ``answer`` nor ``data`` carries anything: there is only a question."""
        return self.answer is None and not has_material(self.data)

    @model_validator(mode="after")
    def carries_material(self) -> "GenerateRequest":
        if self.material_required and self.question_only():
            raise PydanticCustomError("missing_material", "answer or data must contain material")
        return self


class ArtifactSource(ResponseContractModel):
    id: str = Field(pattern=ACTION_NAME_PATTERN)
    version: str = Field(min_length=1, max_length=80)


class AuthoringFormat(ResponseContractModel):
    id: str = Field(pattern=ACTION_NAME_PATTERN)
    version: str = Field(min_length=1, max_length=80)


class GenerationErrorDetail(ResponseContractModel):
    """One specific reason a generation was refused, or one compiler note, in a shape a host can act on.

    `message` alone tells a person what went wrong; it does not tell a program where to
    look. These carry the compiler's own verdict: a stable `code`, and the `path` into the
    request or the data that the rule was judging. A host can surface the path to whoever
    owns that field instead of asking them to read a sentence.

    `code` is a stable identifier, not an internal exception name: the same codes appear in
    the Foundation compiler, so a Lite integration and a Cloud one read the
    same vocabulary. Nothing here carries an exception object, a stack trace, an internal
    path, or any of the caller's own data.
    """

    code: str = Field(min_length=1, max_length=80)
    path: str = ""
    message: str = Field(min_length=1, max_length=500)


#: The most programs one answer carries: as many script blocks as a renderer runs in one answer.
MAX_ANSWER_SCRIPTS: Final = 3
#: The largest compiled program, the same as an AegisArtifact's ``source.size_bytes``.
MAX_SCRIPT_BYTES: Final = 1024 * 1024


class ScriptAsset(ResponseContractModel):
    """The compiled program of one LP-MDX script block, for the Host to keep with the answer.

    ``asset_key``, ``media_type``, ``size_bytes`` and ``sha256`` equal the ``source`` of the
    ``LPAegisBlock_Default`` artifact that runs it; ``content_base64`` is the program itself. The
    Host stores it with the message and serves it back to the renderer through its Aegis asset
    loader, by ``asset_key``; the renderer checks size and hash before anything runs.
    """

    asset_key: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$")
    media_type: Literal["text/javascript"]
    size_bytes: int = Field(ge=1, le=MAX_SCRIPT_BYTES)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    content_base64: str = Field(min_length=4, max_length=4 * ((MAX_SCRIPT_BYTES + 2) // 3))

    @model_validator(mode="after")
    def content_matches(self) -> "ScriptAsset":
        try:
            content = base64.b64decode(self.content_base64, validate=True)
        except binascii.Error:
            raise ValueError("content_base64 is not base64") from None
        if len(content) != self.size_bytes or hashlib.sha256(content).hexdigest() != self.sha256:
            raise ValueError("content_base64 does not match size_bytes and sha256")
        return self


class SurfaceArtifact(ResponseContractModel):
    contract_version: Literal["1.0"]
    artifact_id: str = Field(pattern=ID_PATTERN)
    request_id: str = Field(pattern=ID_PATTERN)
    run_id: str = Field(pattern=ID_PATTERN)
    surface_id: str = Field(pattern=ID_PATTERN)
    revision: int = Field(ge=0)
    protocol: ProtocolDescriptor
    catalog: CatalogReference
    messages: list[JsonObject] = Field(min_length=1)
    source: ArtifactSource
    authoring: AuthoringFormat | None = None
    #: Notes for the Host's logs about input the compiler drew differently from how it was
    #: written (an LP-MDX tag that fell back to text, for example). Renderers never read it.
    diagnostics: list[GenerationErrorDetail] | None = Field(default=None, max_length=32)
    #: The compiled programs of an LP-MDX answer's script blocks, one per distinct program. The
    #: Host keeps them with the answer and serves them to the renderer by ``asset_key``; they
    #: are never part of ``messages``.
    scripts: list[ScriptAsset] | None = Field(default=None, max_length=MAX_ANSWER_SCRIPTS)

    @model_serializer(mode="wrap")
    def omit_absent_diagnostics(self, handler: SerializerFunctionWrapHandler) -> Any:
        # Only an LP-MDX answer has diagnostics or scripts; every other artifact serializes as before.
        data = handler(self)
        if isinstance(data, dict):
            for name in ("diagnostics", "scripts"):
                if data.get(name) is None:
                    data.pop(name, None)
        return data

    @field_validator("scripts")
    @classmethod
    def distinct_scripts(cls, value: list[ScriptAsset] | None) -> list[ScriptAsset] | None:
        keys = [script.asset_key for script in value or []]
        if len(keys) != len(set(keys)):
            raise ValueError("script asset_key values must be unique")
        return value

    @model_validator(mode="after")
    def validate_protocol_and_surface(self) -> "SurfaceArtifact":
        issues = validate_a2ui_envelope_messages(self.messages)
        if issues:
            issue = issues[0]
            raise ValueError(f"invalid pinned A2UI message at {issue.path}: {issue.message}")
        create = self.messages[0].get("createSurface")
        if not isinstance(create, dict) or create.get("surfaceId") != self.surface_id:
            raise ValueError("first artifact message must create the declared surface_id")
        if create.get("catalogId") != self.catalog.id:
            raise ValueError("first artifact message catalogId must match the declared catalog")
        for index, message in enumerate(self.messages):
            for operation, body in message.items():
                if operation == "version" or not isinstance(body, dict):
                    continue
                message_surface_id = body.get("surfaceId")
                if message_surface_id is not None and message_surface_id != self.surface_id:
                    raise ValueError(f"artifact message {index} targets a different surface_id")
        return self


GenerationErrorCode: TypeAlias = Literal[
    "validation",
    "unsupported",
    "auth",
    "quota",
    "timeout",
    "provider",
    "cancelled",
    "internal",
]


class GenerationError(ResponseContractModel):
    code: GenerationErrorCode
    message: str = Field(min_length=1, max_length=500)
    retryable: bool
    retry_after_ms: int | None = Field(default=None, ge=0)
    details: list[GenerationErrorDetail] = Field(default_factory=list, max_length=32)


GenerationEventKind: TypeAlias = Literal[
    "started",
    "progress",
    "surface",
    "completed",
    "failed",
    "cancelled",
]


class GenerationEvent(ResponseContractModel):
    contract_version: Literal["1.0"]
    event: GenerationEventKind
    request_id: str = Field(pattern=ID_PATTERN)
    run_id: str = Field(pattern=ID_PATTERN)
    sequence: int = Field(ge=0)
    stage: str = Field(min_length=1, max_length=80)
    detail: str | None = Field(default=None, max_length=500)
    artifact: SurfaceArtifact | None = None
    error: GenerationError | None = None

    @model_validator(mode="after")
    def validate_event_payload(self) -> "GenerationEvent":
        if self.event in {"surface", "completed"} and self.artifact is None:
            raise ValueError(f"{self.event} events require an artifact")
        if self.event == "failed" and self.error is None:
            raise ValueError("failed events require an error")
        if self.event != "failed" and self.error is not None:
            raise ValueError("only failed events may carry an error")
        if self.artifact is not None and (
            self.artifact.request_id != self.request_id or self.artifact.run_id != self.run_id
        ):
            raise ValueError("event and artifact correlation ids must match")
        return self


class ActionEvent(ContractModel):
    contract_version: Literal["1.0"]
    invocation_id: str = Field(pattern=ID_PATTERN)
    action_name: str = Field(pattern=ACTION_NAME_PATTERN)
    request_id: str = Field(pattern=ID_PATTERN)
    run_id: str = Field(pattern=ID_PATTERN)
    surface_id: str = Field(pattern=ID_PATTERN)
    revision: int = Field(ge=0)
    item_id: str | None = Field(default=None, pattern=ID_PATTERN)
    payload: JsonObject


class CatalogComponent(ContractModel):
    name: str = Field(pattern=ACTION_NAME_PATTERN)
    wire_name: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    props_schema: JsonObject
    capabilities: list[str] = Field(max_length=32)
    fallback: Literal["hide", "replace_with_text", "fail_surface"]

    @model_validator(mode="after")
    def validate_props_schema(self) -> "CatalogComponent":
        _validate_json_schema(self.props_schema, label=f"component {self.name!r} props_schema")
        return self


class CatalogManifest(ContractModel):
    contract_version: Literal["1.0"]
    catalog: CatalogReference
    protocol: Literal["a2ui"]
    protocol_version: Literal["1.0"]
    components: list[CatalogComponent] = Field(min_length=1)
    extends: CatalogReference | None = None

    @model_validator(mode="after")
    def unique_components(self) -> "CatalogManifest":
        names = [component.name for component in self.components]
        if len(names) != len(set(names)):
            raise ValueError("catalog component names must be unique")
        wire_names = [component.wire_name for component in self.components]
        if len(wire_names) != len(set(wire_names)):
            raise ValueError("catalog component wire names must be unique")
        return self


# ECMAScript trim whitespace, also used by the TypeScript contract and tool resolver.
_JSON_SPACE = " \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def _has_text(value: str) -> bool:
    return bool(value.strip(_JSON_SPACE))


def has_text(value: str) -> bool:
    """Return whether text contains a non-whitespace ECMAScript character."""
    return _has_text(value)


def _json_byte_size(value: Any) -> int:
    """Size of this implementation's compact UTF-8 JSON, in addition to the wire budget."""
    import json

    return len(
        json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode(
            "utf-8"
        )
    )


def json_byte_size(value: Any) -> int:
    """Return the size of compact UTF-8 JSON produced by this contract implementation."""
    return _json_byte_size(value)


def has_material(value: Any) -> bool:
    """Empty containers, null and whitespace are not factual material."""
    return (
        value is not None
        and not (isinstance(value, (dict, list)) and not value)
        and not (isinstance(value, str) and not _has_text(value))
    )


def validate_input_json(value: Any, *, max_depth: int = 200) -> None:
    """Check arbitrary JSON without a recursive Pydantic JSON union."""
    import math

    stack = [(value, 0)]
    while stack:
        item, depth = stack.pop()
        if isinstance(item, (dict, list)):
            if depth >= max_depth:
                raise PydanticCustomError(
                    "input_depth", "JSON container depth exceeds {limit}", {"limit": max_depth}
                )
            if isinstance(item, dict):
                if any(not isinstance(key, str) for key in item):
                    raise PydanticCustomError("invalid_json", "object keys must be strings")
                stack.extend((child, depth + 1) for child in item.values())
            else:
                stack.extend((child, depth + 1) for child in item)
        elif item is not None and not isinstance(item, (str, bool, int, float)):
            raise PydanticCustomError("invalid_json", "data must contain JSON values")
        elif isinstance(item, float) and not math.isfinite(item):
            raise PydanticCustomError("invalid_json", "numbers must be finite")


def _validate_json_schema(schema: JsonObject, *, label: str) -> None:
    try:
        Draft202012Validator.check_schema(schema)
    except Exception as exc:
        raise ValueError(f"{label} is not valid JSON Schema: {exc}") from exc


_SIMPLE_JSON_TYPES = frozenset(
    {"null", "boolean", "object", "array", "number", "string", "integer"}
)
_NON_NEGATIVE_INT_KEYWORDS = frozenset(
    {"minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"}
)
_NUMERIC_BOUND_KEYWORDS = frozenset(
    {"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"}
)
_MAX_CACHED_SCHEMA_JSON_CHARS = 32_768


@lru_cache(maxsize=1)
def _meta_schema_validator() -> Draft202012Validator:
    return Draft202012Validator(
        Draft202012Validator.META_SCHEMA, format_checker=Draft202012Validator.FORMAT_CHECKER
    )


def _is_strict_json_value(value: Any, *, max_nodes: int | None = None) -> bool:
    """Whether ``value`` is a pure JSON tree (exact dict/list/primitives, finite numbers)."""
    limit = _MAX_SCHEMA_NODES if max_nodes is None else max_nodes
    stack = [value]
    seen = 0
    while stack:
        seen += 1
        if seen > limit:
            return False
        item = stack.pop()
        t = type(item)
        if t is str or t is int or t is bool or item is None:
            continue
        if t is float:
            if not math.isfinite(item):
                return False
            continue
        if t is dict:
            for k, v in item.items():
                if type(k) is not str:
                    return False
                stack.append(v)
            continue
        if t is list:
            stack.extend(item)
            continue
        return False
    return True


def _schema_cache_key(schema: Any) -> str | None:
    if type(schema) is not dict or not _is_strict_json_value(schema):
        return None
    try:
        # Preserve original key order so cached Draft202012Validator instances report multiple
        # simultaneous rule failures in the exact same order as an uncached validator.
        encoded = json.dumps(schema, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError):
        return None
    if len(encoded) > _MAX_CACHED_SCHEMA_JSON_CHARS:
        return None
    return encoded


def _is_simple_valid_meta_schema(schema: Any, depth: int = 0) -> bool:
    """Fast check for common JSON Schema 2020-12 trees guaranteed to pass META_SCHEMA.

    Returns ``True`` only when every keyword and value is strictly valid under Draft 2020-12's
    meta-schema (including format checks). Anything outside this subset returns ``False`` so
    ``_meta_schema_validator()`` checks the schema in full.
    """
    if depth > _MAX_SCHEMA_DEPTH:
        return False
    if type(schema) is bool:
        return True
    if type(schema) is not dict:
        return False
    for key, value in schema.items():
        if key == "type":
            if type(value) is str:
                if value not in _SIMPLE_JSON_TYPES:
                    return False
            elif type(value) is list:
                if (
                    not value
                    or not all(type(x) is str and x in _SIMPLE_JSON_TYPES for x in value)
                    or len(set(value)) != len(value)
                ):
                    return False
            else:
                return False
        elif key == "title" or key == "description":
            if type(value) is not str:
                return False
        elif key == "default" or key == "const":
            if not _is_strict_json_value(value):
                return False
        elif key == "enum":
            if type(value) is not list or not _is_strict_json_value(value):
                return False
        elif key == "additionalProperties" or key == "items":
            if not _is_simple_valid_meta_schema(value, depth + 1):
                return False
        elif key == "properties":
            if type(value) is not dict:
                return False
            for prop_name, sub in value.items():
                if type(prop_name) is not str or not _is_simple_valid_meta_schema(sub, depth + 1):
                    return False
        elif key == "required":
            if (
                type(value) is not list
                or not all(type(x) is str for x in value)
                or len(set(value)) != len(value)
            ):
                return False
        elif key in _NON_NEGATIVE_INT_KEYWORDS:
            if type(value) is not int or value < 0:
                return False
        elif key in _NUMERIC_BOUND_KEYWORDS:
            if type(value) not in (int, float) or not math.isfinite(value):
                return False
        elif key == "multipleOf":
            if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
                return False
        elif key == "uniqueItems":
            if type(value) is not bool:
                return False
        elif key == "$schema":
            if type(value) is not str or value not in _JSON_SCHEMA_2020_12:
                return False
        else:
            return False
    return True


def _invalid_payload_schema_problem(schema: JsonObject) -> str | None:
    """Return a safe meta-schema failure without repeating Host-provided values."""
    if (
        Draft202012Validator.iter_errors is _ORIG_VALIDATOR_ITER_ERRORS
        and _is_simple_valid_meta_schema(schema)
    ):
        return None
    locations = _payload_schema_locations(schema)
    # A root meta-check covers its keyword children, but not a reference target inside
    # an extension or annotation. Check each disconnected schema tree once.
    children = {
        child_path
        for current, path in locations
        for _, _, child_path in _children_at(current, path, unevaluated=True)
    }
    errors: list[tuple[str, str]] = []
    meta_validator = _meta_schema_validator()
    for current, path in locations:
        if path in children or not isinstance(current, (dict, bool)):
            continue
        for error in meta_validator.iter_errors(current):
            location = _pointer((*path, *(str(part) for part in error.path)))
            errors.append((location, str(error.validator)))
    if errors:
        location, validator = min(errors)
        return f"is not valid JSON Schema at {location}: failed the {validator!r} rule"
    return None


# Subschema keywords of JSON Schema 2020-12, as `referencing` reads them. `$defs` and
# `definitions` hold schemas that are only evaluated when a reference reaches them.
_ONE_SUBSCHEMA = frozenset(
    {
        "additionalProperties",
        "contains",
        "contentSchema",
        "else",
        "if",
        "items",
        "not",
        "propertyNames",
        "then",
        "unevaluatedItems",
        "unevaluatedProperties",
    }
)
_SUBSCHEMA_LISTS = frozenset({"allOf", "anyOf", "oneOf", "prefixItems"})
_SUBSCHEMA_MAPS = frozenset({"dependentSchemas", "patternProperties", "properties"})
_UNEVALUATED_MAPS = frozenset({"$defs", "definitions"})


def _children(schema: Any, *, unevaluated: bool) -> list[tuple[Any, bool]]:
    """Each subschema below ``schema`` in code point key order, and whether it is in place."""
    if not isinstance(schema, dict):
        return []
    found: list[tuple[Any, bool]] = []
    for key, value in sorted(schema.items()):
        applies_in_place = key in _IN_PLACE
        if key in _ONE_SUBSCHEMA:
            found.append((value, applies_in_place))
        elif key in _SUBSCHEMA_LISTS and isinstance(value, list):
            found.extend((item, applies_in_place) for item in value)
        elif (key in _SUBSCHEMA_MAPS or (unevaluated and key in _UNEVALUATED_MAPS)) and isinstance(
            value, dict
        ):
            found.extend((item, applies_in_place) for _, item in sorted(value.items()))
    return found


# Keywords that apply their subschema to the same value. A loop made only of these and
# `$ref` never reaches a smaller value, so evaluating it recurses forever. Every other
# subschema keyword applies to a property, an item or a property name.
_IN_PLACE = frozenset(
    {"allOf", "anyOf", "oneOf", "not", "if", "then", "else", "dependentSchemas"}
)


#: Explicit limits, the same in TypeScript, well inside what either evaluator can follow.
_MAX_SCHEMA_DEPTH = 32
_MAX_IN_PLACE_STEPS = 32
_MAX_SCHEMA_NODES = 2_000
_JSON_SCHEMA_2020_12 = frozenset(
    {
        "https://json-schema.org/draft/2020-12/schema",
        "https://json-schema.org/draft/2020-12/schema#",
    }
)
_UNSUPPORTED_DIALECT = (
    "payload_schema only supports JSON Schema 2020-12. Convert the schema to 2020-12; "
    "omit $schema only if it already follows 2020-12."
)
_TOO_MANY_SCHEMA_NODES = "payload_schema must contain at most 2000 schema nodes."
#: Keywords that name or look up a schema by URI. A payload schema refers to its parts only by a
#: JSON Pointer from its own root, so none of them is accepted.
_URI_KEYWORDS = ("$id", "$anchor", "$dynamicRef", "$dynamicAnchor")
_ONLY_LOCAL_REFERENCES = (
    "may only use local references such as #/$defs/Name; $id and $anchor are not supported"
)
_BAD_ESCAPE = re.compile(r"%(?![0-9A-Fa-f]{2})")
_ARRAY_INDEX = re.compile(r"0|[1-9][0-9]*")
_MISSING = object()


def _escape_pointer_token(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _pointer(tokens: tuple[str, ...]) -> str:
    return "#" + "".join(f"/{_escape_pointer_token(token)}" for token in tokens)


def _children_at(
    schema: Any, path: tuple[str, ...], *, unevaluated: bool
) -> list[tuple[Any, bool, tuple[str, ...]]]:
    """Direct subschemas with their JSON locations."""
    if not isinstance(schema, dict):
        return []
    found: list[tuple[Any, bool, tuple[str, ...]]] = []
    for key, value in sorted(schema.items()):
        applies_in_place = key in _IN_PLACE
        if key in _ONE_SUBSCHEMA:
            found.append((value, applies_in_place, (*path, key)))
        elif key in _SUBSCHEMA_LISTS and isinstance(value, list):
            for index, item in enumerate(value):
                found.append((item, applies_in_place, (*path, key, str(index))))
        elif (key in _SUBSCHEMA_MAPS or (unevaluated and key in _UNEVALUATED_MAPS)) and isinstance(
            value, dict
        ):
            for name, item in sorted(value.items()):
                found.append((item, applies_in_place, (*path, key, name)))
    return found


def _payload_schema_depth_problem(
    locations: list[tuple[Any, tuple[str, ...]]],
) -> str | None:
    """Check keyword nesting in every schema tree, including reference targets."""
    depths: dict[tuple[str, ...], int] = {}
    for current, path in sorted(locations, key=lambda entry: len(entry[1])):
        depth = depths.get(path, 0)
        if depth > _MAX_SCHEMA_DEPTH:
            return f"nests subschemas more than {_MAX_SCHEMA_DEPTH} levels deep"
        for _, _, child_path in _children_at(current, path, unevaluated=True):
            depths[child_path] = depth + 1
    return None


def _payload_schema_locations(schema: JsonObject) -> list[tuple[Any, tuple[str, ...]]]:
    """Schema nodes by JSON location, including targets reached through a local reference."""
    pending: list[tuple[Any, tuple[str, ...]]] = [(schema, ())]
    found: list[tuple[Any, tuple[str, ...]]] = []
    seen: set[tuple[str, ...]] = set()
    for current, path in pending:
        if path in seen:
            continue
        seen.add(path)
        found.append((current, path))
        if len(found) > _MAX_SCHEMA_NODES:
            break
        if isinstance(current, dict) and _is_local_reference(current.get("$ref")):
            target = _resolve_pointer_location(schema, current["$ref"])
            if target is not None:
                pending.append(target)
        for child, _, child_path in _children_at(current, path, unevaluated=True):
            pending.append((child, child_path))
    return found


def _payload_schema_preflight_problem(schema: JsonObject) -> str | None:
    """Check bounded size and the declared dialect before meta-schema validation."""
    locations = _payload_schema_locations(schema)
    if len(locations) > _MAX_SCHEMA_NODES:
        return _TOO_MANY_SCHEMA_NODES
    depth = _payload_schema_depth_problem(locations)
    if depth is not None:
        return depth
    for current, path in locations:
        if isinstance(current, dict):
            for keyword in sorted({"dependencies", "$recursiveRef", "$recursiveAnchor"} & current.keys()):
                return f"{_UNSUPPORTED_DIALECT} Found at {_pointer((*path, keyword))}."
        if isinstance(current, dict) and "$schema" in current:
            dialect = current["$schema"]
            if not isinstance(dialect, str) or dialect not in _JSON_SCHEMA_2020_12:
                return f"{_UNSUPPORTED_DIALECT} Found at {_pointer((*path, '$schema'))}."
    return None


def _compute_payload_schema_problem(schema: JsonObject) -> str | None:
    try:
        problem = _payload_schema_preflight_problem(schema)
        if problem is not None:
            return problem
        problem = _invalid_payload_schema_problem(schema)
        if problem is not None:
            return problem
        return _find_payload_schema_problem(schema)
    except Exception:
        return "could not be checked"


@lru_cache(maxsize=1024)
def _cached_payload_schema_problem(canonical_json: str) -> str | None:
    return _compute_payload_schema_problem(json.loads(canonical_json))


def _payload_schema_problem(schema: JsonObject) -> str | None:
    """Why a valid payload schema cannot be evaluated on its own, or None.

    Never raises: anything unexpected is reported as a schema that could not be checked.
    """
    if (
        _find_payload_schema_problem is _ORIG_FIND_PAYLOAD_SCHEMA_PROBLEM
        and Draft202012Validator.iter_errors is _ORIG_VALIDATOR_ITER_ERRORS
    ):
        key = _schema_cache_key(schema)
        if key is not None:
            return _cached_payload_schema_problem(key)
    return _compute_payload_schema_problem(schema)


def _is_local_reference(reference: Any) -> bool:
    return isinstance(reference, str) and (reference == "#" or reference.startswith("#/"))


def _resolve_pointer(schema: JsonObject, reference: str) -> Any:
    """The value a local ``#/...`` reference points to in ``schema``, or ``_MISSING``.

    The fragment is percent-decoded and then read as a JSON Pointer with ``~1`` and ``~0``
    escapes, as TypeScript does.
    """
    resolved = _resolve_pointer_location(schema, reference)
    return _MISSING if resolved is None else resolved[0]


def _resolve_pointer_location(
    schema: JsonObject, reference: str
) -> tuple[Any, tuple[str, ...]] | None:
    """A local reference's value and canonical JSON location, or ``None``."""
    fragment = reference[1:]
    if _BAD_ESCAPE.search(fragment):
        return None
    try:
        pointer = unquote(fragment, errors="strict")
    except UnicodeDecodeError:
        return None
    node: Any = schema
    path: list[str] = []
    for raw in pointer.split("/")[1:] if pointer else []:
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(node, list) and _ARRAY_INDEX.fullmatch(token) and int(token) < len(node):
            node = node[int(token)]
        elif isinstance(node, dict) and token in node:
            node = node[token]
        else:
            return None
        path.append(token)
    return node, tuple(path)


def _find_payload_schema_problem(schema: JsonObject) -> str | None:
    """Why a valid payload schema cannot be evaluated on its own, or None.

    Evaluation must never fetch anything, so a ``$ref`` is either ``#`` or a JSON Pointer from
    the schema's own root (``#/$defs/...``), and ``$id``, ``$anchor``, ``$dynamicRef`` and
    ``$dynamicAnchor`` are refused anywhere. Every ``$ref`` that evaluation reaches must point
    to a schema (an object or a boolean). A ``$ref`` loop must pass through a property or an
    item: a loop of ``$ref`` and in-place keywords alone (such as ``allOf`` or ``not``)
    recurses forever on any value, while a recursive tree is fine. A run of ``$ref`` and
    in-place steps stays within an explicit length, as subschema nesting stays within an
    explicit depth.
    """
    for current, _ in _payload_schema_locations(schema):
        if isinstance(current, dict) and (
            any(keyword in current for keyword in _URI_KEYWORDS)
            or ("$ref" in current and not _is_local_reference(current["$ref"]))
        ):
            return _ONLY_LOCAL_REFERENCES
    reached: list[Any] = [schema]
    # Each reached schema's in-place successors, in the order they were reached.
    in_place: dict[int, list[int]] = {}
    for contents in reached:
        if id(contents) in in_place:
            continue
        successors = in_place[id(contents)] = []
        if not isinstance(contents, dict):
            continue
        reference = contents.get("$ref")
        if isinstance(reference, str):
            target = _resolve_pointer(schema, reference)
            if target is _MISSING:
                return (
                    f"reference {json.dumps(reference)} cannot be resolved inside the schema; "
                    "use a local #/$defs reference"
                )
            if not isinstance(target, (dict, bool)):
                return f"reference {json.dumps(reference)} does not point to a schema"
            successors.append(id(target))
            reached.append(target)
        for subschema, applies_in_place in _children(contents, unevaluated=False):
            if applies_in_place:
                successors.append(id(subschema))
            reached.append(subschema)
    if _has_cycle(in_place):
        return (
            "has a $ref cycle that never reaches a property or array item, "
            "so it cannot be evaluated"
        )
    if _longest_path(in_place) > _MAX_IN_PLACE_STEPS:
        return f"chains more than {_MAX_IN_PLACE_STEPS} $ref and in-place keyword steps"
    return None


_ORIG_FIND_PAYLOAD_SCHEMA_PROBLEM = _find_payload_schema_problem
_ORIG_VALIDATOR_ITER_ERRORS = Draft202012Validator.iter_errors


def _longest_path(successors: dict[int, list[int]]) -> int:
    """The most edges on one path of an acyclic graph (an iterative depth-first search)."""
    longest: dict[int, int] = {}
    for start in successors:
        if start in longest:
            continue
        stack = [(start, iter(successors[start]))]
        while stack:
            node, remaining = stack[-1]
            child = next(remaining, None)
            if child is None:
                longest[node] = max(
                    (1 + longest[step] for step in successors.get(node, [])), default=0
                )
                stack.pop()
            elif child not in longest:
                stack.append((child, iter(successors.get(child, []))))
    return max(longest.values(), default=0)


def _has_cycle(successors: dict[int, list[int]]) -> bool:
    """Whether the directed graph has a cycle (an iterative depth-first search)."""
    state: dict[int, bool] = {}  # False while on the current path, True once finished
    for start in successors:
        if start in state:
            continue
        state[start] = False
        stack = [(start, iter(successors[start]))]
        while stack:
            node, remaining = stack[-1]
            child = next(remaining, None)
            if child is None:
                state[node] = True
                stack.pop()
            elif child not in state:
                state[child] = False
                stack.append((child, iter(successors.get(child, []))))
            elif state[child] is False:
                return True
    return False


#: A backstop message: evaluation recursed past the interpreter's limit, either through a loop
#: request validation should have refused or through a payload nested deeper than it can follow.
_RECURSED = "evaluating the registered action payload_schema recursed too deeply"


class UnusablePayloadSchema(ValueError):
    """A registered payload schema that cannot be evaluated on its own.

    Request validation refuses such a schema, so only an action that skipped validation
    (a stored or hand-built one) reaches an evaluation site with it.
    """

    def __init__(self, reason: Literal["schema", "recursion"], message: str) -> None:
        super().__init__(message)
        self.reason = reason


@lru_cache(maxsize=512)
def _cached_compiled_payload_validator(canonical_json: str) -> Draft202012Validator:
    return Draft202012Validator(json.loads(canonical_json), registry=Registry())


def _payload_validator(schema: JsonObject) -> Draft202012Validator:
    """A validator for a registered payload schema that never fetches a reference.

    Raises ``UnusablePayloadSchema`` for a schema that request validation would refuse.
    """
    problem = _payload_schema_problem(schema)
    if problem is not None:
        raise UnusablePayloadSchema("schema", f"payload_schema {problem}")
    key = _schema_cache_key(schema)
    if key is not None:
        return _cached_compiled_payload_validator(key)
    return Draft202012Validator(schema, registry=Registry())


@stdlib_dataclass(frozen=True, slots=True)
class PayloadValidationIssue:
    """One safe payload validation failure for Python compiler callers.

    ``path`` is an RFC 6901 JSON Pointer. ``safe_message`` names the failed rule without
    repeating the value supplied by the Host.
    """

    path: str
    rule: str
    safe_message: str


def payload_schema_problem(schema: JsonObject) -> str | None:
    """Return a safe reason an action schema cannot be evaluated, or ``None``."""
    return _payload_schema_problem(schema)


def validate_payload_instance(
    schema: JsonObject, value: Any
) -> PayloadValidationIssue | None:
    """Validate one action payload without network access or value-bearing messages."""
    try:
        validator = _payload_validator(schema)
        if validator.is_valid(value):
            return None
        errors = sorted(
            validator.iter_errors(value),
            key=lambda error: list(error.absolute_path),
        )
    except (UnusablePayloadSchema, Unresolvable) as exc:
        if isinstance(exc, UnusablePayloadSchema):
            raise
        raise UnusablePayloadSchema(
            "schema", "registered action payload_schema is invalid"
        ) from exc
    except RecursionError as exc:
        raise UnusablePayloadSchema("recursion", _RECURSED) from exc
    if not errors:
        return None
    first = errors[0]
    path = "".join(
        "/" + str(part).replace("~", "~0").replace("/", "~1")
        for part in first.absolute_path
    )
    return PayloadValidationIssue(
        path=path,
        rule=str(first.validator),
        safe_message=_schema_failure(first),
    )


def _validate_instance(schema: JsonObject, value: Any, *, label: str) -> None:
    try:
        validator = _payload_validator(schema)
        if validator.is_valid(value):
            return
        errors = sorted(
            validator.iter_errors(value), key=lambda error: list(error.path)
        )
    except (UnusablePayloadSchema, Unresolvable) as exc:
        raise ValueError(
            f"{label} cannot be checked: registered action payload_schema is invalid"
        ) from exc
    except RecursionError as exc:
        raise ValueError(f"{label} cannot be checked: {_RECURSED}") from exc
    if not errors:
        return
    first = errors[0]
    path = "/".join(str(part) for part in first.absolute_path) or "<root>"
    raise ValueError(f"{label} does not match its schema at {path}: {_schema_failure(first)}")


def _schema_failure(error: Any) -> str:
    """What the value failed, in words that never repeat the value.

    The value is the Host's own data (a sales figure, a customer name), and error bodies
    end up in logs. `jsonschema`'s own message quotes the value, so it is used only for the
    rules whose message names fields rather than values.
    """
    if error.validator == "type":
        expected = error.validator_value
        names = expected if isinstance(expected, list) else [expected]
        return "expected " + " or ".join(str(name) for name in names)
    if error.validator in {"required", "additionalProperties"}:
        # "'amount' is a required property", "('note' was unexpected)": field names only.
        return str(error.message)
    if error.validator in {"enum", "const"}:
        return "not one of the allowed values"
    return f"does not meet the schema's {error.validator!r} rule"


def pinned_protocol_descriptor() -> ProtocolDescriptor:
    return _PROTOCOL_DESCRIPTOR_ADAPTER.validate_python(protocol_descriptor())


def validate_action_event(action: HostAction, event: ActionEvent) -> None:
    """Re-authorize one renderer event against the Host's registered action."""

    if event.action_name != action.name:
        raise ValueError(
            f"Action event {event.action_name!r} does not match capability {action.name!r}."
        )
    _validate_instance(action.payload_schema, event.payload, label="action event payload")


#: The answer text is limited in UTF-8 bytes; the whole request, Widget included, to 1 MiB.
MAX_ANSWER_BYTES = 200 * 1024
MAX_ANSWER_REQUEST_BYTES = 1024 * 1024
#: The largest revision of a streamed surface: the largest integer JavaScript holds exactly, so
#: every SDK reads the same number. Anything larger is refused rather than rounded.
MAX_SURFACE_REVISION = 2**53 - 1


AnswerFormat: TypeAlias = Literal["markdown", "lp-mdx"]
#: The most Host actions one answer may declare for its buttons.
MAX_ANSWER_ACTIONS = 16
#: The most ``/data/`` paths one answer may offer for download.
MAX_ANSWER_EXPORTS = 16
#: A JSON Pointer below ``/data/`` with no empty segment and only ``~0``/``~1`` escapes.
EXPORT_PATH_PATTERN = r"^/data(?:/(?:[^/~]|~[01])+)+$"
AnswerExportPath: TypeAlias = Annotated[str, Field(pattern=EXPORT_PATH_PATTERN, max_length=512)]
#: Limits on Host-supplied grounding sources and entities for inline citations and entity cards.
SOURCE_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$"
AnswerSourceKind: TypeAlias = Literal["web", "code", "file"]
MAX_ANSWER_SOURCES = 64
MAX_ANSWER_ENTITIES = 64
MAX_ENTITY_FIELDS = 12
MAX_SOURCE_PATH_LENGTH = 400
MAX_SOURCE_FILE_NAME_LENGTH = 200
MAX_SOURCE_LINE_NUMBER = 1_000_000
MAX_SOURCE_PREVIEW_LENGTH = 4_000
MAX_SOURCE_PREVIEW_LINES = 40


def _split_preview_lines(value: str) -> list[str]:
    normalized = value.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")


def _validate_display_text(value: str, label: str, max_len: int) -> str:
    if _valid_display_text(value, max_len=max_len) is None:
        raise ValueError(f"{label} must contain visible text without disallowed control characters")
    return value


class AnswerSource(ContractModel):
    """A Host-supplied grounding source an LP-MDX ``<cite>`` tag may reference by ``id``."""

    id: str = Field(pattern=SOURCE_ID_PATTERN)
    kind: AnswerSourceKind = "web"
    title: str = Field(min_length=1, max_length=200)
    url: str | None = Field(default=None, min_length=1)
    site: str | None = Field(default=None, min_length=1, max_length=120)
    favicon_url: str | None = Field(default=None, min_length=1)
    excerpt: str | None = Field(default=None, min_length=1, max_length=500)
    path: str | None = Field(default=None, min_length=1, max_length=MAX_SOURCE_PATH_LENGTH)
    line_start: int | None = Field(default=None, ge=1, le=MAX_SOURCE_LINE_NUMBER)
    line_end: int | None = Field(default=None, ge=1, le=MAX_SOURCE_LINE_NUMBER)
    preview: str | None = Field(default=None, min_length=1, max_length=MAX_SOURCE_PREVIEW_LENGTH)
    preview_start_line: int | None = Field(default=None, ge=1, le=MAX_SOURCE_LINE_NUMBER)
    file_name: str | None = Field(default=None, min_length=1, max_length=MAX_SOURCE_FILE_NAME_LENGTH)

    @field_validator("title")
    @classmethod
    def visible_title(cls, value: str) -> str:
        return _validate_display_text(value, "source title", 200)

    @field_validator("site")
    @classmethod
    def visible_site(cls, value: str | None) -> str | None:
        return _validate_display_text(value, "source site", 120) if value is not None else None

    @field_validator("excerpt")
    @classmethod
    def visible_excerpt(cls, value: str | None) -> str | None:
        return _validate_display_text(value, "source excerpt", 500) if value is not None else None

    @field_validator("url")
    @classmethod
    def valid_link(cls, value: str | None) -> str | None:
        if value is not None and link_reference(value) is None:
            raise ValueError("source url must be a valid absolute link target")
        return value

    @field_validator("favicon_url")
    @classmethod
    def valid_favicon(cls, value: str | None) -> str | None:
        if value is not None and image_reference(value, max_len=MAX_HTTPS_URL_LENGTH) is None:
            raise ValueError("source favicon_url must be an HTTP, HTTPS, or image data URL")
        return value

    @field_validator("path")
    @classmethod
    def visible_path(cls, value: str | None) -> str | None:
        return (
            _validate_display_text(value, "source path", MAX_SOURCE_PATH_LENGTH)
            if value is not None
            else None
        )

    @field_validator("file_name")
    @classmethod
    def visible_file_name(cls, value: str | None) -> str | None:
        return (
            _validate_display_text(value, "source file_name", MAX_SOURCE_FILE_NAME_LENGTH)
            if value is not None
            else None
        )

    @field_validator("preview")
    @classmethod
    def valid_preview(cls, value: str | None) -> str | None:
        if value is None:
            return None
        _validate_display_text(value, "source preview", MAX_SOURCE_PREVIEW_LENGTH)
        if len(_split_preview_lines(value)) > MAX_SOURCE_PREVIEW_LINES:
            raise ValueError(f"source preview must contain at most {MAX_SOURCE_PREVIEW_LINES} lines")
        return value

    @model_validator(mode="after")
    def validate_source_kind_fields(self) -> "AnswerSource":
        if self.kind == "web":
            if self.url is None:
                raise ValueError("web source requires url")
            if self.site is None:
                raise ValueError("web source requires site")
            if any(
                value is not None
                for value in (
                    self.path,
                    self.line_start,
                    self.line_end,
                    self.preview,
                    self.preview_start_line,
                    self.file_name,
                )
            ):
                raise ValueError("web source may not set code or file fields")
        elif self.kind == "code":
            if self.path is None:
                raise ValueError("code source requires path")
            if self.line_start is None:
                raise ValueError("code source requires line_start")
            if self.line_end is not None and self.line_end < self.line_start:
                raise ValueError("code source line_end must be greater than or equal to line_start")
            if (self.preview is None) != (self.preview_start_line is None):
                raise ValueError("code source preview and preview_start_line must be provided together")
            if self.file_name is not None:
                raise ValueError("code source may not set file_name")
        else:  # self.kind == "file"
            if self.file_name is None:
                raise ValueError("file source requires file_name")
            if any(
                value is not None
                for value in (self.line_start, self.line_end, self.preview, self.preview_start_line)
            ):
                raise ValueError("file source may not set code line or preview fields")
        return self


class AnswerEntityField(ContractModel):
    """One key-value attribute shown inside an entity card."""

    label: str = Field(min_length=1, max_length=80)
    value: str = Field(min_length=1, max_length=240)

    @field_validator("label")
    @classmethod
    def visible_label(cls, value: str) -> str:
        return _validate_display_text(value, "entity field label", 80)

    @field_validator("value")
    @classmethod
    def visible_value(cls, value: str) -> str:
        return _validate_display_text(value, "entity field value", 240)


class AnswerEntity(ContractModel):
    """A Host-supplied entity an LP-MDX ``<entity>`` tag may reference by ``id``."""

    id: str = Field(pattern=SOURCE_ID_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=60)
    image_url: str | None = Field(default=None, min_length=1)
    subtitle: str | None = Field(default=None, min_length=1, max_length=200)
    fields: list[AnswerEntityField] | None = Field(default=None, max_length=MAX_ENTITY_FIELDS)
    url: str | None = Field(default=None, min_length=1)

    @field_validator("name")
    @classmethod
    def visible_name(cls, value: str) -> str:
        return _validate_display_text(value, "entity name", 120)

    @field_validator("category")
    @classmethod
    def visible_category(cls, value: str) -> str:
        return _validate_display_text(value, "entity category", 60)

    @field_validator("subtitle")
    @classmethod
    def visible_subtitle(cls, value: str | None) -> str | None:
        return _validate_display_text(value, "entity subtitle", 200) if value is not None else None

    @field_validator("image_url")
    @classmethod
    def valid_image(cls, value: str | None) -> str | None:
        if value is not None and image_reference(value, max_len=MAX_HTTPS_URL_LENGTH) is None:
            raise ValueError("entity image_url must be an HTTP, HTTPS, or image data URL")
        return value

    @field_validator("url")
    @classmethod
    def valid_link(cls, value: str | None) -> str | None:
        if value is not None and link_reference(value) is None:
            raise ValueError("entity url must be a valid absolute link target")
        return value


class AnswerAction(ContractModel):
    """A Host action an LP-MDX answer may name on a button.

    The same fields as a Widget's ``HostAction`` without ``label`` and ``payload_bindings``: in
    an answer the button's text is its label, and the tag writes the payload as a literal,
    which the compiler checks against ``payload_schema`` before the button is drawn. The Host
    still validates every event it receives.
    """

    name: str = Field(pattern=ACTION_NAME_PATTERN)
    risk: ActionRisk
    loading_behavior: ActionLoadingBehavior
    invokes_model: bool
    payload_schema: JsonObject

    @model_validator(mode="after")
    def validate_payload_contract(self) -> "AnswerAction":
        _check_closed_payload_schema(self.name, self.payload_schema)
        return self


class AnswerCompileRequest(ContractModel):
    """Compile the answer written so far into one whole-answer surface.

    Stateless: ``answer`` is the whole text so far, so any request can be replayed on its own.
    ``revision`` grows with every request for one ``surface_id`` and comes back on the artifact;
    ``done`` is true only once the model has finished. ``widget`` is used only when ``done``.

    ``format`` says how ``answer`` is written: ``markdown`` (CommonMark and GFM) or ``lp-mdx``
    (the same Markdown plus LittlePress component tags). ``actions``, ``data`` and ``exports``
    are read only for ``lp-mdx``: the Host actions its buttons and forms may name, and the
    Host's JSON, the only place an image address or chart rows may come from. Controls, local
    actions and ``visible`` name paths in it as ``/data/<key>…``; each top-level key the answer
    uses is copied into the surface's data model, and the rest of ``data`` is not. ``exports``
    lists the ``/data/`` paths the Host lets the reader save as a file: a ``<download>`` tag
    draws a button only for a path in it or below one, which reading a path does not allow.
    """

    contract_version: Literal["1.0"]
    request_id: str = Field(pattern=ID_PATTERN)
    surface_id: str = Field(pattern=ID_PATTERN)
    revision: int = Field(ge=0, le=MAX_SURFACE_REVISION)
    answer: str
    done: bool
    locale: str = Field(min_length=2, max_length=32)
    widget: SurfaceArtifact | None = None
    format: AnswerFormat = "markdown"
    actions: list[AnswerAction] | None = Field(default=None, max_length=MAX_ANSWER_ACTIONS)
    data: JsonObject | None = None
    exports: list[AnswerExportPath] | None = Field(default=None, max_length=MAX_ANSWER_EXPORTS)
    sources: list[AnswerSource] | None = Field(default=None, max_length=MAX_ANSWER_SOURCES)
    entities: list[AnswerEntity] | None = Field(default=None, max_length=MAX_ANSWER_ENTITIES)

    @field_validator("exports")
    @classmethod
    def unique_exports(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and len(value) != len(set(value)):
            raise ValueError("export paths must be unique")
        return value

    @field_validator("data")
    @classmethod
    def json_data(cls, value: JsonObject | None) -> JsonObject | None:
        validate_input_json(value)
        return value

    @field_validator("actions")
    @classmethod
    def unique_actions(cls, value: list[AnswerAction] | None) -> list[AnswerAction] | None:
        names = [action.name for action in value or []]
        if len(names) != len(set(names)):
            raise ValueError("action names must be unique")
        return value

    @field_validator("sources")
    @classmethod
    def unique_sources(cls, value: list[AnswerSource] | None) -> list[AnswerSource] | None:
        ids = [source.id for source in value or []]
        if len(ids) != len(set(ids)):
            raise ValueError("source ids must be unique")
        return value

    @field_validator("entities")
    @classmethod
    def unique_entities(cls, value: list[AnswerEntity] | None) -> list[AnswerEntity] | None:
        ids = [entity.id for entity in value or []]
        if len(ids) != len(set(ids)):
            raise ValueError("entity ids must be unique")
        return value

    @model_validator(mode="before")
    @classmethod
    def input_budget(cls, value: Any) -> Any:
        if isinstance(value, dict):
            value = {
                key: item.model_dump(mode="json") if isinstance(item, BaseModel)
                else [entry.model_dump(mode="json") if isinstance(entry, BaseModel) else entry for entry in item]
                if isinstance(item, list) else item
                for key, item in value.items()
            }
            if _json_byte_size(value) > MAX_ANSWER_REQUEST_BYTES:
                raise PydanticCustomError("input_size", "request JSON exceeds 1 MiB")
        return value

    @field_validator("answer")
    @classmethod
    def answer_budget(cls, value: str) -> str:
        if len(value.encode("utf-8")) > MAX_ANSWER_BYTES:
            raise PydanticCustomError("answer_size", "answer exceeds 200 KiB of UTF-8")
        return value


SURFACE_UPDATE_OPERATIONS: Final[frozenset[str]] = frozenset({"updateComponents", "updateDataModel"})


class SurfaceUpdate(ContractModel):
    """The changes from one revision of a surface to the next, for an app that already holds it.

    A Host computes it from two artifacts and sends it instead of the whole snapshot. The app
    applies it only on top of ``base_revision`` of the same ``surface_id``; otherwise it asks for
    a snapshot. It never creates or deletes the surface.
    """

    contract_version: Literal["1.0"]
    surface_id: str = Field(pattern=ID_PATTERN)
    base_revision: int = Field(ge=0, le=MAX_SURFACE_REVISION)
    revision: int = Field(ge=1, le=MAX_SURFACE_REVISION)
    messages: list[JsonObject] = Field(min_length=1)

    @model_validator(mode="after")
    def only_updates_of_this_surface(self) -> "SurfaceUpdate":
        if self.revision <= self.base_revision:
            raise ValueError("revision must be greater than base_revision")
        issues = validate_a2ui_envelope_messages(self.messages)
        if issues:
            raise ValueError(f"invalid pinned A2UI message at {issues[0].path}: {issues[0].message}")
        for index, message in enumerate(self.messages):
            operations = [key for key in message if key != "version"]
            if len(operations) != 1 or operations[0] not in SURFACE_UPDATE_OPERATIONS:
                raise ValueError(f"update message {index} must be updateComponents or updateDataModel")
            body = message[operations[0]]
            if not isinstance(body, dict) or body.get("surfaceId") != self.surface_id:
                raise ValueError(f"update message {index} targets a different surface_id")
        return self


GENERATION_CONTRACT_MODELS: tuple[type[ContractModel], ...] = (
    GenerateRequest,
    AnswerCompileRequest,
    SurfaceUpdate,
    SurfaceArtifact,
    GenerationEvent,
    GenerationError,
    ActionEvent,
    CatalogManifest,
)

class UsageSummary(BaseModel):
    """Estimated usage of one run.

    `provider` and `model` are `null` until the run has called a model: a run that was just
    accepted, an `engine=offline` run, and a run that failed before its first provider call
    all report `null` rather than a placeholder string.

    `reasoning_tokens` is the part of `output_tokens` the model spent thinking, already
    counted there and in the cost. `null` means the model reported no count (DeepSeek with
    thinking turned off, or a run that has not called a model); `0` means it reported zero.

    `model_calls` is how many calls the run sent to the model: the first one, a repair, a
    retry after a passing provider error, and calls that failed all count. `0` for
    `engine=offline`; `null` until the run has finished.
    """

    # `model_calls` starts with Pydantic's reserved `model_` prefix; it names no method.
    model_config = ConfigDict(protected_namespaces=())

    provider: str | None = None
    model: str | None = None
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    reasoning_tokens: int | None = Field(default=None, ge=0)
    estimated_cost_usd: float = Field(default=0, ge=0)
    model_calls: int | None = Field(default=None, ge=0)


__all__ = [
    "UsageSummary",
    "ACTION_NAME_PATTERN",
    "GENERATION_CONTRACT_MODELS",
    "CONTRACT_VERSION",
    "MAX_ANSWER_ACTIONS",
    "MAX_ANSWER_BYTES",
    "MAX_ANSWER_ENTITIES",
    "MAX_ANSWER_REQUEST_BYTES",
    "MAX_ANSWER_SCRIPTS",
    "MAX_ANSWER_SOURCES",
    "MAX_ENTITY_FIELDS",
    "MAX_SCRIPT_BYTES",
    "MAX_SURFACE_REVISION",
    "SOURCE_ID_PATTERN",
    "ActionEvent",
    "AnswerAction",
    "AnswerCompileRequest",
    "AnswerEntity",
    "AnswerEntityField",
    "AnswerFormat",
    "AnswerSource",
    "AnswerSourceKind",
    "ActionPayloadBinding",
    "ArtifactSource",
    "AuthoringFormat",
    "CatalogComponent",
    "CatalogManifest",
    "CatalogReference",
    "GenerateRequest",
    "GenerationError",
    "GenerationEvent",
    "HostAction",
    "HostActions",
    "ProtocolDescriptor",
    "PayloadValidationIssue",
    "RenderTarget",
    "RootChrome",
    "ScriptAsset",
    "SurfaceArtifact",
    "SurfaceUpdate",
    "pinned_protocol_descriptor",
    "has_text",
    "json_byte_size",
    "payload_schema_problem",
    "validate_payload_instance",
    "UnusablePayloadSchema",
    "validate_action_event",
    "has_material",
    "validate_input_json",
]
