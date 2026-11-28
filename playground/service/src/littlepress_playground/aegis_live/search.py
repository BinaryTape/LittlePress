"""Web search for the agent: Gemini with Google Search grounding, using the existing Gemini key.

The agent asks a question ("how to turn off silent mode on iPhone 13 iOS 18"); the answer comes
back as short text with the sources it was grounded on, so steps and on-screen names come from
current pages instead of the model's memory.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from time import perf_counter
from typing import Any

import httpx

from littlepress_playground.aegis_live.config import secret

SEARCH_MODEL = os.environ.get("VOICE_UI_SEARCH_MODEL", "gemini-3.8-flash")
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
INSTRUCTION = (
    "Search the web and answer for someone who will follow the steps on a real device or account. "
    "Prefer the maker's official pages: when one covers the question, rely on it alone and do not mix in third-party tutorials. Give numbered steps with the exact names shown on screen "
    "(in the language the question names, if any), where each physical button or switch is, and "
    "what the person should see when it worked. If versions differ, say which version each step is for. "
    "Keep it under 200 words. Do not guess: if the sources do not say, say so."
)


class SearchError(RuntimeError):
    pass


@dataclass(frozen=True)
class SearchResult:
    answer: str
    sources: list[dict[str, str]]
    ms: int

    def as_text(self) -> str:
        lines = [self.answer.strip()]
        if self.sources:
            lines.append("Sources: " + "; ".join(f"{item['title']} <{item['url']}>" for item in self.sources[:5]))
        return "\n".join(lines)


async def web_search(question: str, *, api_key: str | None = None, model: str = SEARCH_MODEL) -> SearchResult:
    key = api_key or secret("GEMINI")
    if not key:
        raise SearchError("GEMINI_API_KEY is not set")
    body: dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": INSTRUCTION}]},
        "contents": [{"role": "user", "parts": [{"text": question[:500]}]}],
        "tools": [{"google_search": {}}],
        "generationConfig": {"maxOutputTokens": 1200, "thinkingConfig": {"thinkingLevel": "low"}},
    }
    started = perf_counter()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(25, connect=10)) as client:
            response = await client.post(ENDPOINT.format(model=model), json=body, headers={"x-goog-api-key": key})
    except httpx.HTTPError as error:
        raise SearchError(f"search request failed: {type(error).__name__}") from error
    if response.status_code >= 400:
        raise SearchError(f"search HTTP {response.status_code}")
    data = response.json()
    candidate = (data.get("candidates") or [{}])[0]
    answer = "".join(part.get("text", "") for part in (candidate.get("content") or {}).get("parts", []) if isinstance(part, dict))
    sources: list[dict[str, str]] = []
    for chunk in (candidate.get("groundingMetadata") or {}).get("groundingChunks", []) or []:
        web = chunk.get("web") if isinstance(chunk, dict) else None
        if isinstance(web, dict) and web.get("uri"):
            sources.append({"title": str(web.get("title") or web.get("domain") or "source"), "url": str(web["uri"])})
    if not answer.strip():
        raise SearchError("search returned no answer")
    return SearchResult(answer=answer.strip(), sources=sources, ms=round((perf_counter() - started) * 1000))
