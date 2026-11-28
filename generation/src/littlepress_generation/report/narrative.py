"""Checks on what a report's words say: ranking claims and internal words (design 10.4).

Both read the literal text a reader sees in the body (sentences, captions, headings, chart
titles and labels) plus the report title, and every finding is a repairable error that
names the section and quotes the text. Text the model wrote inside a tag has already been
read as that tag's value (``normalize.py``), so it is checked like any other sentence.

Ranking claims. A benchmark report said SunCoast had the highest declared value and
copied SunCoast's number correctly, but Angeles had the highest. So when one clause (a
sentence cut at commas outside brackets) uses a superlative such as "highest", "most",
"fastest", 最高 or 第一, names exactly one row a table or chart compares, and gives a number
that is that row's value in exactly one of the number fields it shows, the row must be the
highest in that field among all the rows the component compares (before any limit cut them
to the first N)
(the lowest for "lowest", "least", 最低 ...; either end for "fastest" and "slowest", whose
direction depends on the measure). A negative value may be "the largest" drop. The check
stays quiet whenever the claim could mean something else: "top 3" or 最多的三家, second
place, a negation, a scope ("among", 除 ... 之外, 其中), or a number that fits two columns.

A residual catch-all row ("Others", 其他) is not compared against: it holds whatever the
named rows leave out, so it is not one business a reader could rank. In the 2026-10-02
paid run, "Marketing Services grew fastest at 22%" was true of the businesses but failed
against Tencent's "Others" at 37%. Only a short list of exact labels counts (see
``_RESIDUAL_LABEL``); a named remainder such as "Rest of World" is a real region and stays
in. A claim about the residual row itself is still checked against every row.

Internal words. Readers must not see ``null``, field names from the data, source ids or
raw status codes. Identifier-shaped names (``errorRatePct``, ``nav_bridge``, a source id
with a hyphen) are flagged in any language. Plain English words (``scope``, ``submitted``)
are flagged only in a report written in another language, where an English word can only
have leaked from the data; in an English report they may be ordinary words. A word that
also appears in the question, the Host's answer or instructions, a source label or a row
name the report shows is never flagged, and neither is a word from a text value of the
data, unless it is camelCase or snake_case: such a word in a text value is usually a field
name quoted in a formula, so it is flagged unless one of the first places has it.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
import re
import xml.etree.ElementTree as ET
from typing import Any, Literal

from .models import ReportRequest
from .numbers import number_tokens, token_matches
from .projection import CheckTable, binding_pointer, label_text, not_provided

# Attributes whose literal value a reader sees.
READER_ATTRIBUTES = (
    "value",
    "label",
    "heading",
    "caption",
    "title",
    "summary",
    "series-labels",
    "unit",
    "alt",
)


def reader_texts(root: ET.Element, title: str, section_ids: list[str]) -> list[tuple[str, str]]:
    """(where, text) for the report title and every literal text in the body."""
    texts = [("report title", title)]
    for index, column in enumerate(root):
        where = f"section {section_ids[index]!r}" if index < len(section_ids) else f"section {index + 1}"
        for element in column.iter():
            for name in READER_ATTRIBUTES:
                value = element.get(name)
                if value and binding_pointer(value) is None:
                    texts.append((where, value))
    return texts


# --- Ranking claims --------------------------------------------------------------------

Direction = Literal["high", "low", "either"]

_SUPERLATIVES: tuple[tuple[Direction, re.Pattern[str]], ...] = (
    (
        "high",
        re.compile(
            r"\b(?:highest|most|largest|biggest|greatest|top)\b|"
            r"\b(?:ranks?|ranked|came|comes) first\b|\bfirst place\b|最高|最多|最大|第一"
        ),
    ),
    ("low", re.compile(r"\b(?:lowest|least|smallest|fewest)\b|最低|最少|最小")),
    ("either", re.compile(r"\b(?:fastest|slowest|quickest)\b|最快|最慢")),
)
# A clause with any of these is about something other than "this row is first".
_CLAUSE_GUARDS = re.compile(
    r"\bat (?:most|least)\b|\bmost (?:of|recent|likely)\b|最[多少]\s*\d|"  # "at most"
    r"第一(?:季|次|周|个|天|批|轮|期|阶段|步)|"  # "the first quarter", not a rank
    r"\btop[\s-]*(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\b|"
    r"\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:highest|largest|biggest|"
    r"most|lowest|smallest|least|fewest|fastest|slowest)\b|"
    r"前\s*[一二两三四五六七八九十\d]+|[一二两三四五六七八九十\d]+\s*[个家项类名位条支只]|"
    r"\b(?:second|third|fourth|fifth|runner-up|next)\b|第[二三四五六七八九十]|次[高多低少大小]|仅次于|其次|"
    r"\bnot\b|n't\b|\bnever\b|不是|并非|并不|不再|未能|没有",
    # A sentence may open with any of these words: "Among ...", "Not the most ...".
    re.IGNORECASE,
)
_SENTENCE_GUARDS = re.compile(
    r"\bamong\b|\bexcept\b|\bexcluding\b|\bother than\b|除|之外|以外|其余|其中|当中|在[^，,。；;]*中",
    re.IGNORECASE,
)
_SENTENCE_END = re.compile(r"[。；;！？!?\n]|\.(?=\s|$)")
_OPEN = "(（[【"
_CLOSE = ")）]】"


def _clauses(text: str) -> list[str]:
    """Sentences cut at commas that are not inside brackets."""
    clauses: list[str] = []
    for sentence in _SENTENCE_END.split(text):
        depth = 0
        current = ""
        for index, char in enumerate(sentence):
            if char in _OPEN:
                depth += 1
            elif char in _CLOSE:
                depth = max(0, depth - 1)
            # "6,600,000" is one number, not two clauses.
            grouping = char == "," and sentence[index + 1 : index + 2].isdigit() and current[-1:].isdigit()
            if char in "，," and depth == 0 and not grouping:
                clauses.append(current)
                current = ""
                continue
            current += char
        clauses.append(current)
    return [clause.strip() for clause in clauses if clause.strip()]


def _sentences(text: str) -> list[str]:
    return [sentence for sentence in _SENTENCE_END.split(text) if sentence.strip()]


@dataclass(frozen=True)
class _Column:
    name: str
    type: str
    unit: str | None = None
    description: str | None = None


class _Table:
    """The rows one component compares, in the shape the ranking check reads."""

    def __init__(self, table: CheckTable) -> None:
        self.name = table.name
        self.rows: list[dict[str, Any]] = [
            {
                "label": None if row.get(table.label) is None else label_text(row.get(table.label)),
                **{path: row.get(path) for path in table.numbers},
            }
            for row in table.rows
        ]
        self.columns = [_Column("label", "string"), *(_Column(path, "number") for path in table.numbers)]

    def column(self, name: str) -> _Column | None:
        return next((column for column in self.columns if column.name == name), None)


@dataclass(frozen=True)
class _Name:
    text: str
    row: int
    column: str
    fold_case: bool


_ASCII_EDGE = re.compile(r"[A-Za-z0-9]")
_LOWER_CODE = re.compile(r"^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$")
_SHORT_OR_NUMBER = re.compile(r"^[A-Za-z]{0,2}\d*$")


def _usable(name: str) -> bool:
    if not name or _SHORT_OR_NUMBER.match(name):
        return False
    if all(ord(char) < 128 for char in name):
        return len(name) >= 3
    return len(name) >= 2


def _row_names(dataset: _Table) -> list[_Name]:
    """Texts that name exactly one row: its string cells, a lower-case id read with any
    case ("suncoast" names SunCoast), and the first word of a long name."""
    found: list[_Name] = []
    for column in dataset.columns:
        if column.type != "string":
            continue
        for index, row in enumerate(dataset.rows):
            value = row.get(column.name)
            if not isinstance(value, str):
                continue
            value = value.strip()
            found.append(_Name(value, index, column.name, False))
            if _LOWER_CODE.match(value):
                found.append(_Name(re.sub(r"[-_]", " ", value), index, column.name, True))
                found.append(_Name(value, index, column.name, True))
            first = re.match(r"[A-Za-z][A-Za-z0-9]*", value)
            if first and first.group(0) != value and len(first.group(0)) >= 4:
                found.append(_Name(first.group(0), index, column.name, False))
    rows_by_text: dict[str, set[int]] = {}
    for name in found:
        rows_by_text.setdefault(name.text.casefold(), set()).add(name.row)
    unique: dict[tuple[str, bool], _Name] = {}
    for name in found:
        if _usable(name.text) and len(rows_by_text[name.text.casefold()]) == 1:
            unique.setdefault((name.text, name.fold_case), name)
    # Longest first, so a full name is found before its first word.
    return sorted(unique.values(), key=lambda name: -len(name.text))


def _find(name: _Name, text: str) -> list[tuple[int, int]]:
    pattern = re.escape(name.text)
    if _ASCII_EDGE.match(name.text[0]):
        pattern = r"(?<![A-Za-z0-9])" + pattern
    if _ASCII_EDGE.match(name.text[-1]):
        pattern += r"(?![A-Za-z0-9])"
    flags = re.IGNORECASE if name.fold_case else 0
    return [match.span() for match in re.finditer(pattern, text, flags)]


def _display_column(dataset: _Table, fallback: str) -> str:
    """A text column that names each row once in words, else the one that named the row."""
    for column in dataset.columns:
        values = [row.get(column.name) for row in dataset.rows]
        if (
            column.type == "string"
            and all(isinstance(value, str) for value in values)
            and len(set(values)) == len(values)
            and not all(_LOWER_CODE.match(str(value)) for value in values)
        ):
            return column.name
    return fallback


# A row label that only means "everything else": exactly one of these words, in any case,
# optionally followed by a qualifier in brackets ("Others (incl. cloud)", 其他（含云服务）).
# Kept short on purpose: a label that names what it holds ("Rest of World", "Other
# Americas", 其他地区) is a real row and is compared like any other.
_RESIDUAL_LABEL = re.compile(
    r"(?:其他|其它|其余|others?|all\s+others?)\s*(?:[(（][^()（）]*[)）])?",
    re.IGNORECASE,
)


def _residual(label: Any) -> bool:
    return isinstance(label, str) and _RESIDUAL_LABEL.fullmatch(label.strip()) is not None


def _extremes(values: list[tuple[int, float]]) -> tuple[set[int], set[int], set[int]]:
    """Rows at the top, at the bottom, and closest to zero on their own side."""
    top = max(value for _row, value in values)
    bottom = min(value for _row, value in values)
    near: set[int] = set()
    for positive in (True, False):
        same = [(row, value) for row, value in values if (value > 0 if positive else value < 0)]
        if same:
            closest = min(abs(value) for _row, value in same)
            near |= {row for row, value in same if abs(value) == closest}
    return (
        {row for row, value in values if value == top},
        {row for row, value in values if value == bottom},
        near,
    )


def _ranking_error(
    where: str,
    clause: str,
    direction: Direction,
    dataset: _Table,
    name: _Name,
    written: str,
    column: str,
) -> str | None:
    shown_by = _display_column(dataset, name.column)
    # Residual rows are left out, except the named row itself: "Others grew fastest" is
    # still checked against every row.
    values = [
        (index, float(row[column]))
        for index, row in enumerate(dataset.rows)
        if isinstance(row.get(column), (int, float))
        and not isinstance(row.get(column), bool)
        and (index == name.row or not _residual(row.get(shown_by)))
    ]
    if len(values) < 2:
        return None
    top, bottom, near = _extremes(values)
    value = float(dataset.rows[name.row][column])
    high_ok = name.row in top or (value < 0 and name.row in bottom)
    low_ok = name.row in bottom or name.row in near
    ok = {"high": high_ok, "low": low_ok, "either": high_ok or low_ok}[direction]
    if ok:
        return None
    # The message names the row the sentence names and the field, never a value from the
    # data: the model has the data to find the right row, and an error is logged.
    if direction == "either":
        truth = f"is neither the highest nor the lowest {column!r} in {dataset.name}"
    else:
        end = "highest" if direction == "high" else "lowest"
        truth = f"is not the {end} {column!r} in {dataset.name}; another row is"
    return (
        f'{where}: "{clause}" ranks {written} first, but it {truth}. Name the row that really '
        "ranks first by that field, or say which measure the ranking uses; put it next to a "
        "table or chart sorted by that field."
    )


def ranking_errors(texts: list[tuple[str, str]], tables: list[CheckTable]) -> list[str]:
    """Superlative claims about one row that the row's own field contradicts."""
    compared = [_Table(table) for table in tables]
    names = {id(table): _row_names(table) for table in compared}
    errors: list[str] = []
    for where, text in texts:
        for sentence in _sentences(text):
            if _SENTENCE_GUARDS.search(sentence):
                continue
            for clause in _clauses(sentence):
                directions = {
                    direction for direction, pattern in _SUPERLATIVES if pattern.search(clause)
                }
                if len(directions) != 1 or _CLAUSE_GUARDS.search(clause):
                    continue
                direction = directions.pop()
                for table in compared:
                    error = _dataset_claim(where, clause, direction, table, names[id(table)])
                    if error is not None and error not in errors:
                        errors.append(error)
    return errors


