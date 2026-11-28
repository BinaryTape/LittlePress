"""The versioned price table: time bands, dated rows, long context, bounds and the export."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from littlepress_generation import pricing

MONDAY_PEAK = datetime(2026, 10, 19, 2, 30, tzinfo=UTC)
MONDAY_OFF_PEAK = datetime(2026, 10, 19, 12, 0, tzinfo=UTC)
SATURDAY_PEAK_HOUR = datetime(2026, 10, 17, 2, 30, tzinfo=UTC)


def test_deepseek_is_priced_by_the_moment_the_call_was_sent() -> None:
    peak = pricing.call_cost("deepseek-flash", input_tokens=1_000_000, output_tokens=1_000_000, at=MONDAY_PEAK)
    off = pricing.call_cost("deepseek-flash", input_tokens=1_000_000, output_tokens=1_000_000, at=MONDAY_OFF_PEAK)
    weekend = pricing.call_cost("deepseek-flash", input_tokens=1_000_000, output_tokens=1_000_000, at=SATURDAY_PEAK_HOUR)
    assert peak is not None and off is not None and weekend is not None
    assert (peak.band, peak.usd) == ("peak", Decimal("1.50"))
    assert (off.band, off.usd) == ("off_peak", Decimal("0.75"))
    assert weekend.band == "off_peak"
    assert peak.price_version == pricing.PRICE_TABLE_VERSION


def test_a_promotion_ends_on_its_date() -> None:
    before = pricing.call_cost("gemini-3.8-flash", input_tokens=1_000_000, output_tokens=0, at=datetime(2026, 12, 31, 23, tzinfo=UTC))
    after = pricing.call_cost("gemini-3.8-flash", input_tokens=1_000_000, output_tokens=0, at=datetime(2027, 1, 1, 1, tzinfo=UTC))
    assert before is not None and after is not None
    assert (before.usd, after.usd) == (Decimal("0.75"), Decimal("1.50"))


def test_argon_doubles_after_its_introductory_price() -> None:
    def cost(at: datetime) -> Decimal:
        call = pricing.call_cost("gemini-4-argon", input_tokens=1_000_000, output_tokens=1_000_000, at=at)
        assert call is not None
        return call.usd

    assert cost(datetime(2026, 11, 30, 23, tzinfo=UTC)) == Decimal("12.00")
    assert cost(datetime(2026, 12, 1, 0, tzinfo=UTC)) == Decimal("24.00")
    # A long prompt costs the same rate: the model has no long-context tier.
    long = pricing.call_cost("gemini-4-argon", input_tokens=900_000, output_tokens=0, at=datetime(2026, 11, 1, tzinfo=UTC))
    assert long is not None and long.usd == Decimal("1.80")


def test_long_context_raises_the_whole_call() -> None:
    short = pricing.call_cost("gpt-6-luna", input_tokens=272_000, output_tokens=1_000)
    long = pricing.call_cost("gpt-6-luna", input_tokens=272_001, output_tokens=1_000)
    assert short is not None and long is not None
    assert short.usd == (272_000 * Decimal("0.10") + 1_000 * Decimal("0.50")) / 1_000_000
    assert long.usd == (272_001 * Decimal("0.10") * 2 + 1_000 * Decimal("0.50") * Decimal("1.5")) / 1_000_000


def test_the_bound_takes_the_dearest_row_and_input_rate_that_could_apply() -> None:
    bound = pricing.call_cost_bound(
        "gpt-6-luna", input_tokens=1_000, max_output_tokens=4_000, start=MONDAY_OFF_PEAK, end=MONDAY_OFF_PEAK
    )
    # The cache-write rate (0.125) is the highest input-side rate.
    assert bound == (1_000 * Decimal("0.125") + 4_000 * Decimal("0.50")) / 1_000_000
    across_promo_end = pricing.call_cost_bound(
        "gemini-3.8-flash", input_tokens=0, max_output_tokens=1_000_000,
        start=datetime(2026, 12, 31, 23, tzinfo=UTC), end=datetime(2027, 1, 1, 1, tzinfo=UTC),
    )
    assert across_promo_end == Decimal("7.50")
    peak_window = pricing.call_cost_bound(
        "deepseek-flash", input_tokens=0, max_output_tokens=1_000_000, start=MONDAY_OFF_PEAK, end=MONDAY_OFF_PEAK + timedelta(minutes=1)
    )
    assert peak_window == Decimal("1.20")


def test_an_unknown_model_has_no_price_and_no_bound() -> None:
    assert not pricing.is_priced("some-local-model")
    assert pricing.call_cost("some-local-model", input_tokens=1, output_tokens=1) is None
    assert pricing.call_cost_bound("some-local-model", input_tokens=1, max_output_tokens=1, start=MONDAY_PEAK, end=MONDAY_PEAK) is None


def test_rounding_goes_up_to_a_millionth_of_a_dollar() -> None:
    assert pricing.to_micros_ceiling(Decimal("0.0000001")) == 1
    assert pricing.to_micros_ceiling(Decimal("0.000002")) == 2
    assert pricing.to_micros_ceiling(Decimal(0)) == 0


def test_the_export_is_plain_json_and_covers_every_model() -> None:
    table = pricing.price_table()
    text = json.dumps(table)
    assert table["version"] == pricing.PRICE_TABLE_VERSION
    deepseek = next(item for item in table["models"] if item["model"] == "deepseek-flash")
    peak = next(row for row in deepseek["prices"] if row["band"] == "peak")
    assert peak["band_hours_utc"] == [["01:00", "04:00"], ["06:00", "10:00"]] and peak["band_weekdays_only"] is True
    assert {item["model"] for item in table["models"]} == {m for m in pricing._TABLE}
    assert "Decimal" not in text
