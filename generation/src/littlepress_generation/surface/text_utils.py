from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import re


def slugify(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    if normalized:
        return normalized
    digest = hashlib.sha1(value.encode("utf-8")).hexdigest()[:8]
    return f"content-{digest}"


def contains_cjk(value: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", value))


def detect_language(text: str) -> str:
    return "zh-Hans" if contains_cjk(text) else "en"


def split_sentences(text: str) -> list[str]:
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return []
    parts = re.split(r"(?<=[。！？])\s*|(?<=[.!?])\s+|(?<=[；;])\s*", clean)
    return [part.strip() for part in parts if part.strip()]


def split_paragraphs(text: str) -> list[str]:
    paragraphs = [part.strip() for part in re.split(r"\n\s*\n", text) if part.strip()]
    if paragraphs:
        return paragraphs
    sentences = split_sentences(text)
    if not sentences:
        return []
    chunks: list[str] = []
    for index in range(0, len(sentences), 3):
        chunks.append(" ".join(sentences[index : index + 3]).strip())
    return chunks


def split_clauses(text: str, language: str) -> list[str]:
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return []
    if language == "zh-Hans":
        parts = re.split(r"[，；：。！？]", clean)
    else:
        parts = re.split(r"[:;,.!?]|\s+--\s+|\s+-\s+", clean)
    return [part.strip() for part in parts if part.strip()]


def first_non_empty(items: list[str], fallback: str) -> str:
    for item in items:
        if item.strip():
            return item.strip()
    return fallback


def truncate(text: str, limit: int) -> str:
    clean = re.sub(r"\s+", " ", text).strip()
    if len(clean) <= limit:
        return clean
    return f"{clean[: limit - 1].rstrip()}…"


def iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
