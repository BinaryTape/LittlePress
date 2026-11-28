"""The offline answer: what the deterministic provider returns instead of a model call.

It returns the same markup a model would, so the offline path runs every check, reads the
data and compiles exactly as a model answer does, and tests and checks never need a model
(design section 10.6).

- For a hand-written sample request (``offline_samples/<name>/request.json``) it returns
  that sample's body (``answer.xml``), written by hand against the request's data.
- For any other input it builds a fixed draft from the data: the Host's own answer, if any,
  and a sentence saying no model read the data; the first group of numbers it finds as headline
  values; the first list of records with a name and numbers as a table. It reads values by
  pointer like a model must, and it never writes a number into text, draws no conclusion
  and states no issue: nothing here reads meaning.
"""

from __future__ import annotations

from collections.abc import Iterator
from functools import cache
from pathlib import Path
from typing import Any
from xml.sax.saxutils import quoteattr

from .models import MAX_COMPARISON_COLUMNS, MAX_COMPARISON_ROWS, ReportRequest
from .projection import binding_pointer

_SAMPLES = Path(__file__).resolve().with_name("offline_samples")
# Headline values the draft shows at most, so it stays a glance.
MAX_DRAFT_ITEMS = 6


@cache
def _sample_answers() -> tuple[tuple[str, ReportRequest, str], ...]:
    answers = []
    for folder in sorted(path for path in _SAMPLES.iterdir() if path.is_dir()):
        request = ReportRequest.model_validate_json((folder / "request.json").read_bytes())
        answer = (folder / "answer.xml").read_text(encoding="utf-8")
        answers.append((folder.name, request, answer))
    return tuple(answers)


def offline_sample_request(sample_id: str) -> ReportRequest:
    """The request an offline sample answers, for tests and dry runs."""
    for name, request, _answer in _sample_answers():
        if name == sample_id:
            return request.model_copy(deep=True)
    raise KeyError(f"No offline report sample {sample_id!r}.")


_WORDS = {
    "en": {
        "title": "Offline draft: {question}",
        "answer": "Answer",
        "no_model": (
            "No model read the data for this draft, so it draws no conclusion and says nothing about "
            "causes. The sections below show values from the data as the Host sent them."
        ),
        "measures": "Key values",
        "comparison": "Records",
        "first_rows": "The first {count} of {total} records.",
    },
    "zh": {
        "title": "离线草稿：{question}",
        "answer": "回答",
        "no_model": "这份草稿没有经过模型读取数据，所以不下结论，也不说明原因。下面各节按 Host 提供的原样列出数据里的值。",
        "measures": "关键数值",
        "comparison": "记录",
        "first_rows": "共 {total} 条记录，这里列出前 {count} 条。",
    },
}


