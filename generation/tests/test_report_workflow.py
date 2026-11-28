from littlepress_generation.config import InferenceSettings
from littlepress_generation.report.workflow import report_settings


def test_report_settings_raise_ceiling_without_lowering_operator_values() -> None:
    base = InferenceSettings(
        base_url="http://127.0.0.1:1234/v1", model="fixture", max_output_tokens=50_000,
        timeout_seconds=900,
    )
    report = report_settings(base)
    assert report.max_output_tokens == 50_000
    assert report.timeout_seconds == 900
    assert report.model == "fixture"
    assert report_settings(report) == report
