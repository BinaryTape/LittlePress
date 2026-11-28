"""What an LP-MDX ``<download>`` may save, and the name it saves under.

The renderers write the file on the device (``LPDownload_Default``); the compiler only checks,
with the Host's ``data``, that the value can become one: a list of objects, whose header order
``columns`` gives, or a 2-D list whose first row is the header, every cell a string, number,
boolean or null. The filename is cleaned the same way the renderers clean it again
(``ui-foundation/surface/contracts/fixtures/renderer/download-export.json``).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any, Literal
import unicodedata

#: The name a file is saved under when nothing of the written one is left.
DEFAULT_FILENAME = "download"
#: The most code points of a filename before its extension.
MAX_FILENAME_BASE = 80
_SAFE_ASCII = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ._-()")
#: Invisible or direction-changing code points, never part of a name.
_DENIED = frozenset({0x2028, 0x2029, 0xFEFF, *range(0x200B, 0x2010), *range(0x202A, 0x202F), *range(0x2066, 0x206A)})
_TRIM = " ."
_ASCII_LOWER = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")

Shape = Literal["objects", "rows"]


def _kept(character: str) -> bool:
    point = ord(character)
    if character in _SAFE_ASCII:
        return True
    return point >= 0xA0 and point not in _DENIED and not 0xD800 <= point <= 0xDFFF


def safe_filename(name: str, format: str) -> str:
    """``name`` as a file may be saved under: only letters, digits, spaces, ``. _ - ( )`` and
    printable non-ASCII characters, no leading dot, at most 80 code points, with the extension of
    ``format`` (``.csv`` or ``.json``) in place of a written ``.csv`` or ``.json``."""

    extension = ".json" if format == "json" else ".csv"
    base = "".join(character for character in name if _kept(character))
    for known in (".csv", ".json"):
        # ASCII case only, as every renderer compares it.
        if base[-len(known):].translate(_ASCII_LOWER) == known:
            base = base[:-len(known)]
            break
    base = base.strip(_TRIM)[:MAX_FILENAME_BASE].rstrip(_TRIM)
    return (base or DEFAULT_FILENAME) + extension


def _scalar(value: Any) -> bool:
    return value is None or isinstance(value, (str, bool, int, float))


def table_shape(value: Any) -> Shape | None:
    """``objects`` for a list of flat objects, ``rows`` for a list of flat lists (an empty list
    is ``rows``), ``None`` for anything a file cannot hold: not a list, rows of mixed kinds, or
    an object or list as a cell."""

    if not isinstance(value, list):
        return None
    if all(isinstance(row, list) and all(_scalar(cell) for cell in row) for row in value):
        return "rows"
    if all(isinstance(row, dict) and all(_scalar(cell) for cell in row.values()) for row in value):
        return "objects"
    return None


def unicode_clash(rows: Iterable[Mapping[str, Any]], columns: Sequence[str]) -> str | None:
    """Where two names are the same text in different Unicode forms (equal once NFC-normalised,
    different code points): ``columns`` (two of them), ``keys`` (two keys of one row) or ``column``
    (a row key and the column that names it). ``None`` when there is no such pair.

    Swift compares strings by canonical equivalence and Web and Kotlin by code points, so with
    such names one platform would drop a value or fill another cell than the rest: a file must be
    the same everywhere, so the download is refused instead.
    """

    named: dict[str, str] = {}
    for column in columns:
        if named.setdefault(unicodedata.normalize("NFC", column), column) != column:
            return "columns"
    for row in rows:
        seen: set[str] = set()
        for key in row:
            form = unicodedata.normalize("NFC", key)
            if form in seen:
                return "keys"
            if named.get(form, key) != key:
                return "column"
            seen.add(form)
    return None


def leading_bom(rows: Sequence[Any], columns: Sequence[str]) -> bool:
    """Whether a column, a key or a text cell starts with U+FEFF. Swift's JSON decoding drops that
    character at the start of a string and Web and Kotlin keep it, so the file would differ; inside
    a string every platform keeps it."""

    texts: list[Any] = list(columns)
    for row in rows:
        if isinstance(row, dict):
            texts.extend(row)
            texts.extend(row.values())
        elif isinstance(row, list):
            texts.extend(row)
    return any(isinstance(text, str) and text.startswith("\ufeff") for text in texts)


def exported(path: str, exports: Sequence[str]) -> bool:
    """Whether ``path`` is one of the Host's ``exports`` or lies below one."""

    return any(path == allowed or path.startswith(allowed + "/") for allowed in exports)
