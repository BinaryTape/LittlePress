"""`provider_call` and `retry_after_seconds` on answers a provider rarely sends."""

from __future__ import annotations

import io
from typing import Any
from urllib import error

import pytest

from littlepress_generation.providers.errors import (
    ProviderConfigurationError,
    ProviderRateLimited,
    provider_call,
    retry_after_seconds,
)

KEY = "sk-test-FEATURE-0123456789abcdef"



class _UnreadableBody(io.BytesIO):
    def read(self, *_args: Any) -> bytes:
        raise TimeoutError("The read operation timed out")


def test_an_error_whose_body_cannot_be_read_is_still_classified_by_its_status() -> None:
    with pytest.raises(ProviderRateLimited):
        with provider_call("Gemini", 1.0):
            raise error.HTTPError("http://x", 429, "Too Many Requests", {}, _UnreadableBody())  # type: ignore[arg-type]


@pytest.mark.parametrize("value", ["inf", "1e400", "nan", "soon"])
def test_a_retry_after_that_is_not_a_number_of_seconds_says_nothing(value: str) -> None:
    assert retry_after_seconds({"Retry-After": value}, "") is None


def test_a_key_echoed_where_the_body_is_cut_leaves_no_trace() -> None:
    # Cutting the body to 2,000 characters before taking the key out would leave its start.
    body = ("x" * 1_990 + KEY).encode()
    with pytest.raises(ProviderConfigurationError) as raised:
        with provider_call("Gemini", 1.0, secret=KEY):
            raise error.HTTPError("http://x", 401, "Unauthorized", {}, io.BytesIO(body))  # type: ignore[arg-type]
    assert KEY[:10] not in str(raised.value)