def _dataset_claim(
    where: str,
    clause: str,
    direction: Direction,
    dataset: _Table,
    names: list[_Name],
) -> str | None:
    rest = clause
    named: dict[int, tuple[_Name, str]] = {}
    for name in names:
        spans = _find(name, rest)
        if not spans:
            continue
        named.setdefault(name.row, (name, rest[spans[0][0] : spans[0][1]]))
        for start, end in spans:
            rest = rest[:start] + " " * (end - start) + rest[end:]
    if len(named) != 1:
        return None
    [(row_index, (name, written))] = named.items()
    row = dataset.rows[row_index]
    numbers = [column.name for column in dataset.columns if column.type == "number"]
    matched = {
        column
        for token in number_tokens(rest)
        for column in numbers
        if row.get(column) is not None and token_matches(token, row[column])
    }
    if len(matched) != 1:
        return None
    return _ranking_error(where, clause, direction, dataset, name, written, matched.pop())


# --- Internal words --------------------------------------------------------------------

_ASCII_WORD = re.compile(r"[A-Za-z][A-Za-z0-9_\-]*")
_IDENTIFIER = re.compile(r"_|[a-z][A-Z]|[A-Za-z]\d|-")
# The shapes field names take; a hyphenated slug or a code with digits is more often a name.
_FIELD_SHAPED = re.compile(r"_|[a-z][A-Z]")
_CODE = re.compile(r"^[a-z][a-z0-9_\-]*$")
_NULL = re.compile(r"(?<![A-Za-z0-9_])null(?![A-Za-z0-9_])", re.IGNORECASE)
_NOT_PROVIDED = re.compile(r"\bnot provided\b", re.IGNORECASE)


