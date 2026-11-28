"""Cache-hit accounting: providers must report the cached prefix and price it."""

from __future__ import annotations

import pytest

from littlepress_generation import pricing
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.pricing import estimate_cost_usd, model_price
from littlepress_generation.providers.chat_completions import ChatCompletionsSurfaceAuthoringClient
from littlepress_generation.providers.parsing import (
    cache_write_tokens_from_details,
    cached_tokens_from_details,
)


def test_cached_tokens_reads_the_details_object() -> None:
    assert cached_tokens_from_details({"cached_tokens": 2304}) == 2304


def test_cached_tokens_treats_anything_unusable_as_a_miss() -> None:
    # A provider that reports nothing must never be mistaken for a cache hit.
    assert cached_tokens_from_details(None) == 0
    assert cached_tokens_from_details({}) == 0
    assert cached_tokens_from_details({"cached_tokens": None}) == 0
    assert cached_tokens_from_details({"cached_tokens": "2304"}) == 0
    assert cached_tokens_from_details({"cached_tokens": True}) == 0
    assert cached_tokens_from_details({"cached_tokens": -5}) == 0


def test_cache_write_tokens_are_read_separately() -> None:
    details = {"cached_tokens": 0, "cache_write_tokens": 3409}
    assert cache_write_tokens_from_details(details) == 3409
    assert cached_tokens_from_details(details) == 0
    assert cache_write_tokens_from_details({"cached_tokens": 2232}) == 0


def test_cache_writes_cost_more_than_plain_input() -> None:
    # gpt-6-luna bills cache writes at 1.25x input ($0.125 vs $0.10 per million).
    written = estimate_cost_usd(
        "gpt-6-luna", input_tokens=3409, output_tokens=681, cache_write_input_tokens=3409
    )
    plain = estimate_cost_usd("gpt-6-luna", input_tokens=3409, output_tokens=681)
    assert written == (3409 * 0.125 + 681 * 0.50) / 1e6
    assert written > plain


def test_cached_and_written_tokens_do_not_double_count() -> None:
    # The two are disjoint subsets of the prompt; the remainder bills as plain input.
    cost = estimate_cost_usd(
        "gpt-6-luna",
        input_tokens=3000,
        output_tokens=0,
        cached_input_tokens=2000,
        cache_write_input_tokens=500,
    )
    assert cost == (2000 * 0.01 + 500 * 0.125 + 500 * 0.10) / 1e6


def test_a_model_without_a_write_rate_bills_writes_as_plain_input() -> None:
    with_writes = estimate_cost_usd(
        "gpt-5-nano", input_tokens=1000, output_tokens=0, cache_write_input_tokens=1000
    )
    assert with_writes == (1000 * 0.05) / 1e6


def test_terra_is_priced_for_report_benchmark_runs() -> None:
    # gpt-5.6-terra: $2.00 in, $0.20 cached, $2.50 cache write, $12.00 out, per million.
    cost = estimate_cost_usd(
        "gpt-5.6-terra",
        input_tokens=10_000,
        output_tokens=1_000,
        cached_input_tokens=4_000,
        cache_write_input_tokens=2_000,
    )
    assert cost == (4_000 * 2.00 + 4_000 * 0.20 + 2_000 * 2.50 + 1_000 * 12.00) / 1e6


def test_unknown_model_costs_nothing_rather_than_guessing() -> None:
    assert model_price("some-model-we-never-priced") is None
    assert estimate_cost_usd(
        "some-model-we-never-priced", input_tokens=4000, output_tokens=780
    ) == 0.0


def test_cost_splits_the_prompt_at_the_cached_prefix() -> None:
    # gpt-6-luna: $0.10 / $0.01 cached in, $0.50 out, per million tokens.
    uncached = estimate_cost_usd("gpt-6-luna", input_tokens=4000, output_tokens=780)
    assert uncached == (4000 * 0.10 + 780 * 0.50) / 1e6

    cached = estimate_cost_usd(
        "gpt-6-luna", input_tokens=4000, output_tokens=780, cached_input_tokens=2400
    )
    assert cached == (1600 * 0.10 + 2400 * 0.01 + 780 * 0.50) / 1e6
    assert cached < uncached


