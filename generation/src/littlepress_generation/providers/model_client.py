from __future__ import annotations

from collections.abc import Iterator
from typing import Protocol

from littlepress_generation.harness.models import GuardrailWarning, UsageRecord
from littlepress_generation.providers.errors import TRUNCATION_REMEDIATION, ProviderOutputTruncated
from pydantic import BaseModel, Field


class ProviderRunResult(BaseModel):
    usage: UsageRecord = Field(default_factory=UsageRecord)
    warnings: list[GuardrailWarning] = Field(default_factory=list)
    raw_text: str | None = None
    #: The provider stopped because it reached the output token ceiling (chat completions
    #: ``finish_reason: length``, Gemini ``MAX_TOKENS``, OpenAI ``incomplete`` with reason
    #: ``max_output_tokens``). Text may still be usable; see ``truncated_before_any_text``.
    output_truncated: bool = False


class ProviderTextResult(BaseModel):
    """One provider text response for a governed workflow."""

    text: str
    run: ProviderRunResult = Field(default_factory=ProviderRunResult)


def truncated_before_any_text(result: ProviderTextResult) -> ProviderOutputTruncated | None:
    """The error for an answer that hit the output ceiling before any text, else None.

    A plain call raises this inside the provider. A streamed call cannot: its usage
    arrives with the last event, and raising there would lose a call that was billed. The
    workflow checks the finished stream with this instead, so the run fails as truncated
    with the setting to raise, rather than sending an empty answer to a repair that would
    hit the same ceiling and bill a second call.
    """

    if result.text.strip() or not result.run.output_truncated:
        return None
    usage = result.run.usage
    if usage.reasoning_tokens is not None:
        split = f"{usage.reasoning_tokens} of {usage.output_tokens} output tokens went to reasoning"
    else:
        split = f"{usage.output_tokens} output tokens used"
    return ProviderOutputTruncated(
        f"The model hit its output token ceiling before producing any text ({split}). "
        f"{TRUNCATION_REMEDIATION}",
        usage=usage,
    )


class TextGenerationClient(Protocol):
    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult: ...


class SurfaceAuthoringClient(TextGenerationClient, Protocol):
    """A provider that can author a surface.

    The editorial methods this protocol used to declare -- ``build_editorial_plan``,
    ``generate_lpml`` and ``repair_lpml`` -- went with the Fixed line on 2026-09-18.
    Every surviving workflow authors through ``generate_text`` and parses the result
    itself, so the protocol is currently just the text client under a name that says
    what it is used for.
    """


class StreamingTextClient(Protocol):
    """Optional provider capability: text deltas as they arrive, then one ProviderRunResult."""

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]: ...
