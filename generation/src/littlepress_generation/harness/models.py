from collections.abc import Iterable
from typing import Any, Literal

from pydantic import BaseModel, Field

from littlepress_generation.versioning import load_workflow_version


class UsageRecord(BaseModel):
    """What one provider call consumed.

    ``cached_input_tokens`` and ``cache_write_input_tokens`` are disjoint subsets of
    ``input_tokens``: tokens served from a cached prefix, and tokens written into the
    cache. Providers that report no cache detail leave both at 0, which is
    indistinguishable from a genuine miss -- read them as lower bounds.

    ``output_tokens`` is every billed output token, thinking included, and the cost is
    priced from it. ``reasoning_tokens`` is the part of ``output_tokens`` the model spent
    thinking, kept apart so a run shows how much it thought; never add it to
    ``output_tokens`` again. ``None`` means the provider sent no count (DeepSeek with
    thinking turned off sends none); ``0`` means it reported zero.

    ``reported`` says the provider's answer carried every count the price needs (input and
    output). A record built without them stays all zeros, and a metered caller must not
    read those zeros as free: it charges the call at its bound instead. Not serialized.
    """

    provider: str = "stub"
    model: str = "stub"
    input_tokens: int = 0
    cached_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int | None = None
    estimated_cost_usd: float = 0
    reported: bool = Field(default=False, exclude=True, repr=False)


def sum_reasoning_tokens(usages: Iterable[UsageRecord]) -> int | None:
    """Reasoning tokens over several calls; None when no call reported a count."""

    reported = [usage.reasoning_tokens for usage in usages if usage.reasoning_tokens is not None]
    return sum(reported) if reported else None


class GuardrailWarning(BaseModel):
    code: str
    message: str
    severity: Literal["info", "warning", "error"] = "warning"


class RunTrace(BaseModel):
    workflow: str
    workflow_version: str = Field(default_factory=load_workflow_version)
    tool_calls: list[str] = Field(default_factory=list)
    warnings: list[GuardrailWarning] = Field(default_factory=list)
    usage: UsageRecord = Field(default_factory=UsageRecord)
    metadata: dict[str, Any] = Field(default_factory=dict)
