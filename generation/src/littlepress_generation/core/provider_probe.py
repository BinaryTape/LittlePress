"""Whether a chat endpoint accepts a key: ask the endpoint for its own model list.

A studio that only stores a key cannot tell "saved" from "works", and a key with a typo in it
looks exactly like a good one until a run fails. An OpenAI-compatible endpoint answers a free,
read-only `GET /models` (no tokens are spent), and the status it answers separates a rejected
key (401/403) from an exhausted quota (402, 429 with the quota's words) and from a network that
never reached it.

Nothing in this module contacts an endpoint by itself. `server/api` calls it while answering the
studio's "test this endpoint" request; the result never contains the key. Redirects are never
followed: the key must not travel to another address.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
import socket
import threading
from typing import Any, Literal
from urllib import error, request

import time

from pydantic import ValidationError

from littlepress_generation.config import InferenceSettings


ProbeStatus = Literal[
    "ok", "rejected", "quota", "rate_limited", "no_listing", "unreachable", "no_endpoint", "unsupported"
]

#: How much of a provider's refusal is kept for the page. Long enough for the sentence that says
#: which key was rejected, short enough not to paste a page of HTML into a settings row.
MESSAGE_LIMIT = 300

#: Nothing here is a run: a probe that hangs must not hold the settings page for long. This bounds
#: the whole call (connect plus every read), not each socket operation.
DEFAULT_TIMEOUT_SECONDS = 6.0

#: The most of a listing body read; model lists are a few hundred kilobytes at most.
BODY_LIMIT = 4 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class KeyProbeResult:
    """What one provider said about one key."""

    status: ProbeStatus
    #: How many models the key can see; None unless the provider listed them.
    model_count: int | None = None
    #: The provider's own words, with the key removed and shortened. Never contains the key.
    message: str | None = field(default=None)

    def as_dict(self) -> dict[str, Any]:
        return {"status": self.status, "model_count": self.model_count, "message": self.message}


def _scrub(text: str, secret: str) -> str:
    """The provider's words without the key: a refusal may echo part of it back."""
    return text.replace(secret, "[key]") if secret else text


def _message(body: bytes, secret: str) -> str | None:
    text = body.decode("utf-8", errors="replace").strip()
    if not text:
        return None
    # Providers answer JSON, but a proxy in between answers HTML: keep the sentence either way.
    try:
        decoded: Any = json.loads(text)
    except ValueError:
        decoded = None
    if isinstance(decoded, dict):
        found = decoded.get("error")
        if isinstance(found, dict) and isinstance(found.get("message"), str):
            text = found["message"]
        elif isinstance(found, str):
            text = found
        elif isinstance(decoded.get("message"), str):
            text = decoded["message"]
    return _scrub(" ".join(text.split()), secret)[:MESSAGE_LIMIT] or None


def _count(value: object, key: str) -> int | None:
    if not isinstance(value, Mapping):
        return None
    models = value.get(key)
    return len(models) if isinstance(models, list) else None


def _status_for(code: int, body: bytes) -> ProbeStatus:
    if code in (401, 403):
        return "rejected"
    lowered = body.decode("utf-8", errors="replace").lower()
    if code == 402 or (code == 429 and "insufficient_quota" in lowered):
        return "quota"
    if code == 429:
        return "rate_limited"
    if code in (404, 405) or 300 <= code < 400:
        # The address has no model list: usually a base URL missing its `/v1`, a gateway
        # without `/models`, or one that redirects elsewhere. Says nothing about the key.
        return "no_listing"
    if code >= 500:
        return "unreachable"
    return "rejected"


def _http_request(base_url: str, key: str) -> request.Request:
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return request.Request(f"{base_url.rstrip('/')}/models", method="GET", headers=headers)


