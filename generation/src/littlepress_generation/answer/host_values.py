"""Shared validation helpers for Host-supplied URLs, display text, and stable IDs.

Re-exports the canonical foundation validators so every LP-MDX compiler tag shares one
implementation with `AnswerCompileRequest` contracts.
"""

from __future__ import annotations

from littlepress_foundation.contracts.host_values import (
    MAX_HTTPS_URL_LENGTH,
    MAX_STABLE_ID_LENGTH,
    ascii_https_url,
    display_text,
    has_duplicate_nfc_ids,
    https_url,
    image_reference,
    link_reference,
    nfc_key,
    stable_id,
)

__all__ = [
    "MAX_HTTPS_URL_LENGTH",
    "MAX_STABLE_ID_LENGTH",
    "ascii_https_url",
    "display_text",
    "has_duplicate_nfc_ids",
    "https_url",
    "image_reference",
    "link_reference",
    "nfc_key",
    "stable_id",
]
