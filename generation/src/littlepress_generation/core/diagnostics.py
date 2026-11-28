"""Private, opt-in checkpoints for the Cloud diagnostics integration."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
import inspect
from typing import Literal, Protocol, TypeAlias


JsonValue: TypeAlias = (
    None | bool | int | float | str | list["JsonValue"] | Mapping[str, "JsonValue"]
)


@dataclass(frozen=True, slots=True)
class DiagnosticCheckpoint:
    """One fact already produced while a generation call is running."""

    stage: str
    attempt: int | None = None
    outcome: Literal["started", "success", "failed", "partial", "cancelled"] = "started"
    elapsed_ms: float | None = None
    raw_text: str | None = None
    lpml: str | None = None
    validation: Mapping[str, JsonValue] | None = None
    qa: Mapping[str, JsonValue] | None = None
    publish_policy: Mapping[str, JsonValue] | None = None
    timings_ms: Mapping[str, float] | None = None
    auxiliary_run_id: str | None = None
    check_error: str | None = None
    error_code: str | None = None


class DiagnosticSink(Protocol):
    """Receives private checkpoints. Implementations must be thread-safe."""

    def record(self, checkpoint: DiagnosticCheckpoint) -> None: ...


def diagnostic_emitter(sink: DiagnosticSink | None) -> Callable[..., None] | None:
    """Adapt a sink to the private workflow callback and contain recorder failures."""

    if sink is None:
        return None

    def emit(**values: object) -> None:
        try:
            sink.record(DiagnosticCheckpoint(**values))  # type: ignore[arg-type]
        except Exception:
            # Diagnostics are best-effort and must not change the generation result.
            return

    return emit


def supports_diagnostic_emit(factory: Callable[..., object]) -> bool:
    """Say whether ``factory`` accepts the private ``diagnostic_emit`` keyword.

    Custom factories predate diagnostics. Introspection failure therefore means
    unsupported: omitting the optional callback preserves their ordinary behavior.
    """

    try:
        parameters = inspect.signature(factory).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(
        parameter.kind is inspect.Parameter.VAR_KEYWORD
        or (
            parameter.name == "diagnostic_emit"
            and parameter.kind
            in {inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY}
        )
        for parameter in parameters
    )


__all__ = ["DiagnosticCheckpoint", "DiagnosticSink", "JsonValue"]
