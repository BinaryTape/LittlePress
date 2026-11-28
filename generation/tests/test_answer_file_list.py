"""Compiler and authoring-guide tests for LP-MDX ``<file-list>`` (LPListRow_Default stack)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.guide import authoring_guide
from littlepress_generation.answer.mdx import (
    FILE_LIST_KIND_ICONS,
    LIST_ROW,
    MAX_FILE_LIST_ITEMS,
    compile_lpmdx,
)


def _rows(compiled: Any) -> list[dict[str, Any]]:
    return [c for c in compiled.components.values() if c["component"] == LIST_ROW]


def test_file_list_compiles_mixed_url_and_open_file_rows() -> None:
    files = [
        {
            "id": "f-spec",
            "name": "spec.pdf",
            "subtitle": "PDF · 1.2 MB",
            "kind": "pdf",
            "url": "https://example.com/files/spec.pdf",
        },
        {
            "id": "f-code",
            "name": "src/main.py",
            "subtitle": "Python · 4 KB",
            "kind": "code",
        },
        {
            "id": "f-default",
            "name": "notes.txt",
        },
    ]
    compiled = compile_lpmdx(
        'Here are the files:\n\n<file-list data="/data/files"/>\n',
        final=True,
        data={"files": files, "unused": "ignored"},
    )
    assert compiled.diagnostics == []
    rows = _rows(compiled)
    assert len(rows) == 3

    assert rows[0]["leadingIcon"] == FILE_LIST_KIND_ICONS["pdf"]
    assert rows[0]["itemId"] == {"path": "/data/files/0/id"}
    assert rows[0]["title"] == {"path": "/data/files/0/name"}
    assert rows[0]["subtitle"] == {"path": "/data/files/0/subtitle"}
    assert rows[0]["tapAction"] == {
        "functionCall": {"call": "openUrl", "args": {"url": {"path": "/data/files/0/url"}}}
    }

    assert rows[1]["leadingIcon"] == FILE_LIST_KIND_ICONS["code"]
    assert rows[1]["tapAction"] == {
        "event": {
            "name": "openFile",
            "context": {
                "id": {"path": "/data/files/1/id"},
                "_littlepress": {
                    "handler": "host",
                    "risk": "low",
                    "loadingBehavior": "component",
                    "invokesModel": False,
                },
            },
        }
    }

    assert rows[2]["leadingIcon"] == FILE_LIST_KIND_ICONS["file"]
    assert "subtitle" not in rows[2]
    assert rows[2]["tapAction"]["event"]["name"] == "openFile"

    assert compiled.data == {"data": {"files": files}}
    assert "unused" not in compiled.data["data"]


def test_file_list_enforces_exact_and_over_limit() -> None:
    at_limit = [{"id": f"f{i}", "name": f"file-{i}.txt"} for i in range(MAX_FILE_LIST_ITEMS)]
    ok = compile_lpmdx('<file-list data="/data/files"/>', final=True, data={"files": at_limit})
    assert ok.diagnostics == []
    assert len(_rows(ok)) == MAX_FILE_LIST_ITEMS

    over = [{"id": f"f{i}", "name": f"file-{i}.txt"} for i in range(MAX_FILE_LIST_ITEMS + 1)]
    bad = compile_lpmdx('<file-list data="/data/files"/>', final=True, data={"files": over})
    assert _rows(bad) == []
    assert [d["code"] for d in bad.diagnostics] == ["invalid_file_list_data"]
    assert bad.data == {}


def test_file_list_degrades_on_undeclared_path() -> None:
    compiled = compile_lpmdx('<file-list data="/data/missing"/>', final=True, data={})
    assert _rows(compiled) == []
    assert [d["code"] for d in compiled.diagnostics] == ["undeclared_path"]


def test_file_list_streaming_waits_for_closing_tag() -> None:
    files = [{"id": "f1", "name": "README.md", "kind": "doc"}]
    partial = compile_lpmdx('Files:\n\n<file-list data="/data/fil', final=False, data={"files": files})
    assert _rows(partial) == []
    done = compile_lpmdx('Files:\n\n<file-list data="/data/files"/>', final=True, data={"files": files})
    assert done.diagnostics == []
    assert len(_rows(done)) == 1


def test_file_list_shared_fixture_validation_cases() -> None:
    fixture_path = (
        Path(__file__).resolve().parents[2]
        / "ui-foundation/surface/contracts/fixtures/renderer/file-list.json"
    )
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    for case in fixture["validationCases"]:
        compiled = compile_lpmdx(
            '<file-list data="/data/files"/>',
            final=True,
            data={"files": case["files"]},
        )
        if case["compilerValid"]:
            assert compiled.diagnostics == [], case["name"]
            assert len(_rows(compiled)) == len(case["files"]), case["name"]
        else:
            assert _rows(compiled) == [], case["name"]
            assert [d["code"] for d in compiled.diagnostics] == ["invalid_file_list_data"], case["name"]


def test_authoring_guide_includes_file_list_tag() -> None:
    guide = authoring_guide()
    assert "- file-list:" in guide
    assert 'data="/data/files"' in guide


def test_compile_answer_passes_wire_catalog_validation_for_file_list() -> None:
    fixture_path = (
        Path(__file__).resolve().parents[2]
        / "ui-foundation/surface/contracts/fixtures/renderer/file-list.json"
    )
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    bundle = compile_answer(
        '## Project Files\n\n<file-list data="/data/files"/>',
        surface_id="surface.file-list.catalog-check",
        catalog_id="https://littlepress.dev/catalogs/base/v1",
        format="lp-mdx",
        data={"files": fixture["files"]},
    )
    assert bundle["diagnostics"] == []
    comps = bundle["messages"][0]["createSurface"]["components"]
    rows = [c for c in comps if c["component"] == LIST_ROW]
    assert len(rows) == len(fixture["files"])


def test_file_list_normalizes_unicode_domain_urls_and_rejects_invisible_names() -> None:
    raw_files = [
        {
            "id": "f-intl",
            "name": "Acme\u200bSpec.pdf",
            "kind": "pdf",
            "url": "https://münchen.de/文档/spec.pdf?v=1#p2",
        },
        {
            "id": "f-fw",
            "name": "Fullwidth.md",
            "kind": "doc",
            "url": "https://\uff45xample.test/files/readme.md",
        },
    ]
    compiled = compile_lpmdx(
        '<file-list data="/data/files"/>',
        final=True,
        data={"files": raw_files},
    )
    assert compiled.diagnostics == []
    assert len(_rows(compiled)) == 2
    out_files = compiled.data["data"]["files"]
    assert out_files[0]["url"] == "https://xn--mnchen-3ya.de/文档/spec.pdf?v=1#p2"
    assert out_files[1]["url"] == "https://example.test/files/readme.md"
    # Caller input is never mutated.
    assert raw_files[0]["url"] == "https://münchen.de/文档/spec.pdf?v=1#p2"

    invisible = compile_lpmdx(
        '<file-list data="/data/files"/>',
        final=True,
        data={"files": [{"id": "f1", "name": "\u200b\u200d\ufeff"}]},
    )
    assert _rows(invisible) == []
    assert [d["code"] for d in invisible.diagnostics] == ["invalid_file_list_data"]
