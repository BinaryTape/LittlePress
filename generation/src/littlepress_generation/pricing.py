"""Published per-token prices for the models this repo can call, by version and time band.

This table is a snapshot, not a contract. Vendors change prices, and a stale row would
silently produce a wrong number, so a model that is not here has no price (``0.0`` from
``estimate_cost_usd``, ``None`` from ``call_cost``), so a run on it reports an estimated
cost of zero. Add or change a row only after reading the vendor's own page, bump
``PRICE_TABLE_VERSION`` and ``PRICES_CHECKED_ON``, and keep the source link.

Three things this table models because they change the bill:

- **Time bands.** DeepSeek charges a peak rate on weekdays 01:00–04:00 and 06:00–10:00 UTC
  and half of it otherwise. A call is priced by the moment it was sent. Chinese public
  holidays are off-peak at DeepSeek; the table does not know the holiday calendar and prices
  them at the peak rate, which can only over-estimate.
- **Effective dates.** A promotional price ends on its ``effective_until`` date and the row
  after it takes over.
- **Long context.** Some models bill a whole call at a higher rate once its input passes a
  threshold (gpt-6-luna: over 272K input tokens, 2x input and cache rates, 1.5x output).

Costs are computed in ``Decimal`` from the per-million rates. The Cloud adds a run's calls up
first and rounds the sum *up* to a millionth of a dollar, so a run of tiny calls is never
rounded down to free.

The structure is exported read-only by ``price_table()``, which the public docs page renders.

Prices read from these vendor pages (checked on ``PRICES_CHECKED_ON``):

* https://developers.openai.com/api/docs/pricing and
  https://developers.openai.com/api/docs/models/gpt-6-luna
* https://ai.google.dev/gemini-api/docs/pricing
* https://api-docs.deepseek.com/quick_start/pricing
* https://platform.kimi.ai/docs/pricing/chat
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import ROUND_CEILING, Decimal
from typing import Any, Literal

#: Bump on every change to a rate, a band or a date. A run fixes the version it started with.
PRICE_TABLE_VERSION = "2026-10-27.1"
PRICES_CHECKED_ON = "2026-10-27"

Band = Literal["standard", "peak", "off_peak"]
_MILLION = Decimal(1_000_000)
_MICRO = Decimal("0.000001")

_OPENAI = (
    "https://developers.openai.com/api/docs/pricing",
    "https://developers.openai.com/api/docs/guides/prompt-caching",
)
_GEMINI = ("https://ai.google.dev/gemini-api/docs/pricing",)
_DEEPSEEK = ("https://api-docs.deepseek.com/quick_start/pricing",)
_KIMI = ("https://platform.kimi.ai/docs/pricing/chat",)


@dataclass(frozen=True)
class ModelPrice:
    """A vendor list price in USD per million tokens (float view, for estimates and scripts).

    ``usd_per_m_cached_input`` is the discounted rate for a prompt prefix the provider
    served from its cache. ``usd_per_m_cache_write`` is the surcharged rate for tokens
    written into the cache -- OpenAI bills these at 1.25x the uncached input rate on
    GPT-5.6 and later, and Kimi K3 lists a separate write rate too. ``None`` on either
    means the vendor publishes no separate rate, in which case those tokens are billed at
    the normal input rate.
    """

    usd_per_m_input: float
    usd_per_m_output: float
    usd_per_m_cached_input: float | None = None
    usd_per_m_cache_write: float | None = None


@dataclass(frozen=True)
class PriceRow:
    """One row: a band's rates (USD per million tokens) over a date range.

    ``effective_until`` is exclusive: the first day the row no longer applies.
    """

    band: Band
    effective_from: date
    effective_until: date | None
    input: Decimal
    output: Decimal
    cached_input: Decimal | None = None
    cache_write: Decimal | None = None

    def applies_on(self, day: date) -> bool:
        return self.effective_from <= day and (self.effective_until is None or day < self.effective_until)

    def max_input_rate(self) -> Decimal:
        rates = [self.input]
        rates += [rate for rate in (self.cached_input, self.cache_write) if rate is not None]
        return max(rates)


@dataclass(frozen=True)
class PeakWindow:
    """When the ``peak`` rows apply. Days are ``datetime.weekday()`` numbers (Monday is 0)."""

    weekdays: frozenset[int]
    hours_utc: tuple[tuple[time, time], ...]
    note: str = ""

    def contains(self, moment: datetime) -> bool:
        moment = moment.astimezone(UTC)
        if moment.weekday() not in self.weekdays:
            return False
        now = moment.time()
        return any(start <= now < end for start, end in self.hours_utc)


@dataclass(frozen=True)
class LongContext:
    """A whole call is billed at multiplied rates once its input exceeds ``over_input_tokens``."""

    over_input_tokens: int
    input_multiplier: Decimal
    output_multiplier: Decimal


@dataclass(frozen=True)
class ModelPricing:
    model: str
    provider: str
    sources: tuple[str, ...]
    rows: tuple[PriceRow, ...]
    peak: PeakWindow | None = None
    long_context: LongContext | None = None

    def row_at(self, moment: datetime) -> PriceRow | None:
        day = moment.astimezone(UTC).date()
        band: Band
        if self.peak is None:
            band = "standard"
        else:
            band = "peak" if self.peak.contains(moment) else "off_peak"
        for row in self.rows:
            if row.band == band and row.applies_on(day):
                return row
        return None

    def rows_between(self, start: datetime, end: datetime) -> list[PriceRow]:
        """Every row that could apply to a call sent at any moment in ``[start, end]``."""
        first, last = start.astimezone(UTC).date(), end.astimezone(UTC).date()
        return [
            row
            for row in self.rows
            if row.effective_from <= last and (row.effective_until is None or first < row.effective_until)
        ]


def _row(band: Band, start: str, until: str | None, input_: str, output: str, cached: str | None = None,
         write: str | None = None) -> PriceRow:
    return PriceRow(
        band=band,
        effective_from=date.fromisoformat(start),
        effective_until=date.fromisoformat(until) if until else None,
        input=Decimal(input_),
        output=Decimal(output),
        cached_input=Decimal(cached) if cached is not None else None,
        cache_write=Decimal(write) if write is not None else None,
    )


_SINCE = "2026-01-01"

_TABLE: dict[str, ModelPricing] = {
    # Cache writes bill at 1.25x input on GPT-5.6 and later; earlier models have no
    # separate write charge. Prompts over 272K input tokens bill at 2x input and cache rates
    # and 1.5x output.
    "gpt-6-luna": ModelPricing(
        "gpt-6-luna", "openai", _OPENAI + ("https://developers.openai.com/api/docs/models/gpt-6-luna",),
        (_row("standard", _SINCE, None, "0.10", "0.50", "0.01", "0.125"),),
        long_context=LongContext(272_000, Decimal(2), Decimal("1.5")),
    ),
    # Used for Flow Report benchmark runs; OpenAI's own pricing page showed these on
    # 2026-10-01. Same long-context rule as Luna: over 272K input tokens, 2x input and cache
    # rates and 1.5x output for the whole call.
    "gpt-5.6-terra": ModelPricing(
        "gpt-5.6-terra", "openai", _OPENAI + ("https://developers.openai.com/api/docs/models/gpt-5.6-terra",),
        (_row("standard", _SINCE, None, "2.00", "12.00", "0.20", "2.50"),),
        long_context=LongContext(272_000, Decimal(2), Decimal("1.5")),
    ),
    "gpt-5.4-nano": ModelPricing(
        "gpt-5.4-nano", "openai", _OPENAI, (_row("standard", _SINCE, None, "0.20", "1.25", "0.02"),)
    ),
    "gpt-5-nano": ModelPricing(
        "gpt-5-nano", "openai", _OPENAI, (_row("standard", _SINCE, None, "0.05", "0.40", "0.005"),)
    ),
    # Gemini 3.6 / 3.8 Flash: promotional rate through 2026-12-31; list price from
    # 2027-01-01. The cached rate is the published "context caching" price; implicit cache
    # hits get the saving automatically. The hourly cache storage charge is not modelled,
    # because this repo creates no explicit cache.
    "gemini-3.6-flash": ModelPricing(
        "gemini-3.6-flash", "gemini", _GEMINI,
        (
            _row("standard", _SINCE, "2027-01-01", "0.75", "3.75", "0.075"),
            _row("standard", "2027-01-01", None, "1.50", "7.50", "0.15"),
        ),
    ),
    "gemini-3.8-flash": ModelPricing(
        "gemini-3.8-flash", "gemini", _GEMINI,
        (
            _row("standard", _SINCE, "2027-01-01", "0.75", "3.75", "0.075"),
            _row("standard", "2027-01-01", None, "1.50", "7.50", "0.15"),
        ),
    ),
    # Introductory price until 2026-11-30, standard from 2026-12-01; thinking tokens bill as
    # output, and only implicit caching exists (read 2026-10-27). One rate at every prompt
    # length: the page lists no long-context tier for this model.
    "gemini-4-argon": ModelPricing(
        "gemini-4-argon", "gemini", _GEMINI + ("https://ai.google.dev/gemini-api/docs/models/gemini-4-argon",),
        (
            _row("standard", _SINCE, "2026-12-01", "2.00", "10.00", "0.10"),
            _row("standard", "2026-12-01", None, "4.00", "20.00", "0.20"),
        ),
    ),
    # Text, image and video input; audio input costs more and is not priced here.
    "gemini-3.5-flash-lite": ModelPricing(
        "gemini-3.5-flash-lite", "gemini", _GEMINI, (_row("standard", _SINCE, None, "0.30", "2.50", "0.03"),)
    ),
    "gemini-3.1-flash-lite": ModelPricing(
        "gemini-3.1-flash-lite", "gemini", _GEMINI, (_row("standard", _SINCE, None, "0.25", "1.50", "0.025"),)
    ),
    # Peak 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday; off-peak is half (read
    # 2026-10-19). Chinese public holidays are off-peak at DeepSeek but priced as peak here.
    "deepseek-flash": ModelPricing(
        "deepseek-flash", "deepseek", _DEEPSEEK,
        (
            _row("off_peak", _SINCE, None, "0.15", "0.60", "0.003"),
            _row("peak", _SINCE, None, "0.30", "1.20", "0.006"),
        ),
        peak=PeakWindow(
            weekdays=frozenset({0, 1, 2, 3, 4}),
            hours_utc=((time(1), time(4)), (time(6), time(10))),
            note="Weekdays; Chinese public holidays are priced as peak here (DeepSeek bills them off-peak).",
        ),
    ),
    # Kimi lists a cache-hit and a cache-miss input rate; k2.6 lists no cache write rate.
    "kimi-k2.6": ModelPricing(
        "kimi-k2.6", "kimi", _KIMI, (_row("standard", _SINCE, None, "0.95", "4.00", "0.16"),)
    ),
    # The cache write rate is the 5-minute one; a 1-hour cache write costs 6.00.
    "kimi-k3": ModelPricing(
        "kimi-k3", "kimi", _KIMI, (_row("standard", _SINCE, None, "3.00", "15.00", "0.30", "3.00"),)
    ),
}


@dataclass(frozen=True)
class CallCost:
    """What one call cost, unrounded, and which price it used."""

    usd: Decimal
    price_version: str
    band: Band


def pricing_for(model: str) -> ModelPricing | None:
    return _TABLE.get(model)


def is_priced(model: str) -> bool:
    return model in _TABLE


def _now() -> datetime:
    return datetime.now(UTC)


def call_cost(
    model: str,
    *,
    input_tokens: int,
    output_tokens: int,
    cached_input_tokens: int = 0,
    cache_write_input_tokens: int = 0,
    at: datetime | None = None,
) -> CallCost | None:
    """The cost of one call sent at ``at`` (now by default), or None when there is no price.

    ``cached_input_tokens`` and ``cache_write_input_tokens`` are disjoint parts of
    ``input_tokens``; the rest is billed at the plain input rate. Reasoning is already part
    of ``output_tokens`` and is not added again.
    """
    pricing = _TABLE.get(model)
    moment = at or _now()
    row = pricing.row_at(moment) if pricing else None
    if pricing is None or row is None:
        return None
    cached = max(0, min(cached_input_tokens, input_tokens))
    written = max(0, min(cache_write_input_tokens, input_tokens - cached))
    plain = max(0, input_tokens - cached - written)
    input_mult = output_mult = Decimal(1)
    if pricing.long_context is not None and input_tokens > pricing.long_context.over_input_tokens:
        input_mult = pricing.long_context.input_multiplier
        output_mult = pricing.long_context.output_multiplier
    cached_rate = row.cached_input if row.cached_input is not None else row.input
    write_rate = row.cache_write if row.cache_write is not None else row.input
    usd = (
        (plain * row.input + cached * cached_rate + written * write_rate) * input_mult
        + max(0, output_tokens) * row.output * output_mult
    ) / _MILLION
    return CallCost(usd=usd, price_version=PRICE_TABLE_VERSION, band=row.band)


def call_cost_bound(
    model: str,
    *,
    input_tokens: int,
    max_output_tokens: int,
    start: datetime,
    end: datetime,
) -> Decimal | None:
    """The most one call could cost if sent at any moment in ``[start, end]``.

    Every input token at the highest input-side rate (plain, cache read or cache write), the
    full output ceiling at the output rate, the long-context multipliers when the input bound
    passes the threshold, and the dearest row (band and date) that could apply. None when the
    model has no price.
    """
    pricing = _TABLE.get(model)
    if pricing is None:
        return None
    rows = pricing.rows_between(start, end)
    if not rows:
        return None
    input_mult = output_mult = Decimal(1)
    if pricing.long_context is not None and input_tokens > pricing.long_context.over_input_tokens:
        input_mult = pricing.long_context.input_multiplier
        output_mult = pricing.long_context.output_multiplier
    return max(
        (max(0, input_tokens) * row.max_input_rate() * input_mult + max(0, max_output_tokens) * row.output * output_mult)
        / _MILLION
        for row in rows
    )


def to_micros_ceiling(usd: Decimal) -> int:
    """Round up to a whole millionth of a dollar."""
    return int((usd / _MICRO).to_integral_value(rounding=ROUND_CEILING))


def model_price(model: str) -> ModelPrice | None:
    """The price that applies now, as floats, or None when the model is not in the table.

    For a time-banded model this is the band in force at this moment.
    """
    pricing = _TABLE.get(model)
    row = pricing.row_at(_now()) if pricing else None
    if row is None:
        return None
    return ModelPrice(
        usd_per_m_input=float(row.input),
        usd_per_m_output=float(row.output),
        usd_per_m_cached_input=float(row.cached_input) if row.cached_input is not None else None,
        usd_per_m_cache_write=float(row.cache_write) if row.cache_write is not None else None,
    )


def estimate_cost_usd(
    model: str,
    *,
    input_tokens: int,
    output_tokens: int,
    cached_input_tokens: int = 0,
    cache_write_input_tokens: int = 0,
    at: datetime | None = None,
) -> float:
    """Estimate one call's cost in USD as a float, or 0.0 when the model has no price.

    The float is for display and partner-facing estimates; money is computed with
    ``call_cost`` and rounded by the caller.
    """
    cost = call_cost(
        model,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cached_input_tokens=cached_input_tokens,
        cache_write_input_tokens=cache_write_input_tokens,
        at=at,
    )
    return float(cost.usd) if cost is not None else 0.0


def _rate(value: Decimal | None) -> float | None:
    return float(value) if value is not None else None


def price_table() -> dict[str, Any]:
    """The whole table as plain JSON-ready data, for the public docs page. Read-only."""
    models = []
    for pricing in _TABLE.values():
        prices = []
        for row in pricing.rows:
            prices.append(
                {
                    "band": row.band,
                    "band_hours_utc": (
                        [[start.strftime("%H:%M"), end.strftime("%H:%M")] for start, end in pricing.peak.hours_utc]
                        if row.band == "peak" and pricing.peak is not None
                        else None
                    ),
                    "band_weekdays_only": (
                        pricing.peak.weekdays == frozenset({0, 1, 2, 3, 4})
                        if row.band == "peak" and pricing.peak is not None
                        else None
                    ),
                    "effective_from": row.effective_from.isoformat(),
                    "effective_until": row.effective_until.isoformat() if row.effective_until else None,
                    "usd_per_m_input": float(row.input),
                    "usd_per_m_cached_input": _rate(row.cached_input),
                    "usd_per_m_cache_write": _rate(row.cache_write),
                    "usd_per_m_output": float(row.output),
                }
            )
        models.append(
            {
                "model": pricing.model,
                "provider": pricing.provider,
                "sources": list(pricing.sources),
                "note": pricing.peak.note if pricing.peak is not None and pricing.peak.note else None,
                "long_context": (
                    {
                        "over_input_tokens": pricing.long_context.over_input_tokens,
                        "input_multiplier": float(pricing.long_context.input_multiplier),
                        "output_multiplier": float(pricing.long_context.output_multiplier),
                    }
                    if pricing.long_context is not None
                    else None
                ),
                "prices": prices,
            }
        )
    return {"version": PRICE_TABLE_VERSION, "checked_on": PRICES_CHECKED_ON, "models": models}


__all__ = [
    "Band",
    "CallCost",
    "LongContext",
    "ModelPrice",
    "ModelPricing",
    "PRICES_CHECKED_ON",
    "PRICE_TABLE_VERSION",
    "PeakWindow",
    "PriceRow",
    "call_cost",
    "call_cost_bound",
    "estimate_cost_usd",
    "is_priced",
    "model_price",
    "price_table",
    "pricing_for",
    "to_micros_ceiling",
]

# A bound on how far a run can stretch past its start. Reservations price the dearest row a
# call could hit within this window (a run that passes midnight into a new price, say).
RUN_PRICE_WINDOW = timedelta(hours=2)
__all__.append("RUN_PRICE_WINDOW")
