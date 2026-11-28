from __future__ import annotations

import json
import re

from littlepress_generation.providers.errors import (
    TIMEOUT_REMEDIATION,
    TRUNCATION_REMEDIATION,
    ProviderOutputTruncated,
    ProviderTimeout,
)


# Error types live in `errors`; re-exported here because every parser raises
# them and callers have long imported them from this module.
__all__ = [
    "ProviderOutputTruncated",
    "ProviderTimeout",
    "TRUNCATION_REMEDIATION",
    "TIMEOUT_REMEDIATION",
    "strip_code_fences",
    "extract_json_object",
    "extract_surface_xml",
    "extract_widget_lpml",
]


def _token_detail(details: object, key: str) -> int:
    """Read one token count out of an OpenAI-shaped token-details object.

    Anything missing or malformed reads as 0, which is deliberately indistinguishable
    from a genuine zero -- a provider that reports nothing must never look like a hit.
    """

    if not isinstance(details, dict):
        return 0
    value = details.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return max(0, value)


def cached_tokens_from_details(details: object) -> int:
    """Tokens served from a cached prefix.

    The Responses API reports ``input_tokens_details`` and Chat Completions reports
    ``prompt_tokens_details``; both carry ``cached_tokens``.
    """

    return _token_detail(details, "cached_tokens")


def cache_write_tokens_from_details(details: object) -> int:
    """Tokens written into the cache, which some models bill above the input rate.

    OpenAI charges 1.25x the uncached input rate for these on GPT-5.6 and later, so
    ignoring them under-reports the bill on every cache-cold call.
    """

    return _token_detail(details, "cache_write_tokens")


def has_token_counts(container: object, *keys: str) -> bool:
    """Whether every one of ``keys`` is a reported count (an int, zero included)."""

    return all(optional_token_count(container, key) is not None for key in keys)


def optional_token_count(container: object, key: str) -> int | None:
    """Read a token count that may be absent, keeping "not reported" apart from 0.

    Unlike the cache fields above, a missing reasoning count must stay visible as
    missing: whether a provider reported zero thinking or nothing at all is exactly
    what an operator checks after turning thinking off.
    """

    if not isinstance(container, dict):
        return None
    value = container.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return max(0, value)


def reasoning_tokens_from_details(details: object) -> int | None:
    """Output tokens spent on reasoning, or None when the provider sent no count.

    The Responses API reports ``output_tokens_details`` and Chat Completions reports
    ``completion_tokens_details``; both carry ``reasoning_tokens``, already counted in
    the output total.
    """

    return optional_token_count(details, "reasoning_tokens")


def strip_code_fences(text: str) -> str:
    clean = text.strip()
    if clean.startswith("```") and clean.endswith("```"):
        lines = clean.splitlines()
        if len(lines) >= 3:
            return "\n".join(lines[1:-1]).strip()
    return clean


def _extract_first_balanced_json_object_text(text: str) -> str | None:
    start_index = text.find("{")
    if start_index == -1:
        return None

    depth = 0
    in_string = False
    escaped = False

    for index in range(start_index, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
                continue
            if char == "\\":
                escaped = True
                continue
            if char == '"':
                in_string = False
            continue

        if char == '"':
            in_string = True
            continue
        if char == "{":
            depth += 1
            continue
        if char == "}":
            depth -= 1
            if depth == 0:
                return text[start_index : index + 1]

    return None


def _preview_text(text: str, limit: int = 160) -> str:
    collapsed = " ".join(text.split())
    if not collapsed:
        return "<empty>"
    if len(collapsed) <= limit:
        return collapsed
    return f"{collapsed[: limit - 1]}..."


def extract_json_object(text: str) -> dict[str, object]:
    clean = strip_code_fences(text)
    try:
        loaded = json.loads(clean)
    except json.JSONDecodeError:
        extracted = _extract_first_balanced_json_object_text(clean)
        if extracted is None:
            raise ProviderOutputTruncated(
                "Provider did not return a JSON object — the output is likely truncated "
                "(reasoning models can spend most of the token ceiling thinking; raise the "
                "provider's max output tokens and, for local servers, the loaded context length). "
                f"Preview: {_preview_text(clean)}"
            ) from None
        loaded = json.loads(extracted)
    if not isinstance(loaded, dict):
        raise ValueError(f"Provider returned JSON, but it was not an object. Preview: {_preview_text(clean)}")
    return loaded


def extract_surface_xml(text: str) -> str:
    clean = strip_code_fences(text)
    match = re.search(r"<surface[\s\S]*</surface>", clean)
    if match is None:
        # An opened-but-unclosed <surface> is the truncation signature; no
        # opening tag at all is a model that answered with something else.
        error_class = ProviderOutputTruncated if "<surface" in clean else ValueError
        raise error_class(
            f"Provider did not return a <surface>...</surface> LPML document. Preview: {_preview_text(clean)}"
        )
    return match.group(0).strip()


def extract_widget_lpml(text: str) -> str:
    """The Widget LPML a model answers with: one <ui-surface> element, fences around it dropped."""
    clean = strip_code_fences(text)
    match = re.search(r"<ui-surface[\s\S]*</ui-surface>", clean)
    if match is None:
        # Same rule as extract_surface_xml: an opened but unclosed root is truncation; no
        # root at all is a model that answered with something else.
        error_class = ProviderOutputTruncated if "<ui-surface" in clean else ValueError
        raise error_class(
            "Provider did not return one <ui-surface>...</ui-surface> Widget LPML element. "
            f"Preview: {_preview_text(clean)}"
        )
    return match.group(0).strip()