def _words(text: str) -> set[str]:
    return set(_ASCII_WORD.findall(text))


def _objects(value: Any, budget: list[int]) -> list[dict[str, Any]]:
    """Every object in the data, depth first, until the budget runs out."""
    found: list[dict[str, Any]] = []
    stack = [value]
    while stack and budget[0] > 0:
        item = stack.pop()
        if isinstance(item, dict):
            budget[0] -= 1
            found.append(item)
            stack.extend(reversed(list(item.values())))
        elif isinstance(item, list):
            stack.extend(reversed(item))
    return found


def _code_fields(data: Any) -> dict[str, set[str]]:
    """Fields whose values in a list of objects are repeated lower-case codes, such as a status."""
    codes: dict[str, set[str]] = {}
    lists: list[list[Any]] = []
    stack = [data]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            stack.extend(item.values())
        elif isinstance(item, list):
            if item and all(isinstance(row, dict) for row in item):
                lists.append(item)
            stack.extend(item)
    for rows in lists:
        keys = {key for row in rows for key in row}
        for key in keys:
            present = [row.get(key) for row in rows if isinstance(row.get(key), str)]
            if present and all(_CODE.match(value) for value in present) and len(set(present)) < len(present):
                codes.setdefault(str(key), set()).update(present)
    return codes


