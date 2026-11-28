"""Cache-hit detail stays out of what partners see.

A partner who could see their cache hit rate could read our prompt structure and traffic
shape off their own usage. Cache counts are therefore deliberately left out of every model the
partner API serialises. This file is the guard on that decision: adding a cache field to a
partner model fails here.
"""

from __future__ import annotations

from pydantic import BaseModel

from littlepress_api.runs.models import UsageSummary


def _field_names(model: type[BaseModel]) -> set[str]:
    return set(model.model_fields)


def test_no_partner_facing_usage_model_mentions_the_cache() -> None:
    leaked = {name for name in _field_names(UsageSummary) if "cach" in name.lower()}
    assert not leaked, f"UsageSummary would expose {sorted(leaked)} to partners"


def test_partner_usage_models_still_report_plain_tokens() -> None:
    # Withholding the cache split must not be achieved by removing usage reporting.
    assert {"input_tokens", "output_tokens", "reasoning_tokens", "estimated_cost_usd"} <= _field_names(
        UsageSummary
    )
