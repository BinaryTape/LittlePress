"""Canonical R1 program runtime wire values and their bounded JSON schema."""

from __future__ import annotations

import json
import math
from copy import deepcopy
from typing import Annotated, Any, Callable, Literal, TypeVar

from pydantic import ConfigDict, Field, ValidationError, field_validator, model_validator

from .generation import ContractModel
from .aegis import IDENTIFIER_PATTERN, PORT_PATTERN, _json_integer

RUNTIME_SCHEMA_ID = "https://littlepress.ai/schemas/aegis-runtime-v1.json"
PROGRAM_RUNTIME_LIMITS = {
    "manifest_bytes": 65536,
    "runtime_bytes": 5242880,
    "message_bytes": 32768,
    "container_depth": 32,
    "frame_primitives": 500,
    "frame_targets": 100,
    "coordinate": 65536,
    "canvas_pixels": 4000000,
    "heap_bytes": 8388608,
    "stack_bytes": 262144,
    "initialization_ms": 500,
    "evaluation_ms": 60,
    "promise_jobs": 256,
    "messages_per_turn": 32,
    "worker_timeout_ms": 700,
    "first_frame_ms": 10000,
    "action_pending": 32,
    "invocation_records": 256,
}
Identifier = Annotated[str, Field(pattern=IDENTIFIER_PATTERN, min_length=1, max_length=160)]
PortName = Annotated[str, Field(pattern=PORT_PATTERN)]
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$", min_length=64, max_length=64)]
SafeInt = Annotated[int, Field(ge=0, le=9007199254740991)]
Epoch = Annotated[int, Field(ge=1, le=9007199254740991)]
Coordinate = Annotated[
    float,
    Field(
        ge=-PROGRAM_RUNTIME_LIMITS["coordinate"],
        le=PROGRAM_RUNTIME_LIMITS["coordinate"],
        allow_inf_nan=False,
    ),
]
Extent = Annotated[float, Field(ge=0, le=PROGRAM_RUNTIME_LIMITS["coordinate"], allow_inf_nan=False)]
PositiveExtent = Annotated[
    float, Field(gt=0, le=PROGRAM_RUNTIME_LIMITS["coordinate"], allow_inf_nan=False)
]
Color = Literal["background", "foreground", "muted", "accent", "positive", "danger"]
ReadableFrameText = Annotated[
    str,
    Field(
        min_length=1,
        max_length=4096,
        pattern=r"[^\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]",
    ),
]


class _WireModel(ContractModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, hide_input_in_errors=True, regex_engine="python-re"
    )

    @model_validator(mode="before")
    @classmethod
    def reject_unknown(cls, value: Any) -> Any:
        if type(value) is dict and any(key not in cls.model_fields for key in value):
            raise ValueError("unknown fields are not allowed")
        return value


class RuntimeAsset(_WireModel):
    asset_key: Identifier
    media_type: Literal["text/html", "text/javascript"]
    size_bytes: int = Field(ge=1, le=PROGRAM_RUNTIME_LIMITS["runtime_bytes"])
    sha256: Sha256
    _integer = field_validator("size_bytes", mode="before")(_json_integer)


class RuntimeAssets(_WireModel):
    bootstrap_html: RuntimeAsset
    bootstrap_script: RuntimeAsset
    display_script: RuntimeAsset
    worker_script: RuntimeAsset


class AegisRuntimeManifest(_WireModel):
    schema_version: Literal["1.0"]
    runtime_id: Literal["aegis-quickjs-2d"]
    runtime_version: Literal["1.0.0"]
    bridge_version: Literal[1]
    assets: RuntimeAssets

    @model_validator(mode="after")
    def check_assets(self) -> AegisRuntimeManifest:
        roles = (
            ("bootstrap_html", "bootstrap.html", "text/html"),
            ("bootstrap_script", "bootstrap.js", "text/javascript"),
            ("display_script", "display.js", "text/javascript"),
            ("worker_script", "worker.js", "text/javascript"),
        )
        total = 0
        for role, key, media in roles:
            asset = getattr(self.assets, role)
            if asset.asset_key != key or asset.media_type != media:
                raise ValueError("runtime asset role has the wrong key or media type")
            total += asset.size_bytes
        if total > PROGRAM_RUNTIME_LIMITS["runtime_bytes"]:
            raise ValueError("runtime asset bytes exceed 5 MiB")
        return self

    _bridge_integer = field_validator("bridge_version", mode="before")(_json_integer)