def _snippet(text: str, word: str) -> str:
    at = text.find(word)
    if at < 0:
        at = text.lower().find(word.lower())
    start = max(0, at - 30)
    end = min(len(text), at + len(word) + 30)
    return ("..." if start else "") + text[start:end] + ("..." if end < len(text) else "")


# Objects read for field names, so a very large input costs a bounded scan.
_MAX_OBJECTS = 5_000


def internal_word_errors(
    texts: list[tuple[str, str]], request: ReportRequest, shown_names: tuple[str, ...] = ()
) -> list[str]:
    """Words from the data's plumbing that a reader would see.

    ``shown_names`` are the row names the report's tables and charts show. A row read from
    an object keyed by name takes its key as its name, so that key is a name the reader
    sees, not a field name.
    """
    english = request.locale.lower().startswith("en")
    exempt = _words(request.question) | _words(request.answer or "") | _words(request.instructions or "")
    for name in shown_names:
        exempt |= _words(name)
    for source in request.sources:
        exempt |= _words(source.label)
    candidates: dict[str, tuple[str, str]] = {}

    def add(word: str, what: str, fix: str, shaped: re.Pattern[str] = _IDENTIFIER) -> None:
        if word in exempt or word in candidates:
            return
        plain = not shaped.search(word)
        if plain and (english or len(word) < 4):
            return
        candidates[word] = (what, fix)

    codes = _code_fields(request.data)
    code_values = {value for values in codes.values() for value in values}
    objects = _objects(request.data, [_MAX_OBJECTS])
    for item in objects:
        for value in item.values():
            if isinstance(value, str) and value not in code_values:
                # Words in the data's text (a store's name, "search-gateway", a note) are
                # words readers know. A camelCase or snake_case word there is a field name
                # quoted in a definition or a formula ("augActual - augBudget"), so it stays
                # a candidate unless the report shows it as a row's name.
                exempt |= {word for word in _words(value) if not _FIELD_SHAPED.search(word)}
    for item in objects:
        if item and all(isinstance(value, dict) for value in item.values()):
            # A map of records is keyed by name ("Q3", "iPhone", "checkout-api"): readers know
            # those names, as a table reading the map shows them. A snake_case key reads as an
            # internal id and stays a candidate unless the report shows it as a row's name.
            for key in item:
                if "_" not in str(key):
                    exempt |= _words(str(key))
    for item in objects:
        for key in item:
            # A key reads as a field name when it is shaped like one (snake_case, camelCase);
            # a period code or a slug used as a key ("Q3", "FY2026") is a name.
            add(str(key), "a field name in the data", "Say what the field means in words.", _FIELD_SHAPED)
    for field_name, values in sorted(codes.items()):
        for value in sorted(values):
            add(value, f"a raw value of field {field_name!r}", "Write what it means in the report's language.")
    for source in request.sources:
        add(
            source.id,
            "a source id",
            "The Host lists sources with the report; name a source by its label, or leave it out.",
        )

    errors: list[str] = []
    seen: set[tuple[str, str]] = set()

    def report(where: str, text: str, word: str, what: str, fix: str) -> None:
        if (where, word) in seen:
            return
        seen.add((where, word))
        errors.append(
            f'{where}: "{_snippet(text, word)}" shows {word!r} ({what}), which readers do not '
            f"know. {fix}"
        )

    for where, text in texts:
        match = _NULL.search(text)
        if match:
            report(
                where,
                text,
                match.group(0),
                "an internal word",
                f"Write that the value was not provided ({not_provided(request.locale)!r} in "
                "this report's language).",
            )
        match = _NOT_PROVIDED.search(text)
        if match and not english:
            report(
                where,
                text,
                match.group(0),
                "English words",
                f"Write {not_provided(request.locale)!r} in the report's language.",
            )
        words = _words(text)
        for word, (what, fix) in candidates.items():
            if word in words:
                report(where, text, word, what, fix)
    return errors


