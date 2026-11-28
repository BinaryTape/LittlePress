"""The run-level call record: every model call of one run goes through it.

generation/README.md. It wraps the provider
client a workflow calls and, around each call:

- sends nothing once the run is cancelled, and stops reading a stream (closing its
  connection) as soon as the run is cancelled;
- retries once per run when the provider turns the call away for a passing reason (a 429
  rate limit, or 502 / 503 / 504) before any output came back, waiting what the provider
  asked for, at most ``RETRY_WAIT_LIMIT_SECONDS``;
- keeps every call it sent, answered or not, with what the provider billed for it.

So a run that fails or is cancelled still reports every call it paid for, and
``model_calls`` counts every call sent, retries and failed calls included.

An optional ``CallObserver`` sees every attempt: ``before_call`` just before it is sent
(and may refuse it with ``CallRefused``, which the run reports as a failure), and
``after_call`` as soon as it ends, with the usage the provider reported or None when that is
unknown, so a caller can account for each call even when the run later fails or is
cancelled.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from time import perf_counter, sleep
from typing import Literal, Protocol

from littlepress_generation.harness.models import UsageRecord, sum_reasoning_tokens
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.errors import (
    ProviderRateLimited,
    ProviderUnavailable,
    billed_usage,
)
from littlepress_generation.providers.model_client import (
    ProviderRunResult,
    ProviderTextResult,
    TextGenerationClient,
)

#: The longest wait for a retry. A provider asking for more fails the run at once, with
#: its wait passed on to the partner as ``retry_after_ms``.
RETRY_WAIT_LIMIT_SECONDS = 10.0
#: The wait when the provider did not say how long.
RETRY_WAIT_DEFAULT_SECONDS = 1.0
#: What a call is for. ``first`` and ``repair`` write the output; ``knowledge`` answers a
#: Report question that came with no material, before the report is written
#: (``report/knowledge.py``).
CallKind = Literal["knowledge", "first", "repair"]


class Cancellation(Protocol):
    """What the record reads from the run's cancellation signal."""

    @property
    def cancelled(self) -> bool: ...


@dataclass(frozen=True)
class CallPlan:
    """One attempt about to be sent: what the observer needs to bound its cost.

    ``input_utf8_bytes`` is the size of the developer and user prompt together. No tokenizer
    turns a byte into more than one token, so it bounds the input tokens. ``max_output_tokens``
    is the ceiling the provider was told; every provider here counts reasoning inside it.
    """

    index: int
    kind: CallKind
    provider: str
    model: str
    input_utf8_bytes: int
    max_output_tokens: int | None


class CallRefused(Exception):
    """The observer will not let the next call go out.

    ``code`` is the partner-facing detail code; ``family`` the error code it belongs to:
    ``quota`` when the allowance cannot cover the call (``budget_exhausted``), ``validation``
    when the call itself is too large for this deployment (``context_limit_exceeded``).
    """

    def __init__(self, message: str, *, code: str = "budget_exhausted", family: str = "quota") -> None:
        super().__init__(message)
        self.code = code
        self.family = family


class CallObserver(Protocol):
    def before_call(self, plan: CallPlan) -> None: ...

    def after_call(
        self, plan: CallPlan, usage: UsageRecord | None, error: BaseException | None
    ) -> None: ...


class RunCancelled(Exception):
    """The run was cancelled: the next call was not sent, or the stream was closed."""

    def __init__(self, message: str, *, raw_text: str | None = None) -> None:
        super().__init__(message)
        self.raw_text = raw_text


@dataclass(frozen=True)
class ModelCall:
    """One call sent to the provider."""

    kind: CallKind
    raw_text: str
    #: What the provider billed for it, when it said; None when the call failed before the
    #: provider reported usage, or its stream was closed first.
    usage: UsageRecord | None
    elapsed_ms: int


