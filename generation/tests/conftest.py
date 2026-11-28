from collections.abc import Iterator

import pytest

from littlepress_generation.config import InferenceSettings


@pytest.fixture(autouse=True)
def ignore_local_env_files(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Keep a developer's real `.env` out of the unit suite.

    Provider keys live in the repo-root `.env` so every service shares them, which
    means an unguarded `InferenceSettings()` inside a test would pick up whatever
    the machine happens to have configured. Tests that care about a file pass
    `_env_file=` explicitly.
    """
    monkeypatch.setitem(InferenceSettings.model_config, "env_file", None)
    yield


@pytest.fixture(autouse=True)
def price_at_a_fixed_off_peak_moment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Price "now" as a Sunday noon UTC, so time-banded rates (DeepSeek peak) and dated rows
    (promotions) do not make expected costs depend on when the suite runs."""
    from datetime import UTC, datetime

    from littlepress_generation import pricing

    monkeypatch.setattr(pricing, "_now", lambda: datetime(2026, 10, 18, 12, 0, tzinfo=UTC))
    yield
