"""A generation failure as the error a partner reads: one boundary for Report and Widget.

generation/README.md. Each provider failure type
has one row: the ``error.code``, whether the partner may retry, the ``details[].code``
it branches on, and a fixed English sentence we wrote. What the provider answered, its
HTTP status and our setting names never reach the partner; they go to the service log
under the run id, where an on-prem operator reads them. An exception outside the provider
family is our internal failure; neither its message nor request-derived values reach the
partner or service log.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Literal

from littlepress_foundation.contracts import GenerationError
from littlepress_generation.providers.errors import (
    ProviderCallFailed,
    ProviderConfigurationError,
    ProviderError,
    ProviderInputTooLong,
    ProviderOutputTruncated,
    ProviderQuotaExhausted,
    ProviderRateLimited,
    ProviderResponseFailed,
    ProviderTimeout,
    ProviderUnavailable,
)

from .failure_log import failure_trace

logger = logging.getLogger("littlepress.generation")


@dataclass(frozen=True)
class _Row:
    code: Literal["provider", "timeout"]
    detail_code: str | None
    message: str


_RETRY = "Try again with a new request_id."
_TIMEOUT = _Row("timeout", None, f"The model provider did not answer in time. {_RETRY}")
_CALL_FAILED = _Row("provider", None, f"The call to the model provider failed. {_RETRY}")
_INTERNAL_FAILURE = "Generation failed because of an internal error."

# Most specific first: ProviderOutputTruncated is also a ValueError, and every row is a
# ProviderError.
_TABLE: tuple[tuple[type[BaseException], _Row], ...] = (
    (
        ProviderRateLimited,
        _Row(
            "provider",
            "provider_rate_limited",
            f"The model provider is limiting how often it is called. {_RETRY}",
        ),
    ),
    (
        ProviderQuotaExhausted,
        _Row(
            "provider",
            "provider_quota_exhausted",
            "The model provider refused the call: the account's quota or balance is used up.",
        ),
    ),
    (
        ProviderUnavailable,
        _Row("provider", None, f"The model provider is temporarily unavailable. {_RETRY}"),
    ),
    (ProviderTimeout, _TIMEOUT),
    (TimeoutError, _TIMEOUT),
    (
        ProviderInputTooLong,
        _Row(
            "provider",
            "input_too_long",
            "The material is longer than the model can read in one call. Send less material or split it.",
        ),
    ),
    (
        ProviderOutputTruncated,
        _Row(
            "provider",
            "output_limit_reached",
            "The model reached its output limit before it finished. Send less material.",
        ),
    ),
    (
        ProviderConfigurationError,
        _Row(
            "provider",
            "provider_configuration",
            "The model provider refused this deployment's settings (key, model or a parameter). "
            "The operator can find the reason in the service log.",
        ),
    ),
    (
        ProviderResponseFailed,
        _Row("provider", None, "The model provider reported that this response failed."),
    ),
    (ProviderCallFailed, _CALL_FAILED),
)


def provider_failure(error: BaseException, *, run_id: str) -> GenerationError:
    """Map a provider failure or an unexpected generation crash for the partner.

    ``ProviderError`` subclasses and ``TimeoutError`` keep the provider failure table,
    including an unknown future ``ProviderError`` subclass. Any other exception is an
    internal, non-retryable failure. Its message can contain request data, so only its
    message-free failure trace is logged.
    """

    row = next((row for kind, row in _TABLE if isinstance(error, kind)), None)
    if row is None and not isinstance(error, ProviderError):
        logger.error("Run %s: generation failed unexpectedly trace=%s", run_id, failure_trace(error))
        return GenerationError.model_validate(
            {"code": "internal", "message": _INTERNAL_FAILURE, "retryable": False}
        )

    logger.warning("Run %s: the model call failed: %s: %s", run_id, type(error).__name__, error)
    row = row or _CALL_FAILED
    retryable = error.retryable if isinstance(error, ProviderError) else True
    payload: dict[str, Any] = {"code": row.code, "message": row.message, "retryable": retryable}
    wait = error.retry_after_seconds if isinstance(error, ProviderError) else None
    if retryable and wait is not None:
        payload["retry_after_ms"] = round(wait * 1_000)
    if row.detail_code is not None:
        payload["details"] = [{"code": row.detail_code, "path": "", "message": row.message}]
    return GenerationError.model_validate(payload)


__all__ = ["provider_failure"]
