"""A stand-in for a customer's own retrieval (RAG): text pasted on the page, searched by paragraph.

Paragraphs are scored by shared character bigrams with the question, which works for Chinese and
English alike without an embedding model. A real deployment plugs its own retrieval in here.
"""

from __future__ import annotations

from dataclasses import dataclass
import re

MAX_CHARS = 50_000
MAX_PARAGRAPH = 800
_WORD = re.compile(r"[a-z0-9]+")


@dataclass(frozen=True)
class Passage:
    number: int  # 1-based paragraph number, shown as the source
    text: str
    score: float


def paragraphs(text: str) -> list[str]:
    """Blank-line separated blocks; long blocks are cut so one passage stays readable."""
    blocks = [block.strip() for block in re.split(r"\n\s*\n", text[:MAX_CHARS]) if block.strip()]
    out: list[str] = []
    for block in blocks:
        while len(block) > MAX_PARAGRAPH:
            cut = block.rfind("\n", 0, MAX_PARAGRAPH)
            cut = cut if cut > MAX_PARAGRAPH // 2 else MAX_PARAGRAPH
            out.append(block[:cut].strip())
            block = block[cut:].strip()
        if block:
            out.append(block)
    return out


def _grams(text: str) -> set[str]:
    lowered = text.lower()
    grams = {lowered[index:index + 2] for index in range(len(lowered) - 1) if not lowered[index:index + 2].isspace()}
    grams |= set(_WORD.findall(lowered))
    return {gram for gram in grams if gram.strip() and not all(char in ".,;:!?，。；：！？、（）()[]\"'“”‘’- " for char in gram)}


def search(text: str, question: str, *, limit: int = 3) -> list[Passage]:
    """The paragraphs most related to the question, best first; empty when nothing overlaps."""
    query = _grams(question)
    if not query:
        return []
    scored = []
    for number, paragraph in enumerate(paragraphs(text), start=1):
        grams = _grams(paragraph)
        shared = len(query & grams)
        if shared:
            scored.append(Passage(number=number, text=paragraph, score=shared / (len(query) ** 0.5 * max(len(grams), 1) ** 0.25)))
    scored.sort(key=lambda passage: passage.score, reverse=True)
    return scored[:limit]


def as_text(passages: list[Passage]) -> str:
    if not passages:
        return "Nothing related was found in the local knowledge base."
    return "\n\n".join(f"[Local knowledge base, paragraph {passage.number}]\n{passage.text}" for passage in passages)