def narrative_errors(
    root: ET.Element,
    title: str,
    section_ids: list[str],
    request: ReportRequest,
    tables: list[CheckTable],
    *,
    issues: Sequence[str] = (),
    labels: Sequence[tuple[str, str]] = (),
) -> list[str]:
    """Ranking and internal-word errors in the title, the body and the issues.

    ``issues`` are the report's issue messages: sentences readers see near the title.
    ``labels`` are the column, item and unit names the data declarations gave readers; they
    make no claims, so only the internal-word check reads them.
    """
    texts = reader_texts(root, title, section_ids)
    texts += [(f"issue {index}", message) for index, message in enumerate(issues, start=1)]
    shown_names = tuple(
        str(row[table.label]) for table in tables for row in table.rows if row.get(table.label) is not None
    )
    if request.answer is not None:
        # The Host's own words, quoted, are the Host's to check; a conflict in them goes to
        # the report's issues. Only what LittlePress wrote is checked here.
        answer = request.answer
        texts = [(where, text) for where, text in texts if text.strip() not in answer]
    return ranking_errors(texts, tables) + internal_word_errors([*texts, *labels], request, shown_names)


__all__ = [
    "READER_ATTRIBUTES",
    "internal_word_errors",
    "narrative_errors",
    "ranking_errors",
    "reader_texts",
]