class AegisState(_WireModel):
    revision: SafeInt
    inputs: dict[PortName, Any] = Field(
        max_length=64, json_schema_extra={"additionalProperties": False}
    )
    _revision_integer = field_validator("revision", mode="before")(_json_integer)


class Point(_WireModel):
    x: Coordinate
    y: Coordinate


class Rect(_WireModel):
    type: Literal["rect"]
    x: Coordinate
    y: Coordinate
    width: Extent
    height: Extent
    color: Color


class Circle(_WireModel):
    type: Literal["circle"]
    x: Coordinate
    y: Coordinate
    radius: Extent
    color: Color


class Line(_WireModel):
    type: Literal["line"]
    x1: Coordinate
    y1: Coordinate
    x2: Coordinate
    y2: Coordinate
    width: float = Field(ge=1, le=16, allow_inf_nan=False)
    color: Color


class Polyline(_WireModel):
    type: Literal["polyline"]
    points: list[Point] = Field(min_length=2, max_length=128)
    width: float = Field(ge=1, le=16, allow_inf_nan=False)
    color: Color


class Text(_WireModel):
    type: Literal["text"]
    x: Coordinate
    y: Coordinate
    text: str = Field(min_length=1, max_length=4096)
    size: float = Field(ge=12, le=48, allow_inf_nan=False)
    color: Color


Primitive = Annotated[Rect | Circle | Line | Polyline | Text, Field(discriminator="type")]


class Target(_WireModel):
    id: Identifier
    label: ReadableFrameText
    x: Coordinate
    y: Coordinate
    width: PositiveExtent
    height: PositiveExtent
    selected: bool
    movable: bool


class AegisFrame(_WireModel):
    state_revision: SafeInt
    summary: ReadableFrameText
    primitives: list[Primitive] = Field(max_length=PROGRAM_RUNTIME_LIMITS["frame_primitives"])
    targets: list[Target] = Field(max_length=PROGRAM_RUNTIME_LIMITS["frame_targets"])
    animate: bool | None = None

    @model_validator(mode="after")
    def unique_targets(self) -> AegisFrame:
        if len({target.id for target in self.targets}) != len(self.targets):
            raise ValueError("target IDs must be unique")
        return self

    _revision_integer = field_validator("state_revision", mode="before")(_json_integer)


class AegisInput(_WireModel):
    type: Literal["activate", "pointerdown", "pointermove", "pointerup", "move", "zoom", "resize", "tick"]
    target_id: Identifier | None
    x: float = Field(allow_inf_nan=False)
    y: float = Field(allow_inf_nan=False)
    dx: float = Field(allow_inf_nan=False)
    dy: float = Field(allow_inf_nan=False)
    width: float = Field(allow_inf_nan=False)
    height: float = Field(allow_inf_nan=False)
    revision: SafeInt
    elapsed_ms: float = Field(default=0, ge=0, le=250, allow_inf_nan=False)
    _revision_integer = field_validator("revision", mode="before")(_json_integer)


class _Outcome(_WireModel):
    status: str


class Succeeded(_Outcome):
    status: Literal["succeeded"]
    value: Any


class Cancelled(_Outcome):
    status: Literal["cancelled"]


class Rejected(_Outcome):
    status: Literal["rejected"]
    code: Identifier


class Failed(_Outcome):
    status: Literal["failed"]
    code: Identifier


class Unknown(_Outcome):
    status: Literal["unknown"]
    code: Identifier


AegisActionOutcome = Annotated[
    Succeeded | Cancelled | Rejected | Failed | Unknown, Field(discriminator="status")
]


class EmptyPayload(_WireModel):
    pass


class SetOutputPayload(_WireModel):
    name: PortName
    value: Any
    expected_revision: SafeInt
    _integer = field_validator("expected_revision", mode="before")(_json_integer)


class InvokePayload(_WireModel):
    name: Identifier
    args: Any
    invocation_id: Identifier


class ClientEffectPayload(_WireModel):
    name: Literal["openUrl"]
    url: str = Field(min_length=1, max_length=4096)


class FirstFramePayload(_WireModel):
    state_revision: SafeInt
    _integer = field_validator("state_revision", mode="before")(_json_integer)


class FailedPayload(_WireModel):
    code: Identifier


class ResultError(_WireModel):
    code: Identifier


class ResultSuccess(_WireModel):
    ok: Literal[True]
    value: Any


class ResultFailure(_WireModel):
    ok: Literal[False]
    error: ResultError


