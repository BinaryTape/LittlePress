"""Settings for Aegis Live text, voice, and search."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
import os
from pathlib import Path
from urllib.parse import urlsplit


# How long the text agent or the DeepSeek voice desk waits for a chat reply.
CHAT_SECONDS = 30.0


@dataclass(frozen=True)
class ChatModel:
    """An OpenAI-compatible chat endpoint. Every caller (the text agent through LangChain, the
    DeepSeek voice desk and the screen generator through httpx) builds its requests from the
    fields and helpers here, and reaches the endpoint through the process's HTTP(S)_PROXY
    settings like any other provider request, so the paths cannot drift apart."""

    base_url: str
    api_key: str
    model: str
    # Optional reasoning settings sent with the request.
    extra_body: dict[str, object] = field(default_factory=dict)

    @property
    def completions_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/chat/completions"

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}

    def request_body(self, **fields: object) -> dict[str, object]:
        """A chat completions body for this model: `fields`, then this endpoint's `extra_body`."""
        if "max_tokens" in fields and urlsplit(self.base_url).hostname == "api.openai.com":
            fields["max_completion_tokens"] = fields.pop("max_tokens")
        return {"model": self.model, **fields, **self.extra_body}


def chat_models(primary: ChatModel | None, fallback: ChatModel | None) -> list[ChatModel]:
    """The models to try, in order: the primary, then the fallback."""
    return [model for model in (primary, fallback) if model is not None]


@dataclass(frozen=True)
class Settings:
    primary: ChatModel | None
    fallback: ChatModel | None
    openai_api_key: str | None
    gemini_api_key: str | None
    openai_realtime_model: str
    gemini_live_model: str
    voice_name_openai: str
    voice_name_gemini: str
    # DeepSeek voice: speech recognition and synthesis with this key, the replies from the chat
    # models above (see deepseek_voice.py). None leaves DeepSeek out of the voice choices.
    deepseek_api_key: str | None = None
    voice_name_deepseek: str = "stella"


def secret(name: str) -> str | None:
    """Read one voice/search credential from the environment or mounted secrets."""
    variable = f"{name}_API_KEY"
    if variable in os.environ:
        return os.environ[variable].strip() or None
    folder = os.environ.get("LITTLEPRESS_SECRETS_DIR", "").strip()
    if folder:
        try:
            return (Path(folder) / variable).read_text(encoding="utf-8").strip() or None
        except OSError:
            pass
    return None


def _chat_model(
    endpoint: Mapping[str, object] | None = None, *, managed: bool = False
) -> ChatModel | None:
    """The chat endpoint. When the studio manages it (`managed`), all of it comes from the
    generation service's `endpoint`: address, model, reasoning effort and key together, so a
    changed `.env` never pairs one endpoint's key with another's address."""
    if managed:
        if endpoint is None:
            return None
        reasoning = str(endpoint.get("reasoning_effort") or "").strip()
        return ChatModel(
            base_url=str(endpoint["base_url"]),
            api_key=str(endpoint.get("api_key") or ""),
            model=str(endpoint["model"]),
            extra_body={"reasoning_effort": reasoning} if reasoning else {},
        )
    base_url = os.environ.get("LITTLEPRESS_MODEL_BASE_URL", "").strip()
    model = os.environ.get("LITTLEPRESS_MODEL", "").strip()
    if not base_url or not model:
        return None
    reasoning = os.environ.get("LITTLEPRESS_MODEL_REASONING_EFFORT", "").strip()
    return ChatModel(
        base_url=base_url,
        api_key=secret("LITTLEPRESS_MODEL") or "",
        model=model,
        extra_body={"reasoning_effort": reasoning} if reasoning else {},
    )


def load_settings(
    endpoint: Mapping[str, object] | None = None, *, managed: bool = False
) -> Settings:
    """Settings from the environment; when the studio manages the chat endpoint (`managed`),
    that endpoint from `endpoint` instead (see `_chat_model`)."""
    return Settings(
        primary=_chat_model(endpoint, managed=managed),
        fallback=None,
        openai_api_key=secret("OPENAI"),
        gemini_api_key=secret("GEMINI"),
        openai_realtime_model=os.environ.get("VOICE_UI_OPENAI_MODEL", "gpt-realtime"),
        gemini_live_model=os.environ.get("VOICE_UI_GEMINI_MODEL", "gemini-3.8-live"),
        voice_name_openai=os.environ.get("VOICE_UI_OPENAI_VOICE", "marin"),
        voice_name_gemini=os.environ.get("VOICE_UI_GEMINI_VOICE", "Kore"),
        deepseek_api_key=secret("DEEPSEEK"),
        voice_name_deepseek=os.environ.get("VOICE_UI_DEEPSEEK_VOICE", "stella"),
    )
