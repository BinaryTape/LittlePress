from __future__ import annotations

import pytest

from littlepress_generation.providers.errors import ProviderOutputTruncated
from littlepress_generation.providers.parsing import (
    extract_json_object,
    extract_surface_xml,
    extract_widget_lpml,
)


def test_extract_json_object_accepts_plain_json_object() -> None:
    payload = extract_json_object('{"status":"ok","count":2}')

    assert payload == {"status": "ok", "count": 2}


def test_extract_json_object_accepts_markdown_fenced_json() -> None:
    payload = extract_json_object(
        """```json
{"status":"ok","count":2}
```"""
    )

    assert payload == {"status": "ok", "count": 2}


def test_extract_json_object_extracts_first_balanced_object_from_prose() -> None:
    payload = extract_json_object(
        """
        Here is the plan you asked for:
        {"status":"ok","message":"brace {inside} string","nested":{"count":2}}

        Extra explanation after the object should not break parsing.
        """
    )

    assert payload == {
        "status": "ok",
        "message": "brace {inside} string",
        "nested": {"count": 2},
    }


def test_extract_json_object_ignores_second_object_after_first_balanced_match() -> None:
    payload = extract_json_object(
        """
        Leading prose.
        {"status":"ok","count":1}
        {"status":"ignored","count":2}
        """
    )

    assert payload == {"status": "ok", "count": 1}


def test_extract_json_object_rejects_missing_object() -> None:
    # The message names truncation as the likely cause: that is the failure the
    # operator actually hits (a reasoning model spending its ceiling thinking),
    # and it tells them which two dials to turn (2026-08-03).
    with pytest.raises(ValueError, match=r"Provider did not return a JSON object — the output is likely truncated"):
        extract_json_object("No structured payload here.")
    with pytest.raises(ValueError, match=r"Preview: No structured payload here\."):
        extract_json_object("No structured payload here.")


def test_extract_json_object_rejects_non_object_json() -> None:
    with pytest.raises(ValueError, match=r"Provider returned JSON, but it was not an object\. Preview: \[\"not\",\"an\",\"object\"\]"):
        extract_json_object('["not","an","object"]')


def test_extract_surface_xml_accepts_embedded_surface_document() -> None:
    lpml = extract_surface_xml(
        """
        The renderer should use this:
        <surface id="demo"><article /></surface>
        Thanks!
        """
    )

    assert lpml == '<surface id="demo"><article /></surface>'


def test_extract_surface_xml_rejects_missing_surface_root() -> None:
    with pytest.raises(
        ValueError,
        match=r"Provider did not return a <surface>\.\.\.</surface> LPML document\. Preview: <article />",
    ):
        extract_surface_xml("<article />")


def test_extract_widget_lpml_drops_the_fence_around_the_element() -> None:
    lpml = extract_widget_lpml('```xml\n<ui-surface state="success"><ui-text value="x" /></ui-surface>\n```')

    assert lpml == '<ui-surface state="success"><ui-text value="x" /></ui-surface>'


def test_extract_widget_lpml_treats_an_unclosed_root_as_truncation() -> None:
    with pytest.raises(ProviderOutputTruncated, match=r"<ui-surface>\.\.\.</ui-surface>"):
        extract_widget_lpml('<ui-surface><ui-column><ui-text value="x" />')


def test_extract_widget_lpml_rejects_an_answer_without_the_element() -> None:
    with pytest.raises(ValueError, match=r"Preview: I cannot build that card\.") as caught:
        extract_widget_lpml("I cannot build that card.")

    assert not isinstance(caught.value, ProviderOutputTruncated)