def _words(locale: str) -> dict[str, str]:
    return _WORDS["zh" if locale.lower().startswith("zh") else "en"]


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _escape(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _walk(value: Any, pointer: str = "", in_records: bool = False) -> Iterator[tuple[str, Any, bool]]:
    """Every value in the data with its pointer, depth first, in the Host's order.

    The flag says whether the value is one record of a list of records (two or more
    objects), whose numbers belong in a table rather than among the headline values.
    """
    yield pointer, value, in_records
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _walk(item, f"{pointer}/{_escape(str(key))}", False)
    elif isinstance(value, list):
        records = len(value) >= 2 and all(isinstance(item, dict) for item in value)
        for index, item in enumerate(value):
            yield from _walk(item, f"{pointer}/{index}", records)


def _readable(name: str) -> str:
    """A field name as words: ``sales_last_week`` reads "sales last week"."""
    return name.replace("_", " ").replace("-", " ").strip() or name


def _headline(data: Any) -> tuple[str, list[str]] | None:
    """The first object holding numbers that is not one record of a list: pointer and fields."""
    for pointer, value, in_records in _walk(data):
        if in_records:
            continue
        if isinstance(value, dict):
            numbers = [key for key, item in value.items() if _number(item)]
            if numbers:
                return pointer, numbers[:MAX_DRAFT_ITEMS]
    return None


def _records(data: Any) -> tuple[str, str, list[str], int] | None:
    """The first list of records with a text field naming each and some number fields."""
    for pointer, value, _in_records in _walk(data):
        if not (isinstance(value, list) and len(value) >= 2 and all(isinstance(row, dict) for row in value)):
            continue
        keys = [key for key in value[0]]
        names = [
            key
            for key in keys
            if all(isinstance(row.get(key), str) and row.get(key) for row in value)
            and len({row.get(key) for row in value}) == len(value)
        ]
        numbers = [key for key in keys if all(_number(row.get(key)) or row.get(key) is None for row in value) and any(_number(row.get(key)) for row in value)]
        if names and numbers:
            readable = [name for name in names if name != "id" and not name.endswith(("_id", "Id"))]
            return pointer, (readable or names)[0], numbers[:MAX_COMPARISON_COLUMNS], len(value)
    return None


def _template(request: ReportRequest) -> str:
    words = _words(request.locale)
    attr = quoteattr
    title = words["title"].format(question=request.question.strip())[:200]
    markup = [f"<ui-surface title={attr(title)}>"]
    markup.append('<ui-column gap="sm">')
    markup.append(f'<ui-title id="answer" value={attr(words["answer"])} role="title" />')
    # The Host's own words come first, so the chat answer is the answer, unchanged: with no
    # model there is nothing to complete or check it with. LPML has no way to write a
    # literal "{$/...}" as a whole value, so an answer that is exactly one is left out
    # rather than read as a binding.
    if request.answer is not None and binding_pointer(request.answer) is None:
        markup.append(f"<ui-text value={attr(request.answer.strip())} />")
    markup.append(f"<ui-text value={attr(words['no_model'])} />")
    markup.append("</ui-column>")

    headline = _headline(request.data)
    if headline is not None:
        pointer, fields = headline
        markup.append('<ui-column gap="sm">')
        markup.append(f'<ui-title id="key-values" value={attr(words["measures"])} role="title" />')
        markup.append("<ui-metric-group>")
        for name in fields:
            markup.append(f"<data-item label={attr(_readable(name))} path={attr(pointer + '/' + _escape(name))} />")
        markup.append("</ui-metric-group>")
        markup.append("</ui-column>")

    records = _records(request.data)
    if records is not None:
        pointer, label, fields, total = records
        markup.append('<ui-column gap="sm">')
        markup.append(f'<ui-title id="records" value={attr(words["comparison"])} role="title" />')
        caption = ""
        if total > MAX_COMPARISON_ROWS:
            caption = f" caption={attr(words['first_rows'].format(count=MAX_COMPARISON_ROWS, total=total))}"
        markup.append(f"<ui-comparison source={attr('{$' + pointer + '}')} label-path={attr(label)}{caption}>")
        for name in fields:
            markup.append(f"<data-field path={attr(name)} label={attr(_readable(name))} />")
        if total > MAX_COMPARISON_ROWS:
            markup.append(f'<data-limit count="{MAX_COMPARISON_ROWS}" />')
        markup.append("</ui-comparison>")
        markup.append("</ui-column>")
    markup.append("</ui-surface>")
    return "\n".join(markup)


def offline_answer(request: ReportRequest) -> tuple[str, str]:
    """The raw answer text and a note saying which offline answer it is."""
    for name, sample, answer in _sample_answers():
        if sample == request:
            return answer, (
                f"Offline answer for the {name} sample: body markup written by hand against "
                "this request's data. No model was called."
            )
    return _template(request), (
        "Offline template: the Host's answer or a note that no model read the data, then "
        "headline values and records read from the data. No model was called."
    )


__all__ = ["offline_answer", "offline_sample_request"]
