"""Shared validation and normalization rules for Host-supplied URLs, display text, and stable IDs.

Two-layer URL architecture:
- Compiler / contract entry (``https_url``): accepts valid ASCII or Unicode domain names (as well as
  IPv4 and bracketed IPv6 hosts) under strict lowercase ``https://``, converts domain hostnames to
  lowercase ASCII/punycode (UTS #46 non-transitional) while preserving port, path, query, and
  fragment verbatim, and enforces the 63-char label, 253-char host, and ``max_len`` scalar budgets
  on the normalized output.
- Renderers (``ascii_https_url`` in Python, plus Web, Compose, and SwiftUI helpers): accept ASCII
  domain, IPv4, and bracketed IPv6 hostnames only (no IDNA logic in renderers), while still
  allowing Unicode scalars in path, query, and fragment.

Display text (``display_text``) rejects disallowed ``Cc`` control characters (all ``Cc`` except
``\\t``, ``\\n``, ``\\r``) and requires at least one visible character outside ``Z*`` whitespace,
``Cf`` Unicode Format characters (such as ``U+200B`` and ``U+FEFF``), and ``Cc`` controls, while
preserving original text verbatim.

Cross-platform conformance cases live in ``ui-foundation/surface/contracts/fixtures/renderer/host-values.json``
and are verified identically in Python, TypeScript, Kotlin (Compose), and Swift (SwiftUI).
"""

from __future__ import annotations

import ipaddress
import re
import unicodedata
from collections.abc import Iterable
from typing import Any

import idna

MAX_HTTPS_URL_LENGTH = 2048
MAX_STABLE_ID_LENGTH = 120

_ASCII_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
_IPV4_OCTET_RE = re.compile(r"^(?:0|[1-9][0-9]{0,2})$")
_ENDS_IN_NUMBER_RE = re.compile(r"^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$")
_PORT_RE = re.compile(r"^[0-9]{1,5}$")
_URI_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):")
_IMAGE_DATA = re.compile(r"^data:image/[A-Za-z0-9][A-Za-z0-9.+-]*(?:;[^,]*)?,", re.IGNORECASE)
_RASTER_LINK_DATA = re.compile(r"^data:image/(?:png|jpeg|gif|webp|avif|bmp)(?:;[^,]*)?,", re.IGNORECASE)
_FORBIDDEN_HOST_CHARS = frozenset(" \t\r\n\v\f|\\/?#@%[]<>\"'`{}^!$&()*+,;=~:")


def _is_control(code_point: int) -> bool:
    return code_point <= 0x1F or 0x7F <= code_point <= 0x9F


def _is_disallowed_display_control(code_point: int) -> bool:
    return _is_control(code_point) and code_point not in (0x09, 0x0A, 0x0D)


def _is_whitespace(code_point: int) -> bool:
    return (
        code_point
        in (
            0x09,
            0x0A,
            0x0B,
            0x0C,
            0x0D,
            0x20,
            0x85,
            0xA0,
            0x1680,
            0x2028,
            0x2029,
            0x202F,
            0x205F,
            0x3000,
            0xFEFF,
        )
        or 0x2000 <= code_point <= 0x200A
    )


def _is_format_char(ch: str) -> bool:
    return unicodedata.category(ch) == "Cf"


def _valid_ipv4(labels: list[str]) -> bool:
    return (
        len(labels) == 4
        and all(_IPV4_OCTET_RE.fullmatch(label) is not None and int(label) <= 255 for label in labels)
    )


def _valid_ipv6(host: str) -> bool:
    if not host or "%" in host:
        return False
    try:
        ipaddress.IPv6Address(host)
    except ValueError:
        return False
    return True


def _valid_port(port: str) -> bool:
    return _PORT_RE.fullmatch(port) is not None and int(port) <= 65535


