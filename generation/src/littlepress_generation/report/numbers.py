"""Number matching: which numbers in a report's text equal which data values.

``score_report`` in the Playground benchmark uses these to tell whether a key value from
the answer key appears in a report, and ``narrative.py`` uses ``token_matches`` for ranking
claims. Generation does not list or fail on numbers the input does not account for: it
was decided on 2026-09-21 that reports are checked by answer key and by a person, and
the 2026-09-25 benchmark showed such a list flags mostly date fragments and small counts.

A text number matches a value when they are the same number: "8.0" matches 8 and "12,000"
matches 12000, but "6%" does not match 6.3, because re-rounding is working a number out.
The sign is ignored because words carry direction ("fell 20.0%").
"""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any


# A number with optional sign, thousands separators and decimals, not glued to a letter
# (so "Q2" or "S40" are identifiers, not numbers). CJK text around a number is fine.
_NUMBER = re.compile(r"(?<![A-Za-z0-9_.])[+\-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?")
# Attributes whose literal text a reader sees, as the compiled components name them.
_READER_KEYS = ("text", "title", "summary", "caption", "heading", "label")


def number_tokens(text: str) -> list[str]:
    return _NUMBER.findall(text)


def parse_token(token: str) -> tuple[Decimal, int]:
    """The absolute value of a number token and how many decimals it shows."""
    digits = token.lstrip("+-−").replace(",", "")
    decimals = len(digits.split(".", 1)[1]) if "." in digits else 0
    return Decimal(digits), decimals


def _as_decimal(value: Any) -> Decimal | None:
    if isinstance(value, Decimal):
        return abs(value)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        return abs(Decimal(str(value)))
    except InvalidOperation:
        return None


def token_matches(token: str, value: Any) -> bool:
    """Whether ``token`` is ``value`` written out, ignoring sign, separators and trailing zeros."""
    number = _as_decimal(value)
    if number is None:
        return False
    return number == parse_token(token)[0]


def body_texts(messages: list[dict[str, Any]]) -> list[str]:
    """The literal text a reader sees in a compiled body, in component order."""
    texts: list[str] = []
    for message in messages:
        for operation in ("createSurface", "updateComponents"):
            body = message.get(operation)
            if not isinstance(body, dict):
                continue
            for component in body.get("components") or []:
                if not isinstance(component, dict):
                    continue
                for key in _READER_KEYS:
                    value = component.get(key)
                    if isinstance(value, str):
                        texts.append(value)
                labels = component.get("seriesLabels")
                if isinstance(labels, list):
                    texts.extend(label for label in labels if isinstance(label, str))
    return texts


__all__ = [
    "body_texts",
    "number_tokens",
    "parse_token",
    "token_matches",
]
