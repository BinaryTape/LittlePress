"""Executor outcomes stay distinct from transport acceptance."""

import pytest
from pydantic import ValidationError

from littlepress_foundation.contracts import ActionOutcome, validate_contract


@pytest.mark.parametrize(
    "payload",
    [
        {"status": "succeeded", "message": "Completed."},
        {"status": "cancelled"},
        {"status": "unknown"},
        {
            "status": "failed",
            "code": "denied",
            "message": "Permission changed.",
            "retryable": False,
        },
    ],
)
def test_confirmed_outcomes_round_trip(payload: dict[str, object]) -> None:
    assert ActionOutcome.model_validate(payload).model_dump() == payload
    assert validate_contract("ActionOutcome", payload) == []


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"accepted": True},
        {"status": "succeeded", "value": True},
        {"status": "failed", "code": "denied", "message": "Denied."},
        {"status": "failed", "code": "", "message": "Denied.", "retryable": False},
        {"status": "failed", "code": "denied", "message": "Denied.", "retryable": "false"},
        {"status": "unknown", "recover": "query"},
    ],
)
def test_transport_or_malformed_values_do_not_confirm_execution(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        ActionOutcome.model_validate(payload)
    assert validate_contract("ActionOutcome", payload)