def _normalize_domain_or_ipv4(host: str, *, allow_unicode: bool) -> str | None:
    if not host:
        return None
    if any(ch in _FORBIDDEN_HOST_CHARS or _is_control(ord(ch)) or _is_whitespace(ord(ch)) for ch in host):
        return None
    if allow_unicode:
        # UTS #46 label separators (ideographic / fullwidth / halfwidth full stop) map to '.'.
        host = host.replace("\u3002", ".").replace("\uff0e", ".").replace("\uff61", ".")
    has_trailing_dot = host.endswith(".")
    trimmed = host[:-1] if has_trailing_dot else host
    if not trimmed:
        return None
    labels = trimmed.split(".")
    if any(not label for label in labels):
        return None
    if _ENDS_IN_NUMBER_RE.fullmatch(labels[-1]):
        if not _valid_ipv4(labels):
            return None
        return host
    has_non_ascii = False
    for label in labels:
        if label.startswith("-") or label.endswith("-"):
            return None
        if label.isascii():
            if _ASCII_LABEL_RE.fullmatch(label) is None:
                return None
        else:
            if not allow_unicode:
                return None
            has_non_ascii = True
            for ch in label:
                if ch == "-":
                    continue
                if ch.isascii():
                    if not ch.isalnum():
                        return None
                else:
                    category = unicodedata.category(ch)
                    if not category.startswith(("L", "N", "M")):
                        return None
    if has_non_ascii:
        try:
            ascii_host = idna.encode(
                trimmed,
                uts46=True,
                transitional=False,
                std3_rules=True,
            ).decode("ascii")
        except (idna.IDNAError, UnicodeError):
            return None
        if not ascii_host or len(ascii_host) > 253:
            return None
        ascii_labels = ascii_host.split(".")
        if not ascii_labels or any(_ASCII_LABEL_RE.fullmatch(lbl) is None for lbl in ascii_labels):
            return None
        if _ENDS_IN_NUMBER_RE.fullmatch(ascii_labels[-1]):
            return None
        normalized_host = ascii_host
    else:
        ascii_labels = [label.lower() if allow_unicode else label for label in labels]
        normalized_host = ".".join(ascii_labels)
        if not (1 <= len(normalized_host) <= 253):
            return None
    if has_trailing_dot:
        normalized_host += "."
    return normalized_host


def _validate_web_url(value: Any, *, scheme: str, max_len: int | None, allow_unicode_host: bool) -> str | None:
    if not isinstance(value, str) or not value or (max_len is not None and len(value) > max_len):
        return None
    prefix = f"{scheme}://"
    if not value.startswith(prefix) or value.startswith(f"{prefix}/"):
        return None
    for ch in value:
        code_point = ord(ch)
        if _is_control(code_point) or _is_whitespace(code_point):
            return None
    rest = value[len(prefix):]
    end = len(rest)
    for sep in ("/", "?", "#"):
        idx = rest.find(sep)
        if idx != -1 and idx < end:
            end = idx
    authority = rest[:end]
    suffix = rest[end:]
    if not authority or "@" in authority or "\\" in authority:
        return None
    if authority.startswith("["):
        close = authority.find("]")
        if close == -1:
            return None
        ipv6_host = authority[1:close]
        if not _valid_ipv6(ipv6_host):
            return None
        tail = authority[close + 1 :]
        if tail:
            if not tail.startswith(":") or not _valid_port(tail[1:]):
                return None
        return value
    if "[" in authority or "]" in authority:
        return None
    colon = authority.find(":")
    if colon != -1:
        if authority.find(":", colon + 1) != -1:
            return None
        host = authority[:colon]
        port = authority[colon + 1 :]
        if not _valid_port(port):
            return None
        port_part = f":{port}"
    else:
        host = authority
        port_part = ""
    normalized_host = _normalize_domain_or_ipv4(host, allow_unicode=allow_unicode_host)
    if normalized_host is None:
        return None
    if not allow_unicode_host:
        return value
    normalized_url = f"{prefix}{normalized_host}{port_part}{suffix}"
    if max_len is not None and len(normalized_url) > max_len:
        return None
    return normalized_url


def https_url(value: Any, *, max_len: int = MAX_HTTPS_URL_LENGTH) -> str | None:
    """Validate and normalize a compiler-input ``https://`` URL, returning an ASCII-host URL or ``None``.

    Requires exact lowercase ``https://`` with a valid ASCII or Unicode domain, IPv4, or bracketed
    IPv6 host, optional numeric port ``0..65535``, no userinfo, and no whitespace or control
    characters. Converts domain hostnames to lowercase ASCII/punycode (UTS #46 non-transitional),
    preserves port, path, query, and fragment verbatim, and enforces ``max_len`` Unicode scalars on
    both the input and normalized URL. Never silently trims the input.
    """
    return _validate_web_url(value, scheme="https", max_len=max_len, allow_unicode_host=True)