PayloadModel = (
    EmptyPayload
    | AegisState
    | SetOutputPayload
    | InvokePayload
    | ClientEffectPayload
    | FirstFramePayload
    | FailedPayload
    | ResultSuccess
    | ResultFailure
)
_PAYLOADS: dict[str, type[_WireModel]] = {
    "ready": EmptyPayload,
    "state": AegisState,
    "set_output": SetOutputPayload,
    "invoke": InvokePayload,
    "client_effect": ClientEffectPayload,
    "first_frame": FirstFramePayload,
    "failed": FailedPayload,
    "pause": EmptyPayload,
    "resume": EmptyPayload,
    "dispose": EmptyPayload,
}


class AegisEnvelope(_WireModel):
    bridge_version: Literal[1]
    instance_id: Identifier
    session_id: Identifier
    execution_epoch: Epoch
    request_id: Identifier
    kind: Literal[
        "ready",
        "state",
        "set_output",
        "invoke",
        "client_effect",
        "first_frame",
        "failed",
        "result",
        "pause",
        "resume",
        "dispose",
    ]
    payload: Any

    @model_validator(mode="after")
    def check_payload(self) -> AegisEnvelope:
        model: Any
        if self.kind == "result":
            if type(self.payload) is not dict or type(self.payload.get("ok")) is not bool:
                raise ValueError("result payload requires a boolean ok")
            model = ResultSuccess if self.payload["ok"] else ResultFailure
        else:
            model = _PAYLOADS[self.kind]
        self.payload = model.model_validate(self.payload).model_dump()
        return self

    _integers = field_validator("bridge_version", "execution_epoch", mode="before")(_json_integer)


class AegisRuntimeError(ValueError):
    """Stable wire failure; never retains input or Pydantic diagnostic values."""

    def __init__(self, code: str, path: str = "", rule: str = "invalid") -> None:
        self.code, self.path, self.rule = code, path, rule
        super().__init__(f"{code}: {path or '<root>'}: {rule}")


T = TypeVar("T")


def _parse(
    value: Any,
    validate: Callable[[Any], T],
    code: str,
    byte_limit: int = PROGRAM_RUNTIME_LIMITS["message_bytes"],
) -> T:
    try:
        if type(value) is str:
            if len(value.encode("utf-8")) > byte_limit:
                raise AegisRuntimeError(code, "", "bytes")
            value = json.loads(value)
        if type(value) is not dict:
            raise AegisRuntimeError(code, "", "object")
        _check_runtime_json(value, byte_limit)
        value = json.loads(
            json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        )
        return validate(value)
    except AegisRuntimeError:
        raise
    except (ValueError, TypeError, UnicodeError, ValidationError) as exc:
        if isinstance(exc, ValidationError):
            error = exc.errors(include_input=False, include_context=False, include_url=False)[0]
            # Only schema-owned path segments are safe to surface. Dynamic keys are suppressed.
            path = "".join(
                "/" + str(part)
                for part in error["loc"]
                if isinstance(part, int) or str(part) in _SAFE_PATHS
            )
            rule = str(error["type"])
        else:
            path, rule = "", "invalid"
    raise AegisRuntimeError(code, path, rule)


_SAFE_PATHS = frozenset(
    {
        "assets",
        "bootstrap_html",
        "bootstrap_script",
        "display_script",
        "worker_script",
        "asset_key",
        "media_type",
        "size_bytes",
        "sha256",
        "schema_version",
        "runtime_id",
        "runtime_version",
        "bridge_version",
        "revision",
        "inputs",
        "state_revision",
        "summary",
        "primitives",
        "targets",
        "type",
        "x",
        "y",
        "x1",
        "y1",
        "x2",
        "y2",
        "width",
        "height",
        "radius",
        "points",
        "text",
        "size",
        "color",
        "id",
        "label",
        "selected",
        "movable",
        "target_id",
        "dx",
        "dy",
        "status",
        "value",
        "code",
        "name",
        "args",
        "expected_revision",
        "invocation_id",
        "url",
        "ok",
        "error",
        "instance_id",
        "session_id",
        "execution_epoch",
        "request_id",
        "kind",
        "payload",
    }
)


