"""Minimal server-sent events reader shared by the streaming provider clients."""

from __future__ import annotations

from collections.abc import Iterator
from urllib import request

from littlepress_generation.providers.errors import ProviderCallFailed, diagnostic, provider_call


def iter_sse(
    http_request: request.Request,
    *,
    timeout_seconds: float,
    label: str,
    secret: str | None = None,
) -> Iterator[tuple[str | None, str]]:
    """Yield ``(event, data)`` per SSE block; multi-line ``data:`` fields are joined.

    Failures are ``ProviderError``s (``provider_call``); ``secret`` is the key to keep out
    of their messages. Closing the iterator closes the connection.
    """
    with provider_call(label, timeout_seconds, secret=secret):
        with request.urlopen(http_request, timeout=timeout_seconds) as response:
            content_type = response.headers.get("Content-Type", "")
            if "text/event-stream" not in content_type:
                # A busy or misconfigured server answers 200 with a JSON body instead of a stream.
                body = diagnostic(response.read(65_536), secret, 300)
                raise ProviderCallFailed(
                    f"{label} answered with {content_type or 'no content type'} instead of an event stream: {body}"
                )
            event: str | None = None
            data: list[str] = []
            for raw_line in response:
                line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                if not line:
                    if data:
                        yield event, "\n".join(data)
                    event, data = None, []
                    continue
                if line.startswith(":"):
                    continue
                if line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].strip())
            if data:
                yield event, "\n".join(data)


__all__ = ["iter_sse"]
