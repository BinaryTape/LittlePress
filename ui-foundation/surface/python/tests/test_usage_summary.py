"""`UsageSummary` is the run usage every partner API response carries. It lives in the
public contracts so a client SDK can type it without depending on the Cloud API."""

from littlepress_foundation.contracts import UsageSummary


def test_usage_summary_keeps_the_wire_fields_and_defaults() -> None:
    assert UsageSummary().model_dump() == {
        "provider": None,
        "model": None,
        "input_tokens": 0,
        "output_tokens": 0,
        "reasoning_tokens": None,
        "estimated_cost_usd": 0,
        "model_calls": None,
    }


def test_usage_summary_reads_a_completed_run() -> None:
    usage = UsageSummary.model_validate_json(
        '{"provider": "gemini", "model": "gemini-3.8-flash", "input_tokens": 1200,'
        ' "output_tokens": 340, "reasoning_tokens": 120, "estimated_cost_usd": 0.0021,'
        ' "model_calls": 2, "cached_input_tokens": 9}'
    )
    assert (usage.model, usage.model_calls, usage.reasoning_tokens) == ("gemini-3.8-flash", 2, 120)