def _check_runtime_json(value: Any, byte_limit: int) -> None:
    stack: list[tuple[Any, int, frozenset[int]]] = [(value, 0, frozenset())]
    budget = byte_limit
    while stack:
        item, depth, ancestors = stack.pop()
        budget -= 1
        if type(item) in (dict, list):
            if depth >= PROGRAM_RUNTIME_LIMITS["container_depth"] or id(item) in ancestors:
                raise ValueError("depth or cycle")
            if len(item) > budget:
                raise ValueError("size")
            branch = ancestors | {id(item)}
            if type(item) is dict:
                for key, child in item.items():
                    if type(key) is not str:
                        raise ValueError("key")
                    budget -= len(key.encode("utf-8"))
                    stack.append((child, depth + 1, branch))
            else:
                stack.extend((child, depth + 1, branch) for child in item)
        elif type(item) is str:
            budget -= len(item.encode("utf-8"))
        elif item is None or type(item) in (bool, int):
            pass
        elif type(item) is float and math.isfinite(item):
            pass
        else:
            raise ValueError("json")
        if budget < 0:
            raise ValueError("size")
    if (
        len(
            json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode(
                "utf-8"
            )
        )
        > byte_limit
    ):
        raise ValueError("size")


def parse_aegis_runtime_manifest(value: Any) -> AegisRuntimeManifest:
    return _parse(
        value,
        AegisRuntimeManifest.model_validate,
        "invalid_runtime_manifest",
        PROGRAM_RUNTIME_LIMITS["manifest_bytes"],
    )


def parse_aegis_envelope(value: Any) -> AegisEnvelope:
    return _parse(value, AegisEnvelope.model_validate, "invalid_envelope")


def parse_aegis_frame(value: Any) -> AegisFrame:
    return _parse(value, AegisFrame.model_validate, "invalid_frame")


def parse_aegis_state(value: Any) -> AegisState:
    return _parse(value, AegisState.model_validate, "invalid_state")


def parse_aegis_input(value: Any) -> AegisInput:
    return _parse(value, AegisInput.model_validate, "invalid_input")


def parse_aegis_action_outcome(value: Any) -> Any:
    from pydantic import TypeAdapter

    adapter: TypeAdapter[Any] = TypeAdapter(AegisActionOutcome)
    return _parse(
        value,
        lambda payload: adapter.validate_python(payload, strict=True),
        "invalid_action_outcome",
    )


def build_aegis_runtime_schemas() -> dict[str, Any]:
    """Export independent entry schemas from Python owner models."""
    from pydantic import TypeAdapter

    models: dict[str, Any] = {
        "manifest": AegisRuntimeManifest,
        "envelope": AegisEnvelope,
        "state": AegisState,
        "frame": AegisFrame,
        "input": AegisInput,
        "action_outcome": TypeAdapter(AegisActionOutcome),
    }
    result = {}
    for name, model in models.items():
        schema = (
            model.json_schema(ref_template="#/$defs/{model}")
            if isinstance(model, TypeAdapter)
            else model.model_json_schema(ref_template="#/$defs/{model}")
        )
        if name == "envelope":
            # The public schema validates each kind's payload, including success/failure result.
            payloads = {}
            for kind, payload_model in _PAYLOADS.items():
                payloads[kind] = payload_model.model_json_schema(ref_template="#/$defs/{model}")
            success_rule = ResultSuccess.model_json_schema()
            failure_rule = ResultFailure.model_json_schema()
            schema.setdefault("$defs", {}).update(failure_rule.pop("$defs", {}))
            payloads["result"] = {"oneOf": [success_rule, failure_rule]}
            for kind, payload in payloads.items():
                if "$defs" in payload:
                    schema.setdefault("$defs", {}).update(payload.pop("$defs"))
            schema["allOf"] = [
                {
                    "if": {"properties": {"kind": {"const": kind}}},
                    "then": {"properties": {"payload": payload}},
                }
                for kind, payload in payloads.items()
            ]
        schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
        schema["$id"] = RUNTIME_SCHEMA_ID.replace(".json", f"-{name}.json")
        schema["x-resource-limits"] = PROGRAM_RUNTIME_LIMITS.copy()
        if name == "manifest":
            for role, key, media in (
                ("bootstrap_html", "bootstrap.html", "text/html"),
                ("bootstrap_script", "bootstrap.js", "text/javascript"),
                ("display_script", "display.js", "text/javascript"),
                ("worker_script", "worker.js", "text/javascript"),
            ):
                # Role-specific fixed names are authored here, then consumed by every validator.
                asset_rule = deepcopy(schema["$defs"]["RuntimeAsset"])
                asset_rule["properties"]["asset_key"] = {"const": key}
                asset_rule["properties"]["media_type"] = {"const": media}
                schema["$defs"]["RuntimeAssets"]["properties"][role] = asset_rule
        pending: list[Any] = [schema]
        while pending:
            item = pending.pop()
            if isinstance(item, dict):
                if "const" in item:
                    item.setdefault("enum", [item["const"]])
                pending.extend(item.values())
            elif isinstance(item, list):
                pending.extend(item)
        result[name] = schema
    return result