def test_cost_falls_back_to_the_input_rate_when_no_cached_rate_is_published(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A provider can report cache hits for a model whose vendor publishes no cached
    # rate; the hit must bill at the normal input rate, not silently become free.
    monkeypatch.setitem(
        pricing._TABLE,
        "model-without-a-cached-rate",
        pricing.ModelPricing(
            "model-without-a-cached-rate", "test", (), (pricing._row("standard", "2026-01-01", None, "0.75", "3.75"),)
        ),
    )
    with_hit = estimate_cost_usd(
        "model-without-a-cached-rate", input_tokens=4000, output_tokens=780, cached_input_tokens=2400
    )
    without = estimate_cost_usd("model-without-a-cached-rate", input_tokens=4000, output_tokens=780)
    assert with_hit == without


def test_cached_tokens_cannot_exceed_the_prompt() -> None:
    clamped = estimate_cost_usd(
        "gpt-6-luna", input_tokens=100, output_tokens=0, cached_input_tokens=9999
    )
    assert clamped == (100 * 0.01) / 1e6


def test_chat_completions_provider_records_the_cached_prefix() -> None:
    client = ChatCompletionsSurfaceAuthoringClient(
        provider="deepseek",
        model="deepseek-flash",
        api_key="k",
        base_url="https://example.invalid",
        max_output_tokens=1024,
        label="DeepSeek",
        timeout_seconds=30,
    )
    usage = client._usage_from_response(
        {
            "usage": {
                "prompt_tokens": 4000,
                "completion_tokens": 780,
                "prompt_tokens_details": {"cached_tokens": 2304},
            }
        }
    )
    assert usage.cached_input_tokens == 2304
    # Off-peak (see the clock fixture in conftest.py); the peak rate is twice this.
    assert usage.estimated_cost_usd == pytest.approx((2304 * 0.003 + 1696 * 0.15 + 780 * 0.60) / 1e6)


def test_widget_workflow_sums_cached_tokens_across_runs() -> None:
    # A generation plus a repair are two provider calls; the trace must not lose the
    # cache detail when they are merged.
    from littlepress_generation.providers.model_client import ProviderRunResult
    from littlepress_generation.widget.workflow import _combine_usage

    runs = [
        ProviderRunResult(
            usage=UsageRecord(
                provider="openai",
                model="gpt-6-luna",
                input_tokens=4000,
                cached_input_tokens=2400,
                cache_write_input_tokens=100,
                output_tokens=780,
                estimated_cost_usd=0.0013,
            )
        ),
        ProviderRunResult(
            usage=UsageRecord(
                provider="openai",
                model="gpt-6-luna",
                input_tokens=4200,
                cached_input_tokens=4000,
                cache_write_input_tokens=50,
                output_tokens=120,
                estimated_cost_usd=0.0002,
            )
        ),
    ]
    combined = _combine_usage(*runs)
    assert combined.input_tokens == 8200
    assert combined.cached_input_tokens == 6400
    assert combined.cache_write_input_tokens == 150
    assert combined.output_tokens == 900


# --- whether a call's usage is complete enough to price (metered trial) --------------------------


@pytest.mark.parametrize(
    ("usage", "reported"),
    [
        ({}, False),
        ({"prompt_tokens": 10}, False),
        ({"completion_tokens": 3}, False),
        ({"prompt_tokens": 10, "completion_tokens": 0}, True),
    ],
)
def test_chat_usage_requires_both_counts(usage: dict[str, int], reported: bool) -> None:
    client = ChatCompletionsSurfaceAuthoringClient(
        provider="chat_completions", model="fixture", base_url="https://example.invalid",
        max_output_tokens=1024, label="Test endpoint", timeout_seconds=30,
    )
    assert client._usage_from_response({"usage": usage}).reported is reported


def test_the_reported_flag_is_not_serialized() -> None:
    usage = UsageRecord(reported=True, input_tokens=1)
    assert "reported" not in usage.model_dump()