def ascii_https_url(value: Any, *, max_len: int = MAX_HTTPS_URL_LENGTH) -> str | None:
    """Validate a renderer-side ``https://`` URL whose hostname must already be ASCII, else ``None``.

    Matches the Web, Compose, and SwiftUI renderer validators: accepts ASCII domain labels, IPv4,
    and bracketed IPv6 hosts only (rejects raw non-ASCII hostnames) while allowing Unicode scalars
    in path, query, and fragment.
    """
    return _validate_web_url(value, scheme="https", max_len=max_len, allow_unicode_host=False)


def _reference_scheme(value: str, max_len: int | None) -> str | None:
    match = _URI_SCHEME.match(value)
    if not match or match.end() == len(value):
        return None
    scheme = match[1].lower()
    if scheme != "data" and max_len is not None and len(value) > max_len:
        return None
    if any(_is_control(ord(char)) or _is_whitespace(ord(char)) for char in value):
        return None
    return scheme


def image_reference(value: Any, *, max_len: int | None = None) -> str | None:
    """Return a displayable image reference for the Host's loader."""
    if not isinstance(value, str):
        return None
    scheme = _reference_scheme(value, max_len)
    if scheme in ("http", "https"):
        return _validate_web_url(scheme + value[len(scheme):], scheme=scheme, max_len=max_len, allow_unicode_host=True)
    if scheme == "data" and (prefix := _IMAGE_DATA.match(value)) and prefix.end() < len(value):
        return value
    return None


def link_reference(value: Any, *, max_len: int = MAX_HTTPS_URL_LENGTH) -> str | None:
    """Return an absolute link target for Host dispatch, excluding executable documents."""
    if not isinstance(value, str):
        return None
    scheme = _reference_scheme(value, max_len)
    if scheme is None or scheme in ("javascript", "vbscript"):
        return None
    if scheme in ("http", "https"):
        return _validate_web_url(scheme + value[len(scheme):], scheme=scheme, max_len=max_len, allow_unicode_host=True)
    if scheme == "data" and not ((prefix := _RASTER_LINK_DATA.match(value)) and prefix.end() < len(value)):
        return None
    return value


def display_text(value: Any, *, max_len: int) -> str | None:
    """Return ``value`` if it is a visible string within ``max_len`` Unicode scalars, else ``None``.

    Rejects disallowed control characters (all Unicode ``Cc`` except ``\\t``, ``\\n``, ``\\r``) and
    strings with no visible character outside ASCII/Unicode ``Z*`` whitespace, Unicode ``Cf`` format
    characters (such as ``U+200B`` and ``U+FEFF``), and ``Cc`` controls. Preserves original text
    verbatim without stripping or trimming.
    """
    if not isinstance(value, str) or not value or len(value) > max_len:
        return None
    has_visible = False
    for ch in value:
        code_point = ord(ch)
        if _is_disallowed_display_control(code_point):
            return None
        if not _is_whitespace(code_point) and not _is_format_char(ch):
            has_visible = True
    return value if has_visible else None


def stable_id(value: Any, *, max_len: int = MAX_STABLE_ID_LENGTH) -> str | None:
    """Return ``value`` if it is a valid stable ID within ``max_len`` Unicode scalars, else ``None``.

    Rejects empty strings, any Unicode control character (``Cc``, including ``U+0000``, ``U+007F``,
    ``\\t``, ``\\n``, ``\\r``), and leading or trailing whitespace or ``Cf`` format characters
    (including ``U+200B``, ``U+FEFF``, and ``Z*``). Never silently trims the input.
    """
    if not isinstance(value, str) or not value or len(value) > max_len:
        return None
    if (
        _is_whitespace(ord(value[0]))
        or _is_format_char(value[0])
        or _is_whitespace(ord(value[-1]))
        or _is_format_char(value[-1])
    ):
        return None
    for ch in value:
        if _is_control(ord(ch)):
            return None
    return value


def nfc_key(value: str) -> str:
    """Canonical Unicode NFC key for deduplicating stable IDs across runtimes."""
    return unicodedata.normalize("NFC", value)


def has_duplicate_nfc_ids(ids: Iterable[str]) -> bool:
    """Return True if any two IDs collide under Unicode NFC canonical equivalence."""
    seen: set[str] = set()
    for item in ids:
        key = nfc_key(item)
        if key in seen:
            return True
        seen.add(key)
    return False
