"""Host-facing wire values of the ``aegis-quickjs-ui`` program runtime.

This runtime lives beside ``aegis-quickjs-2d``. A Host verifies its files with the
manifest below and talks to it with the same envelope as the first runtime, plus three
kinds: ``report`` (the program says what just happened), ``content_size`` (the height
the drawn content needs) and ``environment`` (the Host changed its theme, language or
appearance while the program runs). What the program may draw is checked by the
runtime's own fixed display code and is not part of the Host contract.
"""

from __future__ import annotations

import json
from copy import deepcopy
from typing import Annotated, Any, Literal

from pydantic import Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema

from .aegis import _json_integer
from .aegis_runtime import (
    AegisActionOutcome,
    AegisState,
    Epoch,
    Identifier,
    ResultFailure,
    ResultSuccess,
    RuntimeAsset,
    RuntimeAssets,
    _PAYLOADS,
    _WireModel,
    _parse,
)

UI_RUNTIME_SCHEMA_ID = "https://littlepress.ai/schemas/aegis-ui-runtime-v1.json"
UI_RUNTIME_ID = "aegis-quickjs-ui"
UI_RUNTIME_VERSION = "2.0.0"
UI_RUNTIME_IMAGE_VERSION = "2.1.0"
# 2.2.0 keeps the 2.1.0 image contract and adds the scene effects of its 3D module (frozen).
UI_RUNTIME_CINEMATIC_VERSION = "2.2.0"
# 2.3.0 keeps the 2.2.0 contract and adds instanced meshes and procedural reflections.
UI_RUNTIME_SCENE_VERSION = "2.3.0"
UI_RUNTIME_VERSIONS = (UI_RUNTIME_VERSION, UI_RUNTIME_IMAGE_VERSION)
# Default Host-authorized raster image limits carried inside the 2.1.0 runtime manifest.
AEGIS_UI_IMAGE_LIMITS = {
    "max_bytes": 2 * 1024 * 1024,
    "total_bytes": 6 * 1024 * 1024,
    "max_pixels": 4_000_000,
    "max_side": 4096,
    "max_keys": 8,
    "max_nodes": 24,
    "media_types": ["image/png", "image/jpeg", "image/webp"],
}
# Limits a Host enforces. Limits on the program itself (heap, nodes, drawing commands)
# belong to the runtime's fixed code and change only with a new manifest.
AEGIS_UI_HOST_LIMITS = {
    "manifest_bytes": 65536,
    "runtime_bytes": 8388608,
    "modules": 8,
    "message_bytes": 32768,
    "container_depth": 32,
    "report_bytes": 2048,
    "content_extent": 100000,
    "worker_timeout_ms": 2000,
    "first_frame_ms": 10000,
    "action_pending": 32,
    "invocation_records": 256,
}
_ROLES = (
    ("bootstrap_html", "bootstrap.html", "text/html"),
    ("bootstrap_script", "bootstrap.js", "text/javascript"),
    ("display_script", "display.js", "text/javascript"),
    ("worker_script", "worker.js", "text/javascript"),
)
ReportName = Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_.-]{0,63}(?![\s\S])")]
ContentExtent = Annotated[int, Field(ge=0, le=AEGIS_UI_HOST_LIMITS["content_extent"])]
ImageMediaType = Literal["image/png", "image/jpeg", "image/webp"]


class AegisUiImageLimits(_WireModel):
    """Single-source Host-authorized raster image limits carried by the 2.1.0 runtime manifest."""

    max_bytes: int = Field(ge=1, le=2 * 1024 * 1024)
    total_bytes: int = Field(ge=1, le=8 * 1024 * 1024)
    max_pixels: int = Field(ge=1, le=4_000_000)
    max_side: int = Field(ge=1, le=4096)
    max_keys: int = Field(ge=1, le=16)
    max_nodes: int = Field(ge=1, le=64)
    media_types: list[ImageMediaType] = Field(min_length=1, max_length=3)

    _integers = field_validator(
        "max_bytes", "total_bytes", "max_pixels", "max_side", "max_keys", "max_nodes",
        mode="before",
    )(_json_integer)

    @model_validator(mode="after")
    def check_bounds(self) -> AegisUiImageLimits:
        if self.total_bytes < self.max_bytes:
            raise ValueError("image_limits.total_bytes must be at least max_bytes")
        if self.max_pixels > self.max_side * self.max_side:
            raise ValueError("image_limits.max_pixels exceeds max_side * max_side")
        if len(set(self.media_types)) != len(self.media_types):
            raise ValueError("image_limits.media_types must be unique")
        return self


