from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from littlepress_playground.aegis_live import search


@pytest.mark.anyio
async def test_web_search_returns_answer_and_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        seen["key"] = request.headers.get("x-goog-api-key")
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "1. Flip the switch."}]},
            "groundingMetadata": {"groundingChunks": [{"web": {"uri": "https://support.apple.com/x", "title": "apple.com"}}]}}]})

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    result = await search.web_search("iPhone 13 silent", api_key="k")
    assert seen["key"] == "k" and seen["body"]["tools"] == [{"google_search": {}}]
    assert result.answer == "1. Flip the switch."
    assert result.sources == [{"title": "apple.com", "url": "https://support.apple.com/x"}]
    assert "Sources: apple.com" in result.as_text()


@pytest.mark.anyio
async def test_web_search_without_key_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises(search.SearchError):
        await search.web_search("x")
