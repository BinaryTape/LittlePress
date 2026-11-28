"""AegisArtifact v1: bounded data only, with no program execution or transport."""

from __future__ import annotations

import json
import math
import re
from typing import Annotated, Any, Literal

from pydantic import ConfigDict, Field, ValidationError, field_validator, model_validator

from .generation import ContractModel

PROGRAM_SCHEMA_ID = "https://littlepress.ai/schemas/aegis-contracts-v1.json"
PROGRAM_LIMITS = {
    "json_bytes": 64 * 1024,
    "container_depth": 32,
    "source_bytes": 1024 * 1024,
    "source_timeout_ms": 10_000,
}
# The final assertion rejects a trailing newline in both Python and JavaScript regex engines.
IDENTIFIER_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])"
PORT_PATTERN = r"^[A-Za-z][A-Za-z0-9_]{0,63}(?![\s\S])"
Identifier = Annotated[str, Field(pattern=IDENTIFIER_PATTERN, min_length=1, max_length=160)]
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$", min_length=64, max_length=64)]
# The pattern already enforces 1..64 characters. Repeating length constraints on
# mapping keys makes newer Pydantic versions emit a redundant propertyNames rule.
PortName = Annotated[str, Field(pattern=PORT_PATTERN)]


def _check_json(value: Any) -> None:
    """Bound traversal before serializing, and reject non-JSON/cyclic input."""
    stack: list[tuple[Any, int, frozenset[int]]] = [(value, 0, frozenset())]
    budget = PROGRAM_LIMITS["json_bytes"]
    while stack:
        item, depth, ancestors = stack.pop()
        budget -= 1
        if type(item) in (dict, list):
            if depth >= PROGRAM_LIMITS["container_depth"] or id(item) in ancestors:
                raise ValueError("program JSON exceeds the depth limit or contains a cycle")
            if len(item) > budget:
                raise ValueError("program JSON exceeds 64 KiB")
            branch = ancestors | {id(item)}
            if type(item) is dict:
                for key, child in item.items():
                    if type(key) is not str:
                        raise ValueError("program JSON keys must be strings")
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
            raise ValueError("program data must contain finite JSON values")
        if budget < 0:
            raise ValueError("program JSON exceeds 64 KiB")
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    if len(encoded.encode("utf-8")) > PROGRAM_LIMITS["json_bytes"]:
        raise ValueError("program JSON exceeds 64 KiB")


def _json_integer(value: Any) -> Any:
    """JSON Schema considers 1 and 1.0 the same integer; booleans remain distinct."""
    if type(value) is float and math.isfinite(value) and value.is_integer():
        return int(value)
    if type(value) is bool:
        raise ValueError("must be a JSON integer")
    return value


class _AegisModel(ContractModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, hide_input_in_errors=True, regex_engine="python-re"
    )

    @model_validator(mode="before")
    @classmethod
    def reject_unknown_fields(cls, value: Any) -> Any:
        if type(value) is dict and any(key not in cls.model_fields for key in value):
            # Unknown keys are unvalidated input, so they must not become error locations.
            raise ValueError("unknown fields are not allowed")
        return value


class AegisRuntimeReference(_AegisModel):
    id: Identifier
    version: Identifier
    manifest_sha256: Sha256


class AegisSourceReference(_AegisModel):
    asset_key: Identifier
    media_type: Literal["text/javascript"]
    size_bytes: int = Field(ge=1, le=PROGRAM_LIMITS["source_bytes"])
    sha256: Sha256

    _size_is_json_integer = field_validator("size_bytes", mode="before")(_json_integer)


class AegisPort(_AegisModel):
    type: Literal["string", "number", "boolean", "json"]
    nullable: bool


class AegisFallback(_AegisModel):
    text: str = Field(
        min_length=1,
        max_length=4096,
        pattern=r"[^\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]",
    )


class AegisArtifact(_AegisModel):
    schema_version: Literal["1.0"]
    artifact_id: Identifier
    artifact_revision: int = Field(ge=0, le=9_007_199_254_740_991)
    runtime: AegisRuntimeReference
    bridge_version: Literal[1]
    source: AegisSourceReference
    dependencies: list[str] = Field(max_length=0)
    inputs: dict[PortName, AegisPort] = Field(
        max_length=64, json_schema_extra={"additionalProperties": False}
    )
    outputs: dict[PortName, AegisPort] = Field(
        max_length=64, json_schema_extra={"additionalProperties": False}
    )
    required_actions: list[Identifier] = Field(
        max_length=64, json_schema_extra={"uniqueItems": True}
    )
    client_effects: list[Identifier] = Field(
        max_length=64, json_schema_extra={"uniqueItems": True}
    )
    fallback: AegisFallback

    @model_validator(mode="before")
    @classmethod
    def bounded_json(cls, value: Any) -> Any:
        try:
            _check_json(value)
        except UnicodeError as exc:
            raise ValueError("program JSON must contain valid Unicode text") from exc
        return value

    _versions_are_json_integers = field_validator(
        "artifact_revision", "bridge_version", mode="before"
    )(_json_integer)

    @field_validator("inputs", "outputs", mode="before")
    @classmethod
    def validate_port_names(cls, value: Any) -> Any:
        if type(value) is dict and any(re.fullmatch(PORT_PATTERN, key) is None for key in value):
            raise ValueError(
                "port names must start with an ASCII letter, contain only ASCII letters, "
                "digits or underscore, and have at most 64 characters"
            )
        return value

    @field_validator("required_actions", "client_effects")
    @classmethod
    def unique_names(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("capability names must be unique")
        return value


class AegisArtifactError(ValueError):
    """Public description error containing only field paths and owner rules."""

    code = "invalid_artifact"

    def __init__(self, issues: list[dict[str, str]]) -> None:
        self.issues = [issue.copy() for issue in issues]
        super().__init__("; ".join(
            f"{issue['path'] or '<root>'}: {issue['message']}" for issue in self.issues
        ))

    def errors(self) -> list[dict[str, str]]:
        return [issue.copy() for issue in self.issues]


def parse_aegis_artifact(payload: Any) -> AegisArtifact:
    """Validate parsed JSON without returning Pydantic diagnostic input values."""
    if type(payload) is not dict:
        raise AegisArtifactError([{"path": "", "message": "Expected a parsed JSON object"}])
    try:
        return AegisArtifact.model_validate(payload)
    except ValidationError as exc:
        issues = [
            {
                "path": "".join(
                    "/" + str(part).replace("~", "~0").replace("/", "~1")
                    for part in error["loc"]
                ),
                "message": error["msg"],
            }
            for error in exc.errors(include_input=False, include_context=False, include_url=False)
        ]
    # Raise outside the handler so the public error has no raw diagnostic context.
    raise AegisArtifactError(issues)


def build_aegis_schema() -> dict[str, Any]:
    schema = AegisArtifact.model_json_schema(ref_template="#/$defs/{model}")
    # Pydantic 2.9 emitted enum alongside a singleton const; later supported
    # versions omit it. Keep the published canonical shape stable in either case.
    pending: list[Any] = [schema]
    while pending:
        item = pending.pop()
        if isinstance(item, dict):
            if "const" in item:
                item.setdefault("enum", [item["const"]])
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": PROGRAM_SCHEMA_ID,
        "x-resource-limits": PROGRAM_LIMITS.copy(),
        **schema,
    }


__all__ = ["AegisArtifact", "AegisArtifactError", "parse_aegis_artifact"]