class AegisUiRuntimeManifest(_WireModel):
    """The four fixed files every Host loads, and files the display asks for on demand."""

    schema_version: Literal["1.0"]
    runtime_id: Literal["aegis-quickjs-ui"]
    runtime_version: Literal["2.0.0", "2.1.0", "2.2.0", "2.3.0"]
    bridge_version: Literal[1]
    assets: RuntimeAssets
    modules: list[RuntimeAsset] = Field(max_length=AEGIS_UI_HOST_LIMITS["modules"])
    image_limits: AegisUiImageLimits | SkipJsonSchema[None] = None

    @field_validator("image_limits", mode="before")
    @classmethod
    def image_limits_is_an_object(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("image_limits must be an object when present")
        return value

    @model_validator(mode="after")
    def check_assets(self) -> AegisUiRuntimeManifest:
        total = 0
        fixed = set()
        for role, key, media in _ROLES:
            asset = getattr(self.assets, role)
            if asset.asset_key != key or asset.media_type != media:
                raise ValueError("runtime asset role has the wrong key or media type")
            fixed.add(key)
            total += asset.size_bytes
        seen: set[str] = set()
        for module in self.modules:
            if (
                module.media_type != "text/javascript"
                or not module.asset_key.endswith(".js")
                or module.asset_key in fixed
                or module.asset_key in seen
                or module.asset_key == "manifest.json"
            ):
                raise ValueError("runtime module has a duplicate or reserved key")
            seen.add(module.asset_key)
            total += module.size_bytes
        if total > AEGIS_UI_HOST_LIMITS["runtime_bytes"]:
            raise ValueError("runtime asset bytes exceed 8 MiB")
        if self.runtime_version == "2.0.0" and self.image_limits is not None:
            raise ValueError("2.0.0 manifest cannot declare image_limits")
        if self.runtime_version in ("2.1.0", "2.2.0", "2.3.0") and self.image_limits is None:
            raise ValueError(f"{self.runtime_version} manifest requires image_limits")
        return self

    _bridge_integer = field_validator("bridge_version", mode="before")(_json_integer)


class ReportPayload(_WireModel):
    """What the program says happened. The Host treats both fields as untrusted text."""

    name: ReportName
    data: Any

    @field_validator("data")
    @classmethod
    def data_fits(cls, value: Any) -> Any:
        # Same measure as the TypeScript and Android Hosts: compact JSON, UTF-8 bytes.
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if len(text.encode("utf-8")) > AEGIS_UI_HOST_LIMITS["report_bytes"]:
            raise ValueError("report data exceeds 2048 bytes")
        return value


class ContentSizePayload(_WireModel):
    width: ContentExtent
    height: ContentExtent
    _integers = field_validator("width", "height", mode="before")(_json_integer)


Color = Annotated[str, Field(pattern=r"^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})(?![\s\S])")]
TextSize = Annotated[float, Field(ge=8, le=96)]
ControlSize = Annotated[float, Field(ge=16, le=128)]
Radius = Annotated[float, Field(ge=0, le=999)]
Space = Annotated[float, Field(ge=0, le=64)]


class AppearanceColors(_WireModel):
    """The colours the runtime draws with, already chosen by the Host for light or dark."""

    bg: Color
    surface: Color
    border: Color
    text: Color
    muted: Color
    accent: Color
    accentText: Color
    positive: Color
    danger: Color
    warning: Color
    track: Color


class AppearanceText(_WireModel):
    """Final font sizes in CSS px. The Host has applied the user's font size already."""

    body: TextSize
    title: TextSize
    heading: TextSize
    caption: TextSize


class AppearanceRadius(_WireModel):
    control: Radius
    card: Radius
    pill: Radius


class AppearanceSpace(_WireModel):
    gap: Space
    cardPadding: Space
    cardGap: Space


class AegisUiAppearance(_WireModel):
    """How the program area looks, as values the runtime uses directly (CSS px)."""

    color: AppearanceColors
    text: AppearanceText
    boldText: bool
    minTouchTarget: ControlSize
    controlHeight: ControlSize
    radius: AppearanceRadius
    space: AppearanceSpace


class AegisUiEnvironment(_WireModel):
    """The Host's environment at launch and in an ``environment`` message.

    Without ``appearance`` the runtime uses its built-in look for ``theme``.
    """

    theme: Literal["light", "dark"]
    locale: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,159}(?![\s\S])")
    reducedMotion: bool
    appearance: AegisUiAppearance | SkipJsonSchema[None] = None

    @field_validator("appearance", mode="before")
    @classmethod
    def appearance_is_an_object(cls, value: Any) -> Any:
        # Leave the field out for the built-in look; an explicit null is a mistake.
        if value is None:
            raise ValueError("appearance must be an object when present")
        return value