class _NoRedirect(request.HTTPRedirectHandler):
    """Answer a redirect as the HTTP error it is: following it would send the key along."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


_OPENER = request.build_opener(_NoRedirect)


def _read_within(response: Any, deadline: float) -> bytes:
    """The body, read in chunks until `deadline`: a trickling endpoint cannot outlast it."""
    chunks: list[bytes] = []
    size = 0
    while True:
        if time.monotonic() > deadline:
            raise TimeoutError("The provider did not finish answering in time.")
        chunk = response.read(65_536)
        if not chunk:
            return b"".join(chunks)
        size += len(chunk)
        if size > BODY_LIMIT:
            return b"".join(chunks)
        chunks.append(chunk)


def _ask(
    opener: Callable[..., Any],
    http_request: request.Request,
    key: str,
    timeout_seconds: float,
    deadline: float,
) -> KeyProbeResult | bytes:
    """One model-list call: the body it returned, or what went wrong as a result."""
    try:
        with opener(http_request, timeout=timeout_seconds) as response:
            return _read_within(response, deadline)
    except error.HTTPError as exc:
        try:
            detail = exc.read(65_536)
        except OSError:
            detail = b""
        return KeyProbeResult(_status_for(exc.code, detail), None, _message(detail, key))
    except (error.URLError, TimeoutError, socket.timeout) as exc:
        reason = getattr(exc, "reason", exc)
        return KeyProbeResult("unreachable", None, _scrub(f"{reason}", key)[:MESSAGE_LIMIT])
    except Exception as exc:  # noqa: BLE001 - e.g. http.client.BadStatusLine, not an OSError
        # Anything else must still come back as an answer: on the worker thread it would
        # otherwise vanish and read as a timeout.
        return KeyProbeResult(
            "unreachable", None, _scrub(f"{type(exc).__name__}: {exc}", key)[:MESSAGE_LIMIT]
        )


def probe_provider_key(
    provider: str,
    key: str,
    *,
    settings: InferenceSettings | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    open_url: Callable[..., Any] | None = None,
) -> KeyProbeResult:
    """Ask the chat endpoint (`provider` "model") whether it accepts `key`, using its model list.

    Returns "ok" with the number of models the key can see, "rejected" when the provider refused
    the key, "quota" / "rate_limited" when the key is fine but cannot run now, "no_listing" when
    the address has no model list (404/405: check the base URL), "unreachable" when the call did
    not complete, "no_endpoint" when the chat endpoint key is tested with no
    `LITTLEPRESS_MODEL_BASE_URL` configured, and "unsupported" for anything but "model". Never
    raises for a provider that misbehaves: a probe is a diagnosis, not a run.
    """
    # An endpoint may need no key (a local gateway).
    value = key.strip()
    if provider != "model":
        return KeyProbeResult("unsupported", None, None)
    try:
        resolved = settings or InferenceSettings()
    except (ValidationError, ValueError):
        # A settings file this machine cannot parse is a diagnosis in itself; the caller shows it
        # as an unreachable provider rather than a page that fails to load.
        return KeyProbeResult("unreachable", None, "The inference settings cannot be read.")
    if not resolved.base_url:
        return KeyProbeResult("no_endpoint", None, None)
    opener = open_url or _OPENER.open
    http_request = _http_request(resolved.base_url, value)
    deadline = time.monotonic() + timeout_seconds
    # The call runs on its own thread so the bound covers all of it: `urlopen`'s timeout applies
    # to each socket operation, and name resolution (`getaddrinfo`) is not bounded by it at all.
    # A call still stuck at the deadline is left to finish on its daemon thread and ignored.
    outcome: list[KeyProbeResult | bytes] = []
    worker = threading.Thread(
        target=lambda: outcome.append(_ask(opener, http_request, value, timeout_seconds, deadline)),
        name="provider-key-probe",
        daemon=True,
    )
    worker.start()
    worker.join(max(0.0, deadline - time.monotonic()))
    if not outcome:
        return KeyProbeResult(
            "unreachable", None, f"The endpoint did not answer within {timeout_seconds:g} s."
        )
    body = outcome[0]
    if isinstance(body, KeyProbeResult):
        return body
    try:
        decoded = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        # A 200 that is not the listing: the key is accepted (the provider answered at all), but
        # how many models it sees is unknown.
        return KeyProbeResult("ok", None, None)
    return KeyProbeResult("ok", _count(decoded, "data"), None)


def checked_at() -> str:
    """When a probe ran, for a page that says how old its answer is."""
    return datetime.now(UTC).isoformat(timespec="seconds")


__all__ = [
    "BODY_LIMIT",
    "DEFAULT_TIMEOUT_SECONDS",
    "KeyProbeResult",
    "MESSAGE_LIMIT",
    "ProbeStatus",
    "checked_at",
    "probe_provider_key",
]
