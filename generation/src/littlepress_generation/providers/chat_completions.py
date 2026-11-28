from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any, cast
from urllib import request
from urllib.parse import urlsplit

from littlepress_generation.harness.models import GuardrailWarning, UsageRecord
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.model_client import (
    ProviderRunResult,
    ProviderTextResult,
    SurfaceAuthoringClient,
)
from littlepress_generation.providers.errors import (
    TRUNCATION_REMEDIATION,
    ProviderOutputTruncated,
    ProviderCallFailed,
    ProviderResponseFailed,
    json_body,
    provider_call,
    stream_cut_off,
)
from littlepress_generation.providers.parsing import (
    cache_write_tokens_from_details,
    cached_tokens_from_details,
    has_token_counts,
    reasoning_tokens_from_details,
)
from littlepress_generation.providers.sse import iter_sse


class ChatCompletionsSurfaceAuthoringClient(SurfaceAuthoringClient):
    """Client for OpenAI-compatible Chat Completions endpoints."""

    def __init__(
        self,
        *,
        provider: str,
        label: str,
        model: str,
        base_url: str,
        timeout_seconds: float,
        max_output_tokens: int,
        api_key: str | None = None,
        payload_extras: dict[str, Any] | None = None,
    ) -> None:
        self.provider = provider
        self.label = label
        self.model = model
        self.base_url = base_url
        self.timeout_seconds = timeout_seconds
        self.max_output_tokens = max_output_tokens
        self.limit_field = (
            "max_completion_tokens" if urlsplit(base_url).hostname == "api.openai.com"
            else "max_tokens"
        )
        self.api_key = api_key
        # Optional reasoning settings sent with each request.
        self.payload_extras = dict(payload_extras or {})

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        response_payload = self._create_text_response(developer_prompt, user_prompt)
        raw_text = self._extract_output_text(response_payload)
        return ProviderTextResult(
            text=raw_text,
            run=ProviderRunResult(
                usage=self._usage_from_response(response_payload),
                warnings=self._warnings_from_response(response_payload),
                raw_text=raw_text,
                output_truncated=_hit_ceiling(response_payload),
            ),
        )

    def stream_text(
        self, developer_prompt: str, user_prompt: str
    ) -> Iterator[str | ProviderRunResult]:
        """Stream one chat completion: content deltas, then usage and warnings."""
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": developer_prompt},
                {"role": "user", "content": user_prompt},
            ],
            self.limit_field: self.max_output_tokens,
            "stream": True,
            "stream_options": {"include_usage": True},
            **self.payload_extras,
        }
        usage = UsageRecord(provider=self.provider, model=self.model)
        warnings: list[GuardrailWarning] = []
        pieces: list[str] = []
        truncated = False
        blocked = False
        finished = False
        for _event, data in iter_sse(
            self._http_request("/chat/completions", payload),
            timeout_seconds=self.timeout_seconds,
            label=self.label,
            secret=self.api_key,
        ):
            if data == "[DONE]":
                finished = True
                break
            try:
                chunk = json.loads(data)
            except json.JSONDecodeError:
                continue
            if not isinstance(chunk, dict):
                continue
            choices = chunk.get("choices")
            if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                delta = choices[0].get("delta")
                content = delta.get("content") if isinstance(delta, dict) else None
                if isinstance(content, str) and content:
                    pieces.append(content)
                    yield content
                if _hit_ceiling(chunk):
                    truncated = True
                    warnings.extend(self._warnings_from_response(chunk))
                finish_reason = choices[0].get("finish_reason")
                if finish_reason is not None:
                    finished = True
                    blocked |= finish_reason == "content_filter"
            if isinstance(chunk.get("usage"), dict):
                usage = self._usage_from_response(chunk)
        if not finished:
            error = stream_cut_off(self.label)
            error.usage = usage
            raise error
        if blocked:
            raise ProviderResponseFailed(
                f"{self.label} filtered the response.", code="prompt_blocked", usage=usage
            )
        if not "".join(pieces).strip() and not truncated:
            raise ProviderCallFailed(
                f"{self.label} stream did not contain message content.", usage=usage
            )
        yield ProviderRunResult(
            usage=usage, warnings=warnings, raw_text="".join(pieces), output_truncated=truncated
        )

    def _create_text_response(self, developer_prompt: str, user_prompt: str) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": developer_prompt},
                {"role": "user", "content": user_prompt},
            ],
            self.limit_field: self.max_output_tokens,
            "stream": False,
            **self.payload_extras,
        }
        return self._post_json("/chat/completions", payload)

    def _http_request(self, path: str, payload: dict[str, Any]) -> request.Request:
        headers = {"Content-Type": "application/json"}
        if self.api_key is not None:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return request.Request(
            url=f"{self.base_url.rstrip('/')}{path}",
            method="POST",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
        )

    def _post_json(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        http_request = self._http_request(path, payload)
        with provider_call(self.label, self.timeout_seconds, secret=self.api_key):
            with request.urlopen(http_request, timeout=self.timeout_seconds) as response:
                decoded = json_body(response.read(), self.label)
                if not isinstance(decoded, dict):
                    raise ProviderCallFailed(f"{self.label} request did not return a JSON object.")
                return cast(dict[str, Any], decoded)

    def _extract_output_text(self, payload: dict[str, Any]) -> str:
        choices = payload.get("choices")
        if not isinstance(choices, list) or not choices:
            raise ProviderCallFailed(
                f"{self.label} payload did not contain any choices.", usage=self._usage_from_response(payload)
            )
        first_choice = choices[0]
        if not isinstance(first_choice, dict):
            raise ProviderCallFailed(
                f"{self.label} payload did not contain a choice object.", usage=self._usage_from_response(payload)
            )
        if first_choice.get("finish_reason") == "content_filter":
            raise ProviderResponseFailed(
                f"{self.label} filtered the response.", code="prompt_blocked",
                usage=self._usage_from_response(payload),
            )
        message = first_choice.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        truncated = first_choice.get("finish_reason") == "length"
        if not isinstance(content, str) or not content.strip():
            if truncated:
                # A reasoning model can burn the whole ceiling before the
                # payload starts: empty content plus finish_reason=length is
                # "no budget left", not "provider misbehaved".
                raise ProviderOutputTruncated(
                    f"{self.label} hit its output token ceiling before producing any content "
                    f"({self._reasoning_token_note(payload)}). {TRUNCATION_REMEDIATION}",
                    usage=self._usage_from_response(payload),
                )
            raise ProviderCallFailed(
                f"{self.label} payload did not contain message content.", usage=self._usage_from_response(payload)
            )
        # A `length` finish with usable content is not fatal - the document may
        # have completed just before the cut. It stays a trace warning
        # (`provider_finish_reason`); the parsers raise ProviderOutputTruncated
        # only when the text really cannot be read.
        return content.strip()

    def _reasoning_token_note(self, payload: dict[str, Any]) -> str:
        """Name the token split so the operator can size the ceiling."""

        usage = payload.get("usage")
        if not isinstance(usage, dict):
            return "no usage reported"
        completion = usage.get("completion_tokens")
        reasoning = reasoning_tokens_from_details(usage.get("completion_tokens_details"))
        if reasoning is not None and isinstance(completion, int):
            return f"{reasoning} of {completion} output tokens went to reasoning"
        if isinstance(completion, int):
            return f"{completion} output tokens used"
        return "no usage reported"

    def _usage_from_response(self, payload: dict[str, Any]) -> UsageRecord:
        usage = payload.get("usage")
        if not isinstance(usage, dict):
            return UsageRecord(provider=self.provider, model=self.model)
        input_tokens = int(usage.get("prompt_tokens") or 0)
        output_tokens = int(usage.get("completion_tokens") or 0)
        details = usage.get("prompt_tokens_details")
        cached_input_tokens = cached_tokens_from_details(details)
        cache_write_input_tokens = cache_write_tokens_from_details(details)
        return UsageRecord(
            provider=self.provider,
            model=self.model,
            reported=has_token_counts(usage, "prompt_tokens", "completion_tokens"),
            input_tokens=input_tokens,
            cached_input_tokens=cached_input_tokens,
            cache_write_input_tokens=cache_write_input_tokens,
            # completion_tokens already includes the reasoning; it is recorded apart, not added.
            output_tokens=output_tokens,
            reasoning_tokens=reasoning_tokens_from_details(usage.get("completion_tokens_details")),
            estimated_cost_usd=estimate_cost_usd(
                self.model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                cached_input_tokens=cached_input_tokens,
                cache_write_input_tokens=cache_write_input_tokens,
            ),
        )

    def _warnings_from_response(self, payload: dict[str, Any]) -> list[GuardrailWarning]:
        warnings: list[GuardrailWarning] = []
        choices = payload.get("choices")
        if not isinstance(choices, list) or not choices:
            return warnings
        first_choice = choices[0]
        if not isinstance(first_choice, dict):
            return warnings
        if first_choice.get("finish_reason") == "length":
            warnings.append(
                GuardrailWarning(
                    code="provider_finish_reason",
                    message="Provider finish reason was 'length'; the response reached the output token limit.",
                    severity="warning",
                )
            )
        return warnings


def _hit_ceiling(payload: dict[str, Any]) -> bool:
    """``finish_reason: length``: the response stopped at ``max_tokens``."""

    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return False
    return choices[0].get("finish_reason") == "length"