_UI_PAYLOADS: dict[str, type[_WireModel]] = {
    **_PAYLOADS,
    "report": ReportPayload,
    "content_size": ContentSizePayload,
    "environment": AegisUiEnvironment,
}


class AegisUiEnvelope(_WireModel):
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
        "report",
        "content_size",
        "environment",
    ]
    payload: Any

    @model_validator(mode="after")
    def check_payload(self) -> AegisUiEnvelope:
        model: Any
        if self.kind == "result":
            if type(self.payload) is not dict or type(self.payload.get("ok")) is not bool:
                raise ValueError("result payload requires a boolean ok")
            model = ResultSuccess if self.payload["ok"] else ResultFailure
        else:
            model = _UI_PAYLOADS[self.kind]
        # An environment without appearance stays without it, rather than gaining a null.
        self.payload = model.model_validate(self.payload).model_dump(
            exclude_none=self.kind == "environment"
        )
        return self

    _integers = field_validator("bridge_version", "execution_epoch", mode="before")(_json_integer)


def parse_aegis_ui_runtime_manifest(value: Any) -> AegisUiRuntimeManifest:
    return _parse(
        value,
        AegisUiRuntimeManifest.model_validate,
        "invalid_runtime_manifest",
        AEGIS_UI_HOST_LIMITS["manifest_bytes"],
    )


def parse_aegis_ui_envelope(value: Any) -> AegisUiEnvelope:
    return _parse(
        value,
        AegisUiEnvelope.model_validate,
        "invalid_envelope",
        AEGIS_UI_HOST_LIMITS["message_bytes"],
    )


def parse_aegis_ui_environment(value: Any) -> AegisUiEnvironment:
    return _parse(
        value,
        AegisUiEnvironment.model_validate,
        "invalid_environment",
        AEGIS_UI_HOST_LIMITS["message_bytes"],
    )


def build_aegis_ui_runtime_schemas() -> dict[str, Any]:
    """Export independent entry schemas from the Python owner models."""
    from pydantic import TypeAdapter

    models: dict[str, Any] = {
        "manifest": AegisUiRuntimeManifest,
        "envelope": AegisUiEnvelope,
        "state": AegisState,
        "action_outcome": TypeAdapter(AegisActionOutcome),
        "environment": AegisUiEnvironment,
    }
    result = {}
    for name, model in models.items():
        schema = (
            model.json_schema(ref_template="#/$defs/{model}")
            if isinstance(model, TypeAdapter)
            else model.model_json_schema(ref_template="#/$defs/{model}")
        )
        if name == "envelope":
            payloads = {}
            for kind, payload_model in _UI_PAYLOADS.items():
                payloads[kind] = payload_model.model_json_schema(ref_template="#/$defs/{model}")
            success_rule = ResultSuccess.model_json_schema()
            failure_rule = ResultFailure.model_json_schema()
            schema.setdefault("$defs", {}).update(failure_rule.pop("$defs", {}))
            payloads["result"] = {"oneOf": [success_rule, failure_rule]}
            for payload in payloads.values():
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
        schema["$id"] = UI_RUNTIME_SCHEMA_ID.replace(".json", f"-{name}.json")
        schema["x-resource-limits"] = AEGIS_UI_HOST_LIMITS.copy()
        if name == "manifest":
            for role, key, media in _ROLES:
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
