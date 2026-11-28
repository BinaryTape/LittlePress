"""Provider failure types that are *not* our bug.

A model that runs out of output budget, or a local server that is still
thinking when the socket deadline passes, is an upstream condition with a
specific operator remedy. Answering those with a bare HTTP 500 sent the operator
hunting through our code for a defect that was a token-ceiling setting
(2026-08-03). Each type here maps to its own status and carries the fix in its
message.

Every type is a ``ProviderError``, one per case of the failure table in
generation/README.md, so a caller maps the type
and never guesses from a ``ValueError``. Their messages keep what the provider answered
(the HTTP status and its body, with the key taken out), for the service log and the
Playground; a partner never sees them (``littlepress_generation.core.failures``).
``ProviderOutputTruncated`` is also a ``ValueError``: the Widget parsers raise it for an
answer that stops mid-document, and the workflow repairs that like any other bad answer.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from http.client import HTTPException
from typing import Protocol
from urllib import error

from littlepress_generation.harness.models import UsageRecord

TRUNCATION_REMEDIATION = "Send less material or choose a model with more room for the answer."

TIMEOUT_REMEDIATION = "Try again, or use a model that responds sooner."


class ProviderError(Exception):
    """A model call failed upstream, before or instead of an answer we could check.

    ``usage`` is what the failed call was billed for, when the provider reported it.
    """

    #: Whether the same request may pass if the partner sends it again.
    retryable: bool = True

    def __init__(
        self,
        message: str,
        *,
        usage: UsageRecord | None = None,
        retry_after_seconds: float | None = None,
    ) -> None:
        super().__init__(message)
        self.usage = usage
        #: How long the provider asked us to wait before calling again, when it said.
        self.retry_after_seconds = retry_after_seconds


class ProviderOutputTruncated(ProviderError, ValueError):
    """The model stopped mid-payload, so the response cannot be parsed.

    ``usage`` is what the truncated call already consumed, when the caller had it (a
    streamed call reports usage before the workflow sees the empty answer). It was billed,
    so whoever records usage must count it even though the run failed. The Widget
    workflow replaces it with the whole run's total; see ``billed_usage``.
    """

    retryable = False

    def __init__(self, message: str, *, usage: UsageRecord | None = None) -> None:
        super().__init__(message, usage=usage)


class ProviderTimeout(ProviderError):
    """The provider did not answer within the configured deadline.

    Distinct from truncation: nothing came back at all, so there is no partial
    payload to salvage and no repair loop to enter.
    """


class ProviderRateLimited(ProviderError):
    """The provider answered 429: too many calls for now. Retried once by the server."""


class ProviderQuotaExhausted(ProviderError):
    """The provider refused because the account's quota or balance is used up.

    Only the answers we can recognise (``QUOTA_MARKERS``, or DeepSeek's 402); any other
    429 is a rate limit. Calling again fails the same way until someone tops up.
    """

    retryable = False


class ProviderUnavailable(ProviderError):
    """The provider answered 502, 503 or 504: passing trouble. Retried once by the server."""


class ProviderCallFailed(ProviderError):
    """The call failed for a reason that may pass on another try, but is not retried here.

    An HTTP 500 or another 5xx not covered above, a connection that could not be made,
    or a stream that broke off. The answer, if any, is lost, so the partner retries.
    """


class ProviderInputTooLong(ProviderError):
    """The material is longer than the model can read in one call (``TOO_LONG_MARKERS``)."""

    retryable = False


class ProviderConfigurationError(ProviderError):
    """The provider refused this deployment's own settings: key, permission, model, parameter.

    401, 403, 404, and any other 4xx we cannot recognise. The operator fixes it from the
    service log; the partner cannot.
    """

    retryable = False


#: Provider error codes that refuse the request itself, so sending the same request again
#: fails the same way. These are the input codes of OpenAI's ``ResponseErrorCode``
#: (openai/openai-openapi, ``manual_spec`` branch, read 2026-10-02); the rest of that
#: list -- ``server_error``, ``rate_limit_exceeded``, ``vector_store_timeout`` -- is
#: OpenAI's own trouble and worth a retry.
REQUEST_REFUSED_CODES = frozenset(
    {
        "invalid_prompt",
        "invalid_image",
        "invalid_image_format",
        "invalid_base64_image",
        "invalid_image_url",
        "image_too_large",
        "image_too_small",
        "image_parse_error",
        "image_content_policy_violation",
        "invalid_image_mode",
        "image_file_too_large",
        "unsupported_image_media_type",
        "empty_image_file",
        "failed_to_download_image",
        "image_file_not_found",
        # Not OpenAI's: Gemini's `promptFeedback.blockReason`, a refusal of the prompt itself.
        "prompt_blocked",
    }
)


class ProviderResponseFailed(ProviderError):
    """The provider answered, then reported that it failed this response.

    The message names the provider's own error code and message and nothing from the
    request. ``usage`` is what the failed response reported, when it reported any; a
    failed response can still be billed, so whoever records usage counts it. The Widget
    workflow replaces it with the whole run's total; see ``billed_usage``.
    """

    def __init__(
        self, message: str, *, code: str | None = None, usage: UsageRecord | None = None
    ) -> None:
        super().__init__(message, usage=usage)
        self.code = code

    @property  # type: ignore[override]
    def retryable(self) -> bool:
        """False only when the code says the request itself was refused.

        A code outside ``REQUEST_REFUSED_CODES`` -- one the provider added later, an
        ``error`` stream event's free-form code, or no code at all -- keeps the partner
        contract's default for a provider failure: retry once. Guessing "do not retry"
        there would turn a passing upstream fault into a final failure for the end user.
        """

        return self.code not in REQUEST_REFUSED_CODES


#: HTTP refusals the provider answers before any inference runs: a rate limit, a used-up
#: quota, material too long for the model, or this deployment's own key, permission, model
#: or parameter. Such a call costs nothing. A 5xx, a timeout or a broken connection is
#: different: the provider may have run the model, so what it cost is unknown.
REFUSED_BEFORE_INFERENCE: tuple[type[ProviderError], ...] = (
    ProviderRateLimited,
    ProviderQuotaExhausted,
    ProviderInputTooLong,
    ProviderConfigurationError,
)


def refused_before_inference(error: BaseException | None) -> bool:
    """Whether ``error`` is a provider refusal that ran no inference, so the call is free."""

    return isinstance(error, REFUSED_BEFORE_INFERENCE)


def billed_usage(error: BaseException) -> UsageRecord | None:
    """The usage an error carries for model calls billed before it was raised, if any.

    It lives on the error's ``usage`` attribute. A provider error sets it to its own
    call's usage when the provider reported any (``ProviderOutputTruncated``,
    ``ProviderResponseFailed``). Any error that leaves the Widget workflow after a model
    call completed -- a timeout, an HTTP or transport error, an answer that still does
    not compile, an output that is not publishable -- carries the whole run's total
    there instead, set with ``carry_billed_usage``. A call that failed before the
    provider reported usage adds nothing: its tokens are unknown.
    """

    usage = getattr(error, "usage", None)
    return usage if isinstance(usage, UsageRecord) else None


def carry_billed_usage(error: BaseException, usage: UsageRecord) -> None:
    """Put ``usage`` on ``error`` without changing the error's type.

    The type is what callers map to an error code (a timeout stays a timeout), so the
    usage rides on the error instead of wrapping it. An error that takes no attributes
    keeps propagating unchanged, without the usage; none raised here today is one.
    """

    with suppress(AttributeError, TypeError):
        setattr(error, "usage", usage)


#: Words in a provider's refusal that mean the material is longer than the model reads in
#: one call, from each provider's documentation and error format; none has been seen from a
#: real call yet. OpenAI: the ``context_length_exceeded`` code and "exceeds the context
#: window"; DeepSeek (OpenAI-compatible): "maximum context length"; Gemini: "input token
#: count ... exceeds the maximum number of tokens". Kimi and LM Studio get theirs once a real
#: refusal is read (live-model design section 8, item 3); until then theirs read as this
#: deployment's settings being refused.
TOO_LONG_MARKERS = (
    "context_length_exceeded",
    "context window",
    "maximum context length",
    "exceeds the maximum number of tokens",
)

#: Words in a 429 that mean the account is out of quota, not just busy: OpenAI's
#: ``insufficient_quota``. Gemini's free-tier answers say "quota" for per-minute limits too,
#: so they stay rate limits.
QUOTA_MARKERS = ("insufficient_quota",)


class _Headers(Protocol):
    """Response headers: a dict, or the ``http.client.HTTPMessage`` an ``HTTPError`` holds."""

    def get(self, name: str, /) -> str | None: ...


_RETRY_IN = re.compile(r"retry in ([0-9]+(?:\.[0-9]+)?)s\b", re.IGNORECASE)


def retry_after_seconds(headers: _Headers | None, body: str) -> float | None:
    """How long the provider asked us to wait, or None when it did not say.

    The ``Retry-After`` header in seconds first. Gemini writes the wait in its message
    instead: "Please retry in 26.4s."
    """

    value = headers.get("Retry-After") if headers is not None else None
    if value:
        with suppress(ValueError):
            seconds = float(value)
            # "inf" parses too; a wait that is not a number of seconds says nothing.
            if math.isfinite(seconds):
                return max(0.0, seconds)
    match = _RETRY_IN.search(body)
    return float(match.group(1)) if match else None


def http_failure(
    label: str, status: int, body: str, headers: _Headers | None = None
) -> ProviderError:
    """The ``ProviderError`` for an HTTP error answer, by status and, where needed, its words.

    429 is a rate limit unless the words say the quota is gone (DeepSeek answers 402 for
    that). 502-504 are passing trouble, other 5xx a failed call. A 4xx is the material
    being too long when the words say so, otherwise this deployment's own settings.
    """

    message = f"{label} request failed with {status}: {body}"
    lowered = body.lower()
    if status == 402 or (status == 429 and any(marker in lowered for marker in QUOTA_MARKERS)):
        return ProviderQuotaExhausted(message)
    wait = retry_after_seconds(headers, body)
    if status == 429:
        return ProviderRateLimited(message, retry_after_seconds=wait)
    if status in (502, 503, 504):
        return ProviderUnavailable(message, retry_after_seconds=wait)
    if status >= 500:
        return ProviderCallFailed(message)
    if status == 413 or any(marker in lowered for marker in TOO_LONG_MARKERS):
        return ProviderInputTooLong(message)
    return ProviderConfigurationError(message)


@contextmanager
def provider_call(label: str, timeout_seconds: float, *, secret: str | None = None) -> Iterator[None]:
    """Turn what ``urllib`` raises during one provider call into a ``ProviderError``.

    Wraps the whole call, including reading a stream, so a connection cut mid-stream is a
    failed call too. The provider's error body keeps its words for the log, without
    ``secret`` (the key): a provider may echo part of it back.
    """

    try:
        yield
    except error.HTTPError as exc:
        try:
            detail = diagnostic(exc.read(_READ_LIMIT), secret, 2_000)
        except (OSError, HTTPException):
            # The status is what classifies the failure; a body that cannot be read only
            # loses the words for the log.
            detail = ""
        raise http_failure(label, exc.code, detail, exc.headers) from exc
    except error.URLError as exc:
        # A connect-phase timeout arrives wrapped; a read-phase one does not.
        if isinstance(exc.reason, TimeoutError):
            raise ProviderTimeout(
                f"{label} did not respond within {timeout_seconds:g}s. {TIMEOUT_REMEDIATION}"
            ) from exc
        raise ProviderCallFailed(f"{label} request could not be completed: {exc.reason}") from exc
    except TimeoutError as exc:
        # Read timeout on an established socket: raised bare by http.client, and an
        # OSError, not a ValueError. It used to escape every handler as an empty-bodied
        # HTTP 500 (2026-08-03).
        raise ProviderTimeout(
            f"{label} did not respond within {timeout_seconds:g}s. {TIMEOUT_REMEDIATION}"
        ) from exc
    except (OSError, HTTPException) as exc:
        raise ProviderCallFailed(f"{label} connection failed: {type(exc).__name__}: {exc}") from exc


def json_body(body: bytes, label: str) -> object:
    """A provider's 200 body as JSON; one that is not JSON (cut off, or a proxy's page) is a failed call."""
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ProviderCallFailed(f"{label} answered 200 with a body that is not JSON: {error}") from error


def scrub(text: str, secret: str | None) -> str:
    """``text`` without the key: a provider may echo part of a request back."""
    return text.replace(secret, "[key]") if secret else text


#: How much of a provider's error body is read. Only the first ``limit`` characters are
#: kept, after the key is taken out of everything read.
_READ_LIMIT = 65_536


def diagnostic(body: bytes | str, secret: str | None, limit: int) -> str:
    """A provider's words for the log: the key taken out first, then cut to ``limit``.

    In that order: cutting first can split an echoed key and leave its start behind.
    """
    text = body.decode("utf-8", errors="replace") if isinstance(body, bytes) else body
    return scrub(text, secret)[:limit]


def stream_cut_off(label: str) -> ProviderCallFailed:
    """A stream that ended without the provider's end marker: the connection dropped mid-answer.

    ``http.client`` ends a chunked body that stops early as quietly as a finished one, so
    each stream reader checks for its own end marker. Without this the cut answer went to
    the checks as if complete, and a paid repair followed.
    """
    return ProviderCallFailed(f"{label} stream ended before the answer was finished.")
