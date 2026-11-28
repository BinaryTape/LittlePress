"""`probe_provider_key`: the free model-list call that tells a saved endpoint key from a working one."""

from __future__ import annotations

from email.message import Message
import http.server
import io
import threading
import time
from typing import Any
from urllib import error, request

import pytest

from littlepress_generation import InferenceSettings
from littlepress_generation.core.provider_probe import KeyProbeResult, probe_provider_key

KEY = "sk-test-key-000000000000"
ENDPOINT = InferenceSettings.model_construct(base_url="https://gateway.example/v1")


class _Response:
    def __init__(self, body: bytes) -> None:
        self._body = io.BytesIO(body)

    def read(self, size: int = -1) -> bytes:
        return self._body.read(size)

    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *_: object) -> None:
        return None


def _opener(body: bytes, seen: list[request.Request]) -> Any:
    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        seen.append(http_request)
        return _Response(body)

    return open_url


def _refusing(code: int, body: bytes) -> Any:
    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        raise error.HTTPError(http_request.full_url, code, "refused", Message(), io.BytesIO(body))

    return open_url


def test_the_endpoint_is_asked_where_it_is_and_counts_its_models() -> None:
    seen: list[request.Request] = []

    result = probe_provider_key(
        "model", f"  {KEY}  ", settings=ENDPOINT, open_url=_opener(b'{"data": [{}, {}]}', seen)
    )

    assert result == KeyProbeResult("ok", 2, None)
    [http_request] = seen
    assert http_request.full_url == "https://gateway.example/v1/models"
    assert http_request.get_header("Authorization") == f"Bearer {KEY}"


def test_an_endpoint_without_a_key_is_asked_without_authorization() -> None:
    seen: list[request.Request] = []
    local = InferenceSettings.model_construct(base_url="http://127.0.0.1:1234/v1")

    result = probe_provider_key("model", "", settings=local, open_url=_opener(b'{"data": []}', seen))

    assert result.status == "ok"
    assert seen[0].get_header("Authorization") is None


def test_a_refusal_keeps_the_providers_words_and_never_the_key() -> None:
    body = f'{{"error": {{"message": "Incorrect API key provided: {KEY}"}}}}'.encode()

    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=_refusing(401, body))

    assert result.status == "rejected"
    assert result.message == "Incorrect API key provided: [key]"


@pytest.mark.parametrize(
    ("code", "body", "status"),
    [
        (403, b"", "rejected"),
        (402, b'{"error": "Insufficient Balance"}', "quota"),
        (429, b'{"error": {"code": "insufficient_quota"}}', "quota"),
        (429, b'{"error": "slow down"}', "rate_limited"),
        (503, b"", "unreachable"),
        (400, b'{"error": {"message": "bad request"}}', "rejected"),
        (404, b'{"error": "not found"}', "no_listing"),
        (405, b"", "no_listing"),
        (302, b"", "no_listing"),
    ],
)
def test_a_refusal_status_separates_the_causes(code: int, body: bytes, status: str) -> None:
    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=_refusing(code, body))
    assert result.status == status


def test_an_unconfigured_endpoint_and_another_provider_are_not_asked() -> None:
    seen: list[request.Request] = []
    opener = _opener(b"{}", seen)

    assert probe_provider_key(
        "model", KEY, settings=InferenceSettings.model_construct(), open_url=opener
    ).status == "no_endpoint"
    assert probe_provider_key("gemini", KEY, settings=ENDPOINT, open_url=opener).status == "unsupported"
    assert seen == []


def test_a_network_that_never_answered_is_unreachable() -> None:
    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        raise error.URLError(f"connection refused for {KEY}")

    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=open_url)

    assert result.status == "unreachable"
    assert KEY not in (result.message or "")


def test_a_200_that_is_not_a_listing_still_says_the_key_is_accepted() -> None:
    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=_opener(b"<html>ok</html>", []))
    assert result == KeyProbeResult("ok", None, None)


def test_a_redirect_is_not_followed_so_the_key_stays_where_it_was_sent() -> None:
    hits: list[str | None] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - the stdlib's name
            hits.append(self.headers.get("Authorization"))
            if self.path.startswith("/v1/"):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{server.server_port}/elsewhere")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = b'{"data": []}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_: object) -> None:
            return None

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        settings = InferenceSettings.model_construct(base_url=f"http://127.0.0.1:{server.server_port}/v1")
        result = probe_provider_key("model", KEY, settings=settings)
    finally:
        server.shutdown()
        server.server_close()

    assert result.status == "no_listing"
    assert len(hits) == 1


def test_a_trickling_answer_cannot_outlast_the_whole_call_deadline() -> None:
    class Trickle(_Response):
        def read(self, size: int = -1) -> bytes:
            time.sleep(0.02)
            return b" "

    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        return Trickle(b"")

    started = time.monotonic()
    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=open_url, timeout_seconds=0.1)

    assert result.status == "unreachable"
    assert time.monotonic() - started < 1.0


def test_a_hanging_name_lookup_cannot_outlast_the_whole_call_deadline() -> None:
    # `urlopen`'s timeout does not bound `getaddrinfo`; an opener that blocks stands in for it.
    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        time.sleep(2.0)
        return _Response(b'{"data": []}')

    started = time.monotonic()
    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=open_url, timeout_seconds=0.1)

    assert result.status == "unreachable"
    assert time.monotonic() - started < 1.0


def test_a_broken_answer_is_reported_as_itself_not_as_a_timeout() -> None:
    import http.client

    def open_url(http_request: request.Request, timeout: float | None = None) -> _Response:
        raise http.client.BadStatusLine("garbage")

    started = time.monotonic()
    result = probe_provider_key("model", KEY, settings=ENDPOINT, open_url=open_url, timeout_seconds=5)

    assert result.status == "unreachable"
    assert "BadStatusLine" in (result.message or "")
    assert time.monotonic() - started < 1.0
