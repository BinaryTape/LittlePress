"""The run's call record tells an observer about every attempt, and lets it refuse one.

A caller can use this to hold a spending budget: it must see each attempt before it is
sent (with enough to bound its cost) and after it ends (with what the provider billed, or
"unknown"), retries included, and a refusal must stop the run without sending anything.
"""

from __future__ import annotations


import pytest

from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.errors import ProviderUnavailable
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.providers.run_calls import CallPlan, CallRefused, RunCalls


class Recorder:
    def __init__(self, refuse_at: int | None = None, fail_after: bool = False) -> None:
        self.before: list[CallPlan] = []
        self.after: list[tuple[int, UsageRecord | None, str | None]] = []
        self.refuse_at = refuse_at
        self.fail_after = fail_after

    def before_call(self, plan: CallPlan) -> None:
        self.before.append(plan)
        if self.refuse_at is not None and plan.index == self.refuse_at:
            raise CallRefused("The budget cannot cover this call.")

    def after_call(self, plan: CallPlan, usage: UsageRecord | None, error: BaseException | None) -> None:
        if self.fail_after:
            raise RuntimeError("the observer's database is down")
        self.after.append((plan.index, usage, type(error).__name__ if error else None))


class Client:
    def __init__(self, *outcomes: ProviderTextResult | BaseException) -> None:
        self.outcomes = list(outcomes)
        self.sent = 0

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.sent += 1
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def _ok(output_tokens: int = 10) -> ProviderTextResult:
    usage = UsageRecord(provider="deepseek", model="deepseek-flash", input_tokens=50, output_tokens=output_tokens)
    return ProviderTextResult(text="<ui/>", run=ProviderRunResult(usage=usage))


def test_every_attempt_is_described_before_it_is_sent_and_reported_after() -> None:
    recorder = Recorder()
    client = Client(ProviderUnavailable("busy", retry_after_seconds=0), _ok(), _ok(7))
    calls = RunCalls(client, provider="deepseek", model="deepseek-flash", observer=recorder, max_output_tokens=6000)
    calls.generate_text("développeur", "user")  # retried once
    calls.generate_text("dev", "repair")
    assert [(p.index, p.kind, p.max_output_tokens) for p in recorder.before] == [
        (0, "first", 6000),
        (1, "first", 6000),
        (2, "repair", 6000),
    ]
    # Bytes, not characters: "é" is two bytes, and no tokenizer makes a byte into two tokens.
    assert recorder.before[0].input_utf8_bytes == len("développeur".encode()) + len("user")
    assert [(index, error) for index, _, error in recorder.after] == [
        (0, "ProviderUnavailable"),
        (1, None),
        (2, None),
    ]
    assert recorder.after[2][1] is not None and recorder.after[2][1].output_tokens == 7


def test_a_refused_attempt_is_never_sent() -> None:
    recorder = Recorder(refuse_at=1)
    client = Client(_ok(), _ok())
    calls = RunCalls(client, provider="deepseek", model="deepseek-flash", observer=recorder)
    calls.generate_text("dev", "first")
    with pytest.raises(CallRefused):
        calls.generate_text("dev", "repair")
    assert client.sent == 1 and calls.model_calls == 1
    assert [index for index, _, _ in recorder.after] == [0]


def test_an_observer_that_fails_to_record_does_not_change_the_run() -> None:
    calls = RunCalls(Client(_ok()), provider="deepseek", model="deepseek-flash", observer=Recorder(fail_after=True))
    assert calls.generate_text("dev", "user").text == "<ui/>"


def test_only_refusals_before_inference_are_free() -> None:
    from littlepress_generation.providers.errors import (
        ProviderCallFailed,
        ProviderTimeout,
        ProviderUnavailable,
        http_failure,
        refused_before_inference,
    )

    for status in (400, 401, 403, 404, 413, 429, 402):
        assert refused_before_inference(http_failure("Gemini", status, "no")), status
    for error in (http_failure("Gemini", 500, "boom"), http_failure("Gemini", 503, "busy"),
                  ProviderTimeout("slow"), ProviderCallFailed("cut off"), ProviderUnavailable("busy"), None):
        assert not refused_before_inference(error)