class RunCalls:
    """Wraps one run's provider client; see the module docstring.

    ``provider`` and ``model`` name the configured model, for a run whose calls never
    reported usage. It offers ``stream_text`` only when the client has it, so a workflow
    falls back to one plain call otherwise.
    """

    def __init__(
        self,
        client: TextGenerationClient,
        *,
        provider: str,
        model: str,
        cancellation: Cancellation | None = None,
        observer: CallObserver | None = None,
        max_output_tokens: int | None = None,
    ) -> None:
        self._client = client
        self.provider = provider
        self.model = model
        self._cancellation = cancellation
        self._observer = observer
        self._max_output_tokens = max_output_tokens
        self._attempts = 0
        self.calls: list[ModelCall] = []
        #: The exception the last failed call raised, so a caller can tell a provider
        #: failure from one of its own.
        self.last_error: BaseException | None = None
        self._sent = 0
        self._named: CallKind | None = None
        self._retried = False
        if callable(getattr(client, "stream_text", None)):
            self.stream_text = self._stream_text

    @property
    def model_calls(self) -> int:
        return len(self.calls)

    def usage(self) -> UsageRecord:
        """Everything the provider billed across the calls, with the model it named."""
        reported = [call.usage for call in self.calls if call.usage is not None]
        named = next((usage for usage in reported if usage.model not in {"", "stub"}), None)
        model = named.model if named else self.model
        return UsageRecord(
            provider=named.provider if named else self.provider,
            model=model,
            input_tokens=sum(usage.input_tokens for usage in reported),
            cached_input_tokens=sum(usage.cached_input_tokens for usage in reported),
            cache_write_input_tokens=sum(usage.cache_write_input_tokens for usage in reported),
            output_tokens=sum(usage.output_tokens for usage in reported),
            reasoning_tokens=sum_reasoning_tokens(reported),
            estimated_cost_usd=sum(_cost(usage, model) for usage in reported),
        )

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        kind = self._next_kind()
        while True:
            self._before_call()
            plan = self._plan(kind, developer_prompt, user_prompt)
            started = perf_counter()
            try:
                result = self._client.generate_text(developer_prompt, user_prompt)
            except Exception as error:
                usage = billed_usage(error)
                self._keep(kind, "", usage, started, error)
                self._observed(plan, usage, error)
                if not self._retry_after(error):
                    raise
                continue
            self._keep(kind, result.text, result.run.usage, started)
            self._observed(plan, result.run.usage, None)
            return result

    def _stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        kind = self._next_kind()
        while True:
            self._before_call()
            plan = self._plan(kind, developer_prompt, user_prompt)
            started = perf_counter()
            pieces: list[str] = []
            usage: UsageRecord | None = None
            inner = iter(self._client.stream_text(developer_prompt, user_prompt))  # type: ignore[attr-defined]
            try:
                for item in inner:
                    if isinstance(item, ProviderRunResult):
                        usage = item.usage
                    else:
                        pieces.append(item)
                    if self._cancellation is not None and self._cancellation.cancelled:
                        raise RunCancelled(
                            "The run was cancelled while the model was writing.",
                            raw_text="".join(pieces),
                        )
                    yield item
            except (RunCancelled, GeneratorExit) as stop:
                # Stop reading: closing the provider's stream closes its connection. The
                # tokens it wrote are billed but unknown until its last event.
                _close(inner)
                raw_text = "".join(pieces)
                if isinstance(stop, RunCancelled) and stop.raw_text is None:
                    stop.raw_text = raw_text
                self._keep(kind, raw_text, usage, started, stop)
                self._observed(plan, usage, stop)
                raise
            except Exception as error:
                usage = usage or billed_usage(error)
                self._keep(kind, "".join(pieces), usage, started, error)
                self._observed(plan, usage, error)
                if pieces or not self._retry_after(error):
                    raise
                continue
            self._keep(kind, "".join(pieces), usage, started)
            self._observed(plan, usage, None)
            return

    def name_next_call(self, kind: CallKind) -> None:
        """Name the kind of the next call. Unnamed, the first call that writes the output is
        ``first`` and every later one ``repair``; a named ``knowledge`` call counts as neither."""
        self._named = kind

    def _next_kind(self) -> CallKind:
        if self._named is not None:
            kind, self._named = self._named, None
            if kind == "knowledge":
                return kind
        else:
            kind = "first" if self._sent == 0 else "repair"
        self._sent += 1
        return kind

    def _before_call(self) -> None:
        if self._cancellation is not None and self._cancellation.cancelled:
            raise RunCancelled("The run was cancelled before the next model call.")

    def _plan(self, kind: CallKind, developer_prompt: str, user_prompt: str) -> CallPlan:
        """Describe the attempt and let the observer refuse it before anything is sent."""
        plan = CallPlan(
            index=self._attempts,
            kind=kind,
            provider=self.provider,
            model=self.model,
            input_utf8_bytes=len(developer_prompt.encode("utf-8")) + len(user_prompt.encode("utf-8")),
            max_output_tokens=self._max_output_tokens,
        )
        self._attempts += 1
        if self._observer is not None:
            # A refusal propagates and fails the run; nothing was sent, so nothing is kept.
            self._observer.before_call(plan)
        return plan

    def _observed(self, plan: CallPlan, usage: UsageRecord | None, error: BaseException | None) -> None:
        if self._observer is None:
            return
        try:
            self._observer.after_call(plan, usage, error)
        except Exception:  # noqa: BLE001 - recording a call must never change the run's outcome
            # The observer records "about to send" durably before the call, so a lost
            # "after" is settled at its bound later, not lost.
            pass

    def _retry_after(self, error: BaseException) -> bool:
        """Wait and say True when ``error`` earns this run's one retry.

        A cancel during the wait is seen by the check before the retry is sent.
        """
        if self._retried or not isinstance(error, (ProviderRateLimited, ProviderUnavailable)):
            return False
        wait = error.retry_after_seconds
        if wait is None:
            wait = RETRY_WAIT_DEFAULT_SECONDS
        if wait > RETRY_WAIT_LIMIT_SECONDS:
            return False
        self._retried = True
        sleep(wait)
        return True

    def _keep(
        self,
        kind: CallKind,
        raw_text: str,
        usage: UsageRecord | None,
        started: float,
        error: BaseException | None = None,
    ) -> None:
        if error is not None:
            self.last_error = error
        self.calls.append(
            ModelCall(
                kind=kind,
                raw_text=raw_text,
                usage=usage,
                elapsed_ms=max(0, round((perf_counter() - started) * 1_000)),
            )
        )


def _close(iterator: Iterator[object]) -> None:
    close = getattr(iterator, "close", None)
    if callable(close):
        close()


def _cost(usage: UsageRecord, model: str) -> float:
    """The provider's own estimate, or pricing.py's when the provider left it at 0."""
    if usage.estimated_cost_usd:
        return usage.estimated_cost_usd
    return estimate_cost_usd(
        usage.model if usage.model not in {"", "stub"} else model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cached_input_tokens=usage.cached_input_tokens,
        cache_write_input_tokens=usage.cache_write_input_tokens,
    )


__all__ = [
    "RETRY_WAIT_DEFAULT_SECONDS",
    "RETRY_WAIT_LIMIT_SECONDS",
    "CallKind",
    "CallObserver",
    "CallPlan",
    "CallRefused",
    "Cancellation",
    "ModelCall",
    "RunCalls",
    "RunCancelled",
]
