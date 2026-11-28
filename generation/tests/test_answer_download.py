"""LP-MDX ``<download>``: a button that saves Host data the Host lets the reader take away."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer.download import (
    exported,
    leading_bom,
    safe_filename,
    table_shape,
    unicode_clash,
)
from littlepress_generation.answer.guide import authoring_guide
from littlepress_generation.answer.markdown import ANSWER_COMPONENTS, Compiled
from littlepress_generation.answer.mdx import DOWNLOAD, LPMDX_COMPONENTS
from littlepress_generation.answer.streaming import AnswerStream, compile_partial

FIXTURE = (Path(__file__).resolve().parents[2]
           / "ui-foundation/surface/contracts/fixtures/renderer/download-export.json")
DATA: dict[str, Any] = {
    "points": [{"x": 1, "y": -2.5, "label": "A"}, {"x": 2, "y": 0, "label": "B"}],
    "table": [["city", "temp"], ["Kyoto", 12.5], ["Oslo", None]],
    "nested": [{"x": {"deep": 1}}],
    "cells": [["a"], [[1, 2]]],
    "mixed": [{"x": 1}, [1]],
    "scalar": 3,
    "report": {"rows": [["a"], ["b"]], "secret": [["s"]]},
    "empty": [],
}
EXPORTS = ["/data/points", "/data/table", "/data/nested", "/data/cells", "/data/mixed", "/data/scalar",
           "/data/report/rows", "/data/empty"]


def _compile(text: str, *, final: bool = True, exports: list[str] | None = None,
             data: dict[str, Any] | None = None) -> Compiled:
    return compile_partial(text, final=final, format="lp-mdx", data=DATA if data is None else data,
                           exports=EXPORTS if exports is None else exports)


def _codes(compiled: Compiled) -> list[tuple[str, str]]:
    return [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in compiled.diagnostics]


def _downloads(compiled: Compiled) -> list[dict[str, Any]]:
    return [c for c in compiled.components.values() if c["component"] == DOWNLOAD]


def _words(compiled: Compiled) -> str:
    return " ".join(span["text"] for c in compiled.components.values() for span in c.get("content", []))


def test_a_download_of_an_exported_list_of_objects_becomes_its_component() -> None:
    compiled = _compile('Here are the points.\n\n<download data="/data/points" format="csv" filename="scatter.csv" '
                        'label="Download CSV" columns="x, y,label"/>')
    assert compiled.diagnostics == []
    assert _downloads(compiled) == [{
        "id": "b2", "component": DOWNLOAD, "data": {"path": "/data/points"}, "format": "csv",
        "filename": "scatter.csv", "label": "Download CSV", "columns": ["x", "y", "label"]}]
    # The data it saves joins the data model like anything else an answer reads.
    assert compiled.data["data"] == {"points": DATA["points"]}


def test_a_2d_list_json_download_takes_its_label_from_its_words_and_forces_the_extension() -> None:
    compiled = _compile('<download data="/data/table" format="json" filename="../temps.csv">Save the table</download>')
    assert compiled.diagnostics == []
    [download] = _downloads(compiled)
    assert (download["format"], download["filename"], download["label"]) == ("json", "temps.json", "Save the table")
    assert "columns" not in download


def test_defaults_are_csv_a_safe_name_and_a_plain_label() -> None:
    [download] = _downloads(_compile('<download data="/data/report/rows"/>'))
    assert (download["format"], download["filename"], download["label"]) == ("csv", "download.csv", "Download CSV")
    [empty] = _downloads(_compile('<download data="/data/empty" format="json"/>'))
    assert empty["label"] == "Download JSON"


@pytest.mark.parametrize(("text", "code", "attr"), [
    # Readable is not exportable: only a path in exports, or below one, may be saved.
    ('<download data="/data/report/secret" label="Save"/>', "export_not_allowed", "data"),
    ('<download data="/data/report" label="Save"/>', "export_not_allowed", "data"),
    ('<download data="/data/pointsX" label="Save"/>', "export_not_allowed", "data"),
    ('<download data="/report/rows" label="Save"/>', "invalid_path", "data"),
    ('<download label="Save"/>', "invalid_attribute", "data"),
    ('<download data="/data/points" label="Save"/>', "invalid_download_data", "columns"),
    ('<download data="/data/nested" columns="x" label="Save"/>', "invalid_download_data", "data"),
    ('<download data="/data/cells" label="Save"/>', "invalid_download_data", "data"),
    ('<download data="/data/mixed" columns="x" label="Save"/>', "invalid_download_data", "data"),
    ('<download data="/data/scalar" label="Save"/>', "invalid_download_data", "data"),
    ('<download data="/data/table" columns="city" label="Save"/>', "invalid_attribute", "columns"),
    ('<download data="/data/points" columns="x,,y" label="Save"/>', "invalid_attribute", "columns"),
    ('<download data="/data/points" columns="x,x" label="Save"/>', "invalid_attribute", "columns"),
    ('<download data="/data/points" format="xlsx" columns="x" label="Save"/>', "invalid_attribute", "format"),
    ('<download data="/data/points" columns="x" label="' + "L" * 81 + '"/>', "too_large", "label"),
])
def test_a_download_that_cannot_be_saved_falls_back_to_its_text(text: str, code: str, attr: str) -> None:
    compiled = _compile(f"Before.\n\n{text}\n\nAfter.")
    assert (code, f"({attr})") in _codes(compiled)
    assert _downloads(compiled) == []
    # Diagnostics name the rule and the attribute, never a value of the Host's data.
    for value in ("Kyoto", "secret", "deep", "-2.5"):
        assert value not in json.dumps(compiled.diagnostics)
    assert "data" not in compiled.data or "report" not in compiled.data["data"] or code != "export_not_allowed"


def test_without_exports_every_download_is_text() -> None:
    compiled = _compile('<download data="/data/points" columns="x" label="Get the points"/>', exports=[])
    assert _codes(compiled) == [("export_not_allowed", "(data)")]
    assert _words(compiled) == "Get the points"
    # A download that falls back reads nothing, so nothing of data joins the model.
    assert "data" not in compiled.data


def test_a_download_is_sent_while_streaming_once_its_tag_is_complete() -> None:
    text = 'Intro.\n\n<download data="/data/points" columns="x,y" label="CSV"/>\n\nMore'
    cut = compile_partial(text[:30], final=False, format="lp-mdx", data=DATA, exports=EXPORTS)
    assert _downloads(cut) == []
    whole = compile_partial(text, final=False, format="lp-mdx", data=DATA, exports=EXPORTS)
    assert len(_downloads(whole)) == 1
    stream = AnswerStream("ans_d", "https://littlepress.ai/catalogs/base", format="lp-mdx", data=DATA,
                          exports=EXPORTS, min_interval=0)
    messages = stream.feed(text) + stream.finish()
    assert any(c.get("component") == DOWNLOAD for m in messages
               for c in m.get("updateComponents", {}).get("components", []))


def test_the_download_answer_passes_the_catalog_and_the_contract() -> None:
    answer = ('<download data="/data/points" format="csv" filename="scatter.csv" label="Download CSV" '
              'columns="x,y,label"/>\n\n<download data="/data/points" label="Nope"/>')
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_d", "surface_id": "ans_d", "revision": 1, "answer": answer,
        "done": True, "locale": "en-US", "format": "lp-mdx", "data": DATA, "exports": ["/data/points"]})
    artifact = compile_answer_artifact(request)
    SurfaceArtifact.model_validate(artifact)
    create = artifact["messages"][0]["createSurface"]
    assert {c["component"] for c in create["components"]} <= ANSWER_COMPONENTS | LPMDX_COMPONENTS
    assert [c["component"] for c in create["components"]].count(DOWNLOAD) == 1
    assert [d["code"] for d in artifact["diagnostics"]] == ["invalid_download_data"]
    # The same answer without exports: no button, and the reason says why.
    closed = compile_answer_artifact(request.model_copy(update={"exports": None}))
    assert [d["code"] for d in closed["diagnostics"]] == ["export_not_allowed", "export_not_allowed"]
    assert DOWNLOAD not in {c["component"] for c in closed["messages"][0]["createSurface"]["components"]}


def test_filenames_are_cleaned_exactly_as_the_renderers_clean_them() -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for case in fixture["filenames"]:
        assert safe_filename(case["input"], case["format"]) == case["expected"], case


def test_the_compile_time_shape_check_agrees_with_the_renderers() -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for case in fixture["cases"]:
        if "generate" in case:
            continue
        shape = table_shape(case["data"])
        needs_columns = shape == "objects" and bool(case["data"]) and not case.get("columns")
        # Clashing columns are refused whatever the rows, as the compiler refuses the attribute.
        rows = case["data"] if shape == "objects" else []
        clash = shape is not None and unicode_clash(rows, case.get("columns") or []) is not None
        bom = shape is not None and leading_bom(case["data"], case.get("columns") or [])
        refused = shape is None or needs_columns or clash or bom
        assert refused == (case.get("error") == "invalid_data"), case["name"]


def test_an_export_covers_its_own_path_and_those_below_it() -> None:
    assert exported("/data/a", ["/data/a"]) and exported("/data/a/0", ["/data/a"])
    assert not exported("/data/ab", ["/data/a"]) and not exported("/data", ["/data/a"])


def test_the_guide_teaches_download_and_stays_within_its_budget() -> None:
    guide = authoring_guide()
    assert "- download:" in guide and "columns=" in guide
    # The whole guide's budget, shared with every other tag (see test_answer_guide.py).
    assert len(guide) < 12_000


# One name in two Unicode forms: U+00E9, and e followed by U+0301.
NFC_E, NFD_E = "caf\u00e9", "cafe\u0301"


@pytest.mark.parametrize(("rows", "columns", "code", "attr"), [
    # The reviewer's row: two distinct JSON keys that Swift's Dictionary takes for one.
    ([{"count": 2, NFC_E: "precomposed", NFD_E: "decomposed"}], "count", "invalid_download_data", "unicode-keys"),
    ([{"count": 2}, {NFD_E: 1, NFC_E: 2}], "count", "invalid_download_data", "unicode-keys"),
    # A column naming a key only in another form: Web and Kotlin leave the cell empty, Swift fills it.
    ([{NFD_E: 1}], NFC_E, "invalid_download_data", "unicode-column"),
    ([{NFC_E: 1}], f"{NFC_E},{NFD_E}", "invalid_attribute", "columns"),
])
def test_names_in_two_unicode_forms_are_refused_so_every_platform_saves_the_same_file(
        rows: list[dict[str, Any]], columns: str, code: str, attr: str) -> None:
    data = {"rows": rows}
    compiled = _compile(f'<download data="/data/rows" format="json" columns="{columns}" label="Save"/>',
                        data=data, exports=["/data/rows"])
    assert _downloads(compiled) == []
    assert _codes(compiled) == [(code, f"({attr})")]
    # The renderers never see the data: a download that falls back puts nothing of it in the model.
    assert "data" not in compiled.data
    for value in ("precomposed", "decomposed", NFC_E, NFD_E):
        assert value not in json.dumps(compiled.diagnostics, ensure_ascii=False)


def test_names_in_one_unicode_form_are_saved_as_written() -> None:
    data = {"rows": [{NFD_E: "ok", "n": 1, "caf\u00e8": "other"}]}
    compiled = _compile(f'<download data="/data/rows" columns="{NFD_E},n" label="Save"/>', data=data,
                        exports=["/data/rows"])
    assert compiled.diagnostics == []
    [download] = _downloads(compiled)
    assert download["columns"] == [NFD_E, "n"]


def test_the_api_refuses_the_reviewers_two_form_row() -> None:
    rows = [{"count": 2, NFC_E: "precomposed", NFD_E: "decomposed"}]
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "export_review", "surface_id": "export_review", "revision": 1,
        "done": True, "locale": "en-US", "format": "lp-mdx",
        "answer": '<download data="/data/sales" format="json" label="Download example" columns="count"/>',
        "data": {"sales": rows}, "exports": ["/data/sales"]})
    artifact = compile_answer_artifact(request)
    create = artifact["messages"][0]["createSurface"]
    assert DOWNLOAD not in {c["component"] for c in create["components"]}
    assert "sales" not in create["dataModel"].get("data", {})
    assert [d["code"] for d in artifact["diagnostics"]] == ["invalid_download_data"]
    assert "(unicode-keys)" in artifact["diagnostics"][0]["message"]


@pytest.mark.parametrize(("rows", "columns"), [
    ([["a"], ["\ufeffx"]], None),
    ([["\ufeffa"], ["x"]], None),
    ([{"a": "\ufeffx"}], "a"),
    ([{"a": 1, "\ufeffb": 2}], "a"),
    ([{"\ufeffa": 1}], "\ufeffa"),
])
def test_text_that_starts_with_a_byte_order_mark_is_refused(rows: list[Any], columns: str | None) -> None:
    attribute = f' columns="{columns}"' if columns else ""
    compiled = _compile(f'<download data="/data/rows"{attribute} label="Save"/>', data={"rows": rows},
                        exports=["/data/rows"])
    assert _downloads(compiled) == []
    assert _codes(compiled) == [("invalid_download_data", "(leading-bom)")]
    assert "data" not in compiled.data
    assert "\ufeff" not in json.dumps(compiled.diagnostics, ensure_ascii=False)


def test_a_byte_order_mark_inside_text_is_saved() -> None:
    rows = [{"a\ufeffb": "x\ufeffy"}]
    compiled = _compile('<download data="/data/rows" columns="a\ufeffb" label="Save"/>', data={"rows": rows},
                        exports=["/data/rows"])
    assert compiled.diagnostics == []
    assert len(_downloads(compiled)) == 1
    assert compiled.data["data"] == {"rows": rows}


@pytest.mark.parametrize(("columns", "code", "attr"), [
    (f"{NFC_E},{NFD_E}", "invalid_attribute", "columns"),
    ("\ufeffa", "invalid_download_data", "leading-bom"),
])
def test_an_empty_list_has_its_columns_checked_too(columns: str, code: str, attr: str) -> None:
    compiled = _compile(f'<download data="/data/rows" columns="{columns}" label="Save"/>', data={"rows": []},
                        exports=["/data/rows"])
    assert _downloads(compiled) == []
    assert _codes(compiled) == [(code, f"({attr})")]
    plain = _compile('<download data="/data/rows" columns="x,y" label="Save"/>', data={"rows": []},
                     exports=["/data/rows"])
    assert plain.diagnostics == [] and len(_downloads(plain)) == 1
