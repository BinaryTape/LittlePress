"""Provider stream_text: request shape, delta extraction and usage, without any network."""

from __future__ import annotations

import io
import json
from collections.abc import Iterator
from typing import Any
from urllib import request

import pytest

from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers import chat_completions
from littlepress_generation.providers.errors import ProviderCallFailed, ProviderResponseFailed
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.providers.sse import iter_sse
from littlepress_generation.providers.model_client import ProviderRunResult


def _fake_sse(
    monkeypatch: pytest.MonkeyPatch,
    module: Any,
    events: list[tuple[str | None, dict[str, Any] | str]],
) -> list[dict[str, Any]]:
    """Replace the module's iter_sse; return the list that collects each request payload."""
    payloads: list[dict[str, Any]] = []

    def fake(
        http_request: request.Request, *, timeout_seconds: float, label: str, secret: str | None
    ) -> Iterator[tuple[str | None, str]]:
        assert http_request.data is not None
        body = http_request.data
        assert isinstance(body, bytes)
        payloads.append({"url": http_request.full_url, **json.loads(body.decode("utf-8"))})
        for event, data in events:
            yield event, data if isinstance(data, str) else json.dumps(data)

    monkeypatch.setattr(module, "iter_sse", fake)
    return payloads


def _drain(stream: Iterator[str | ProviderRunResult]) -> tuple[str, ProviderRunResult]:
    pieces: list[str] = []
    run: ProviderRunResult | None = None
    for item in stream:
        if isinstance(item, ProviderRunResult):
            run = item
        else:
            pieces.append(item)
    assert run is not None
    return "".join(pieces), run


def test_lmstudio_stream_sends_reasoning_off_and_stops_at_done(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = build_surface_authoring_client(InferenceSettings(
        base_url="http://127.0.0.1:1234/v1", model="local-test", reasoning_effort="none"
    ))

    def chunk(content: str) -> dict[str, Any]:
        return {"choices": [{"index": 0, "delta": {"content": content}, "finish_reason": None}]}

    payloads = _fake_sse(
        monkeypatch,
        chat_completions,
        [
            (
                None,
                {
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"reasoning_content": "thinking"},
                            "finish_reason": None,
                        }
                    ]
                },
            ),
            (None, chunk("<ui-")),
            (None, chunk("surface />")),
            (None, {"choices": [{"index": 0, "delta": {}, "finish_reason": "length"}]}),
            (None, {"choices": [], "usage": {"prompt_tokens": 7, "completion_tokens": 3}}),
            (None, "[DONE]"),
            (None, chunk("never read")),
        ],
    )
    assert isinstance(client, chat_completions.ChatCompletionsSurfaceAuthoringClient)
    text, run = _drain(client.stream_text("developer", "user"))
    assert text == "<ui-surface />", "reasoning_content is not document text"
    assert run.usage.input_tokens == 7 and run.usage.output_tokens == 3
    assert [warning.code for warning in run.warnings] == ["provider_finish_reason"]
    assert run.output_truncated, "finish_reason length is the output ceiling"
    assert payloads[0]["stream"] is True
    assert payloads[0]["stream_options"] == {"include_usage": True}
    assert (
        payloads[0]["reasoning_effort"] == "none"
    ), "local reasoning models must answer, not think"


class _FakeResponse(io.BytesIO):
    def __init__(self, body: bytes, content_type: str) -> None:
        super().__init__(body)
        self.headers = {"Content-Type": content_type}

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()


def test_sse_reader_rejects_a_plain_json_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        request,
        "urlopen",
        lambda *_args, **_kwargs: _FakeResponse(b'{"error":"model is busy"}', "application/json"),
    )
    with pytest.raises(ProviderCallFailed, match="instead of an event stream"):
        list(
            iter_sse(
                request.Request("http://localhost/x", method="POST", data=b"{}"),
                timeout_seconds=1,
                label="Test",
            )
        )


def test_sse_reader_joins_multi_line_data_and_named_events(monkeypatch: pytest.MonkeyPatch) -> None:
    body = b"event: a\ndata: 1\ndata: 2\n\n: keep-alive\n\ndata: 3\n"
    monkeypatch.setattr(
        request,
        "urlopen",
        lambda *_a, **_k: _FakeResponse(body, "text/event-stream; charset=utf-8"),
    )
    events = list(
        iter_sse(
            request.Request("http://localhost/x", method="POST", data=b"{}"),
            timeout_seconds=1,
            label="Test",
        )
    )
    assert events == [("a", "1\n2"), (None, "3")]


KEY = "sk-test-FEATURE-0123456789abcdef"


def test_a_plain_answer_instead_of_a_stream_keeps_no_part_of_an_echoed_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = ("x" * 290 + KEY).encode()
    monkeypatch.setattr(request, "urlopen", lambda *_a, **_k: _FakeResponse(body, "application/json"))
    with pytest.raises(ProviderCallFailed) as raised:
        list(iter_sse(request.Request("http://localhost/x", method="POST", data=b"{}"), timeout_seconds=1, label="Test", secret=KEY))
    assert KEY[:10] not in str(raised.value)


@pytest.mark.parametrize(
    ("url", "field"),
    [("https://api.openai.com/v1", "max_completion_tokens"), ("http://127.0.0.1:1234/v1", "max_tokens")],
)
def test_stream_uses_the_endpoints_output_limit_field(
    monkeypatch: pytest.MonkeyPatch, url: str, field: str,
) -> None:
    payloads = _fake_sse(monkeypatch, chat_completions, [
        (None, {"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]}),
        (None, "[DONE]"),
    ])
    client = build_surface_authoring_client(InferenceSettings(base_url=url, model="fixture"))
    assert isinstance(client, chat_completions.ChatCompletionsSurfaceAuthoringClient)
    assert _drain(client.stream_text("system", "user"))[0] == "ok"
    assert payloads[0][field] == 6000
    assert len({"max_tokens", "max_completion_tokens"} & payloads[0].keys()) == 1


def test_content_filter_is_not_retryable_and_retains_stream_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_sse(monkeypatch, chat_completions, [
        (None, {"choices": [{"delta": {}, "finish_reason": "content_filter"}]}),
        (None, {"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 0}}),
        (None, "[DONE]"),
    ])
    client = build_surface_authoring_client(InferenceSettings(
        base_url="http://127.0.0.1:1234/v1", model="fixture",
    ))
    assert isinstance(client, chat_completions.ChatCompletionsSurfaceAuthoringClient)
    with pytest.raises(ProviderResponseFailed) as caught:
        _drain(client.stream_text("system", "user"))
    assert not caught.value.retryable
    assert caught.value.usage and caught.value.usage.input_tokens == 5
