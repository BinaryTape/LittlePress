"""Read explicit answer tables without interpreting prose or changing Host JSON.

These are display snapshots of the Host's answer, not verified business facts. Numeric
strings and qualifications stay strings. Ambiguous or oversized tables remain prose.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import re
from typing import Any

from littlepress_foundation.contracts import validate_input_json
from littlepress_generation.lpml.pointers import resolve_json_pointer

from .models import WidgetSurfaceRequest


@dataclass(frozen=True)
class AnswerTable:
    title: str
    row_heading: str
    columns: list[dict[str, str]]
    rows: list[dict[str, Any]]
    start_line: int
    end_line: int

    def data(self) -> dict[str, Any]:
        return {"title": self.title, "row_heading": self.row_heading,
                "columns": self.columns, "rows": self.rows}


def _cells(line: str) -> list[str] | None:
    """Split unescaped pipes outside matching code spans; keep empty cells."""
    source = line.strip()
    cells: list[str] = []
    current: list[str] = []
    code = 0
    separators = 0
    index = 0
    while index < len(source):
        char = source[index]
        # A backslash escapes the next character in prose; inside a code span it is literal,
        # so treating it as an escape there would swallow the backtick that closes the span.
        if char == "\\" and not code and index + 1 < len(source):
            current.extend(source[index:index + 2])
            index += 2
            continue
        if char == "`":
            end = index + 1
            while end < len(source) and source[end] == "`":
                end += 1
            size = end - index
            if code == size:
                code = 0
            elif not code:
                code = size
            current.append(source[index:end])
            index = end
            continue
        if char == "|" and not code:
            cells.append("".join(current).strip())
            current = []
            separators += 1
        else:
            current.append(char)
        index += 1
    cells.append("".join(current).strip())
    if not separators or code:
        return None
    if source.startswith("|"):
        cells = cells[1:]
    if cells and not cells[-1] and source.endswith("|"):
        cells = cells[:-1]
    return cells


def _text(cell: str) -> str:
    """Remove paired emphasis outside code; keep identifiers and arithmetic intact."""
    def prose(value: str) -> str:
        pattern = r"(?<![A-Za-z0-9_\\])(\*\*|__|\*|_)(?=\S)(.+?)(?<=\S)\1(?![A-Za-z0-9_])"
        unescaped = re.sub(r"\\([\\`*{}_\[\]()#+.!|>~-])", r"\1", value)
        return re.sub(pattern, r"\2", unescaped)

    pieces: list[str] = []
    start = 0
    # A backslash has no escape meaning inside a code span, so only the opening quote is
    # checked for escaping; the content reaches the output untouched.
    for match in re.finditer(r"(?<![`\\])(`+)(.+?)\1(?!`)", cell):
        pieces.extend((prose(cell[start:match.start()]), match.group(2)))
        start = match.end()
    pieces.append(prose(cell[start:]))
    return "".join(pieces).strip()


def answer_tables(answer: str | None, *, max_rows: int = 12) -> list[AnswerTable]:
    """Extract whole, rectangular pipe tables; never truncate a malformed table."""
    lines = (answer or "").splitlines()
    result: list[AnswerTable] = []
    heading = ""
    fence: tuple[str, int] | None = None
    index = 0
    while index < len(lines):
        line = lines[index]
        fenced = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if fenced:
            marker = fenced.group(1)
            if fence is None:
                fence = (marker[0], len(marker))
            elif (marker[0] == fence[0] and len(marker) >= fence[1]
                  and not line[fenced.end():].strip()):
                fence = None
            index += 1
            continue
        if fence or line.startswith(("    ", "\t")):
            index += 1
            continue
        title = re.match(r"^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?$", line)
        if title:
            heading = _text(title.group(1))
        headers = _cells(line)
        delimiter = _cells(lines[index + 1]) if index + 1 < len(lines) else None
        if (headers is None or delimiter is None or len(headers) != len(delimiter)
                or not all(re.fullmatch(r":?-{3,}:?", cell) for cell in delimiter)):
            # A heading titles the table directly under it; running prose ends that title's scope.
            if line.strip() and not title:
                heading = ""
            index += 1
            continue
        end = index + 2
        rows: list[list[str]] = []
        malformed = False
        while end < len(lines) and lines[end].strip():
            cells = _cells(lines[end])
            if cells is None:
                malformed = "|" in lines[end] and not re.match(r"^\s*(?:#{1,6}\s|`{3,}|~{3,})", lines[end])
                break
            rows.append(cells)
            end += 1
        if (not malformed and 2 <= len(headers) <= 7 and 1 <= len(rows) <= max_rows
                and all(len(row) == len(headers) and _text(row[0]) for row in rows)
                and all(_text(value) for value in headers[1:])):
            result.append(AnswerTable(
                title=heading, row_heading=_text(headers[0]),
                columns=[{"label": _text(value)} for value in headers[1:]],
                rows=[{"label": _text(row[0]), "cells": [{"value": _text(value)} for value in row[1:]]}
                      for row in rows],
                start_line=index + 1, end_line=end,
            ))
        if not malformed:
            heading = ""
        index = end
    return result


@dataclass(frozen=True)
class TableMaterials:
    request: WidgetSurfaceRequest
    key: str | None = None
    tables: tuple[AnswerTable, ...] = ()

    def prompt_sources(self) -> list[dict[str, Any]]:
        return [{"title": table.title, "row_heading": table.row_heading,
                 "rows": f"{{$/{self.key}/{index}/rows}}",
                 "columns": f"{{$/{self.key}/{index}/columns}}",
                 "answer_lines": [table.start_line, table.end_line]}
                for index, table in enumerate(self.tables)]


def prepare_answer_tables(request: WidgetSurfaceRequest, *, max_rows: int = 12) -> TableMaterials:
    """Add a private, collision-free display source for read-only object/answer inputs."""
    if (request._report_projection
            or (request.data is not None and not isinstance(request.data, dict))):
        return TableMaterials(request)
    tables = answer_tables(request.answer, max_rows=max_rows)
    if not tables:
        return TableMaterials(request)
    data = dict(request.data or {})
    key = "__littlepress_answer_tables"
    while key in data:
        key += "_"
    data[key] = [table.data() for table in tables]
    try:
        validate_input_json(data)
    except ValueError:
        return TableMaterials(request)
    return TableMaterials(request.model_copy(update={"data": data}), key, tuple(tables))


def restore_answer_tables(request: WidgetSurfaceRequest, data: Any, key: str) -> Any:
    """Business refreshes cannot replace the answer snapshot or its internal source."""
    prepared = prepare_answer_tables(request)
    if prepared.key != key:
        raise ValueError("Stored answer-table sources are incompatible; generate the card again.")
    if data is not None and not isinstance(data, dict):
        raise ValueError("Replacement data must remain an object for this card.")
    if isinstance(data, dict) and key in data:
        raise ValueError("Replacement data collides with an internal answer-table source.")
    return {**(data or {}), key: prepared.request.data[key]}


def inline_answer_tables(components: list[dict[str, Any]], data: Any, key: str | None) -> list[dict[str, Any]]:
    """Freeze answer-only display bindings as A2UI literals, outside business projection."""
    if key is None:
        return components
    prefix = "/data/" + key

    def freeze(value: Any) -> Any:
        if isinstance(value, dict):
            pointer = value.get("path")
            if set(value) == {"path"} and isinstance(pointer, str) and (
                pointer == prefix or pointer.startswith(prefix + "/")
            ):
                return deepcopy(resolve_json_pointer(data, pointer[5:]))
            return {name: freeze(child) for name, child in value.items()}
        if isinstance(value, list):
            return [freeze(child) for child in value]
        return value

    return [freeze(component) for component in components]
