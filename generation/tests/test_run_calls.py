"""`RunCalls`, the run-level call record: cancel, one retry, and every call kept."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest

from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers import run_calls
from littlepress_generation.providers.errors import (
    ProviderCallFailed,
    ProviderOutputTruncated,
    ProviderRateLimited,
    ProviderUnavailable,
)
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.providers.run_calls import RunCalls


class Signal:
    def __init__(self) -> None:
        self.cancelled = False


def _usage(output: int = 10) -> UsageRecord:
    return UsageRecord(provider="gemini", model="gemini-3.8-flash", input_tokens=100, output_tokens=output)


class Plain:
    """Answers with each scripted item in turn, raising the exceptions."""

    def __init__(self, *script: Any) -> None:
        self.script = list(script)
        self.sent = 0

    def generate_text(self, _developer: str, _user: str) -> ProviderTextResult:
        self.sent += 1
        item = self.script.pop(0)
        if isinstance(item, BaseException):
            raise item
        return ProviderTextResult(text=item, run=ProviderRunResult(usage=_usage()))


def _calls(client: Any, signal: Signal | None = None) -> RunCalls:
    return RunCalls(client, provider="gemini", model="gemini-3.8-flash", cancellation=signal)


def test_one_retry_per_run_waits_what_the_provider_asked(monkeypatch: pytest.MonkeyPatch) -> None:
    waited: list[float] = []
    monkeypatch.setattr(run_calls, "sleep", waited.append)
    client = Plain(ProviderRateLimited("429", retry_after_seconds=2.5), "first", ProviderUnavailable("503"))
    calls = _calls(client, Signal())

    assert calls.generate_text("d", "u").text == "first"
    assert waited == [2.5]
    # The run's one retry is spent: the repair's 503 fails at once.
    with pytest.raises(ProviderUnavailable):
        calls.generate_text("d", "u")
    assert [call.kind for call in calls.calls] == ["first", "first", "repair"]
    assert calls.model_calls == 3

def test_no_retry_when_the_provider_asks_for_a_long_wait_or_the_failure_is_not_passing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(run_calls, "sleep", lambda _seconds: None)
    for error in (
        ProviderRateLimited("429", retry_after_seconds=run_calls.RETRY_WAIT_LIMIT_SECONDS + 1),
        ProviderCallFailed("500"),
    ):
        client = Plain(error, "never")
        with pytest.raises(type(error)):
            _calls(client, Signal()).generate_text("d", "u")
        assert client.sent == 1


class Streaming(Plain):
    def __init__(self, *streams: Any) -> None:
        super().__init__()
        self.streams = list(streams)
        self.closed = 0

    def stream_text(self, _developer: str, _user: str) -> Iterator[str | ProviderRunResult]:
        self.sent += 1
        items = self.streams.pop(0)
        try:
            for item in items:
                if isinstance(item, BaseException):
                    raise item
                yield item
        finally:
            self.closed += 1


def test_a_stream_is_retried_only_before_any_output(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(run_calls, "sleep", lambda _seconds: None)
    before = Streaming([ProviderUnavailable("503")], ["a", "b", ProviderRunResult(usage=_usage())])
    calls = _calls(before, Signal())
    assert [item for item in calls.stream_text("d", "u") if isinstance(item, str)] == ["a", "b"]
    assert before.sent == 2

    after = Streaming(["a", ProviderUnavailable("503")], ["never"])
    calls = _calls(after, Signal())
    with pytest.raises(ProviderUnavailable):
        list(calls.stream_text("d", "u"))
    assert after.sent == 1
    assert calls.calls[0].raw_text == "a"


def test_usage_counts_every_billed_call_including_a_failed_one() -> None:
    truncated = ProviderOutputTruncated("ceiling", usage=_usage(output=4000))
    client = Plain("first", truncated)
    calls = _calls(client)
    calls.generate_text("d", "u")
    with pytest.raises(ProviderOutputTruncated):
        calls.generate_text("d", "u")
    usage = calls.usage()
    assert (usage.input_tokens, usage.output_tokens) == (200, 4010)
    assert calls.last_error is truncated
