"""Compiler, streaming, truncation, replay, and artifact tests for <cite> and <entity>."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import pytest

from littlepress_contracts.catalog import LITTLEPRESS_CATALOG_ID
from littlepress_contracts.contracts import (
    AnswerCompileRequest,
    AnswerEntity,
    AnswerEntityField,
    AnswerSource,
)
from littlepress_generation.answer.artifact import compile_answer_artifact
from littlepress_generation.answer.compiler import compile_answer, fold_messages
from littlepress_generation.answer.streaming import AnswerStream


def _sources() -> list[AnswerSource]:
    return [
        AnswerSource(
            id="s1",
            title="Q4 Earnings Report",
            url="https://investor.acme.example/q4",
            site="Acme IR",
            favicon_url="https://investor.acme.example/favicon.png",
            excerpt="Revenue grew 14% year over year.",
        ),
        AnswerSource(
            id="s2",
            title="Market Wire Brief",
            url="https://wire.example/brief",
            site="Market Wire",
        ),
        AnswerSource(
            id="s3",
            title="Unused Source",
            url="https://unused.example/report",
            site="Unused",
        ),
    ]


def _entities() -> list[AnswerEntity]:
    return [
        AnswerEntity(
            id="e1",
            name="Acme Corp",
            category="Company",
            image_url="https://cdn.acme.example/logo.png",
            subtitle="NASDAQ: ACME",
            fields=[
                AnswerEntityField(label="HQ", value="San Francisco"),
                AnswerEntityField(label="Founded", value="2014"),
            ],
            url="https://acme.example/about",
        ),
        AnswerEntity(
            id="e2",
            name="Kyoto Station",
            category="Transit",
            subtitle="Central rail hub",
        ),
        AnswerEntity(
            id="e3",
            name="Unused Entity",
            category="Other",
        ),
    ]


def _compile(
    text: str,
    *,
    done: bool = True,
    sources: Sequence[AnswerSource] | None = None,
    entities: Sequence[AnswerEntity] | None = None,
) -> dict[str, Any]:
    return compile_answer(
        text,
        surface_id="surface.cite-test",
        catalog_id=LITTLEPRESS_CATALOG_ID,
        done=done,
        format="lp-mdx",
        sources=_sources() if sources is None else sources,
        entities=_entities() if entities is None else entities,
    )


def _create(bundle: dict[str, Any]) -> dict[str, Any]:
    create = bundle["messages"][0]["createSurface"]
    assert isinstance(create, dict)
    return create


def test_cite_deduplicates_in_first_cited_order_and_appends_sources_panel() -> None:
    bundle = _compile(
        'Growth beat forecasts <cite source="s2,s1,s2"/>.\n\n'
        'Margins also improved <cite source="s2"/>.'
    )
    assert bundle["diagnostics"] == []
    create = _create(bundle)
    components = {c["id"]: c for c in create["components"]}
    root = components["root"]
    assert root["children"][-1] == "sources"

    # First paragraph spans: text + [1] (s2) + [2] (s1) + "."
    p1 = components[root["children"][0]]
    cites_p1 = [s["cite"] for s in p1["content"] if "cite" in s]
    assert [(c["sourceId"], c["index"]) for c in cites_p1] == [("s2", 1), ("s1", 2)]
    assert [s["text"] for s in p1["content"] if "cite" in s] == ["[1]", "[2]"]

    # Second paragraph repeats s2 -> keeps index 1
    p2 = components[root["children"][1]]
    cites_p2 = [s["cite"] for s in p2["content"] if "cite" in s]
    assert [(c["sourceId"], c["index"]) for c in cites_p2] == [("s2", 1)]

    # Only cited sources (s2, s1) are stored in /answer/sources in first-cited order; s3 is omitted.
    stored = create["dataModel"]["answer"]["sources"]
    assert [s["id"] for s in stored] == ["s2", "s1"]
    assert [s["index"] for s in stored] == [1, 2]
    assert stored[1]["faviconUrl"] == "https://investor.acme.example/favicon.png"
    assert stored[1]["excerpt"] == "Revenue grew 14% year over year."
    assert "faviconUrl" not in stored[0]

    # End-of-answer SourcesPanel_Default binds /answer/sources with openUrl itemAction
    panel = components["sources"]
    assert panel["component"] == "SourcesPanel_Default"
    assert panel["items"] == {"path": "/answer/sources"}
    assert panel["itemAction"] == {
        "functionCall": {"call": "openUrl", "args": {"url": {"path": "url"}}}
    }


def test_sources_panel_precedes_follow_up_suggestions() -> None:
    source = (
        'Growth beat forecasts <cite source="s1"/>.\n\n'
        '<follow-up query="What drove growth?">Growth drivers</follow-up>\n'
        '<follow-up query="Compare with last quarter?">Compare quarters</follow-up>'
    )
    for done in (False, True):
        bundle = _compile(source, done=done)
        assert bundle["diagnostics"] == []
        create = _create(bundle)
        components = {component["id"]: component for component in create["components"]}
        children = [components[child] for child in components["root"]["children"]]
        assert [child["component"] for child in children] == [
            "LPRichText_Default", "SourcesPanel_Default", "LPButton_Default", "LPButton_Default",
        ]
        assert [child["label"] for child in children[2:]] == ["Growth drivers", "Compare quarters"]


def test_cite_drops_unknown_ids_while_keeping_valid_ones() -> None:
    bundle = _compile('Results confirmed <cite source="s9,s1,s8"/>.')
    codes = [d["code"] for d in bundle["diagnostics"]]
    assert codes == ["unknown_source", "unknown_source"]
    create = _create(bundle)
    stored = create["dataModel"]["answer"]["sources"]
    assert [s["id"] for s in stored] == ["s1"]

    # All-unknown cite emits no SourcesPanel_Default and no /answer/sources
    all_bad = _compile('Unverified claim <cite source="s9"/>.')
    assert [d["code"] for d in all_bad["diagnostics"]] == ["unknown_source"]
    bad_create = _create(all_bad)
    assert "sources" not in {c["id"] for c in bad_create["components"]}
    assert "answer" not in bad_create["dataModel"]


def test_entity_always_uses_host_name_and_falls_back_to_body_when_unknown() -> None:
    bundle = _compile(
        'Visit <entity id="e1">Model Invented Name</entity> near <entity id="e2"/> and <entity id="e9">Fallback Place</entity><entity id="e8"/>.'
    )
    assert [d["code"] for d in bundle["diagnostics"]] == ["unknown_entity", "unknown_entity"]
    create = _create(bundle)
    components = {c["id"]: c for c in create["components"]}
    p1 = components[components["root"]["children"][0]]
    spans = p1["content"]

    entity_spans = [s for s in spans if "entity" in s]
    assert [(s["entity"]["entityId"], s["text"]) for s in entity_spans] == [
        ("e1", "Acme Corp"),
        ("e2", "Kyoto Station"),
    ]
    full_text = "".join(s["text"] for s in spans)
    assert "Model Invented Name" not in full_text
    assert "Acme Corp" in full_text
    assert "Kyoto Station" in full_text
    assert "Fallback Place" in full_text

    # Only referenced entities (e1, e2) stored in /answer/entities; e3 omitted; e2 has no url.
    stored = create["dataModel"]["answer"]["entities"]
    assert set(stored.keys()) == {"e1", "e2"}
    assert stored["e1"]["url"] == "https://acme.example/about"
    assert stored["e1"]["imageUrl"] == "https://cdn.acme.example/logo.png"
    assert stored["e1"]["fields"] == [
        {"label": "HQ", "value": "San Francisco"},
        {"label": "Founded", "value": "2014"},
    ]
    assert "url" not in stored["e2"]


def test_stream_picks_up_sources_appended_between_frames() -> None:
    stream = AnswerStream("ans", LITTLEPRESS_CATALOG_ID, format="lp-mdx", sources=[], min_interval=0)
    stream.feed("News ")
    assert stream.sources is not None
    stream.sources.append(_sources()[0])
    frames = stream.feed('<cite source="s1"/>.')
    assert any(span.get("cite", {}).get("sourceId") == "s1" for frame in frames
               for component in frame.get("updateComponents", {}).get("components", [])
               for span in component.get("content", []))


def test_stream_picks_up_a_source_edited_between_frames() -> None:
    """A replacement that keeps the list's identity and length still reaches the core.

    The stream fingerprints its options to decide whether to hand them to the core again. A
    fingerprint of ``id()`` and ``len()`` would miss this edit and keep answering with the
    source it was built with.
    """
    stream = AnswerStream(
        "ans", LITTLEPRESS_CATALOG_ID, format="lp-mdx", sources=_sources()[:1], min_interval=0
    )
    stream.feed("News ")
    assert stream.sources is not None
    edited = _sources()[0].model_copy(update={"title": "Restated Q4 Earnings"})
    stream.sources[0] = edited
    frames = stream.feed('<cite source="s1"/>.')
    written = [
        entry
        for frame in frames
        for message in [frame.get("updateDataModel", {})]
        if message.get("path") == "/answer/sources"
        for entry in message.get("value") or []
    ]
    assert [entry.get("title") for entry in written] == ["Restated Q4 Earnings"], written


def test_stream_rejoins_emoji_split_across_two_deltas() -> None:
    """A UTF-16 surrogate pair split across two deltas repairs itself on the second delta."""
    stream = AnswerStream("ans", LITTLEPRESS_CATALOG_ID, format="markdown", min_interval=0)
    first = stream.feed("hi \ud83d")
    second = stream.feed("\ude00 there")
    end = stream.finish()
    components: dict[str, dict[str, Any]] = {}
    for frame in (*first, *second, *end):
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                components[comp["id"]] = comp
    assert components["b1"]["content"] == [{"text": "hi \U0001f600 there"}]

    # Also verify empty delta in between and back-to-back split pairs.
    chain = AnswerStream("ans2", LITTLEPRESS_CATALOG_ID, format="markdown", min_interval=0)
    frames = [
        *chain.feed("a \ud83d"),
        *chain.feed(""),
        *chain.feed("\ude00\ud83d"),
        *chain.feed("\ude01"),
        *chain.finish(),
    ]
    comps2: dict[str, dict[str, Any]] = {}
    for frame in frames:
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                comps2[comp["id"]] = comp
    assert comps2["b1"]["content"] == [{"text": "a \U0001f600\U0001f601"}]


def test_stream_resends_frame_after_typesetter_callback_raises() -> None:
    """When a callback raises on one frame, the next frame still emits those components."""
    from littlepress_generation.answer.typeset import MathTypesetter, Typeset

    class FlakyTypesetter(MathTypesetter):
        def __init__(self) -> None:
            self.fail = True

        def typeset(self, tex: str, display: bool) -> Typeset:
            if self.fail:
                raise RuntimeError("transient typesetter error")
            return Typeset(
                status="ok",
                code="",
                width=10.0,
                height=8.0,
                depth=2.0,
                paths="f M 0 0 L 1 1 Z",
                glyphs=(),
            )

    ts = FlakyTypesetter()
    stream = AnswerStream(
        "ans", LITTLEPRESS_CATALOG_ID, format="lp-mdx", typesetter=ts, min_interval=0
    )
    components: dict[str, dict[str, Any]] = {}
    for frame in stream.feed("Intro.\n\n"):
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                components[comp["id"]] = comp

    with pytest.raises(RuntimeError, match="transient typesetter error"):
        stream.feed("Formula $x^2$ here.\n")

    ts.fail = False
    for frame in stream.finish():
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                components[comp["id"]] = comp

    assert "b2" in components, f"frame lost after callback error: {components}"
    assert any("math" in span for span in components["b2"].get("content", []))


def test_stream_resends_frame_after_highlighter_callback_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When the code highlighter raises on one frame, the next frame still emits those components."""
    from littlepress_generation.answer import _core as answer_core
    from littlepress_generation.answer import streaming as answer_streaming

    should_fail = True
    original = answer_core.highlight_callback

    def flaky_highlight(code: str, language: str) -> str | None:
        if should_fail:
            raise RuntimeError("transient highlighter error")
        return original(code, language)

    monkeypatch.setattr(answer_streaming, "highlight_callback", flaky_highlight)
    stream = AnswerStream("ans", LITTLEPRESS_CATALOG_ID, format="markdown", min_interval=0)
    components: dict[str, dict[str, Any]] = {}
    for frame in stream.feed("Intro.\n\n"):
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                components[comp["id"]] = comp

    with pytest.raises(RuntimeError, match="transient highlighter error"):
        stream.feed("```python\nx = 1\n```\n\nAfter.\n")

    should_fail = False
    for frame in stream.finish():
        body = frame.get("createSurface") or frame.get("updateComponents")
        if body:
            for comp in body.get("components", []):
                components[comp["id"]] = comp

    assert "b2" in components and components["b2"]["component"] == "LPCodeBlock_Default"
    assert "b3" in components


def test_streaming_mid_stream_truncation_and_replay_equivalence() -> None:
    full = 'Revenue rose 14% <cite source="s1"/> at <entity id="e1">Acme</entity> <cite source="s2,s1"/>.'

    # While streaming, last content paragraph before appended SourcesPanel still carries streaming=True
    mid = _compile('Revenue rose 14% <cite source="s1"/> and more', done=False)
    mid_create = _create(mid)
    mid_comps = {c["id"]: c for c in mid_create["components"]}
    assert mid_comps["root"]["children"][-1] == "sources"
    content_block = mid_comps[mid_comps["root"]["children"][-2]]
    assert content_block.get("streaming") is True

    # Mid-stream cut inside tags does not crash or emit raw incomplete tag markup
    for cut in range(1, len(full)):
        partial = _compile(full[:cut], done=False)
        partial_create = _create(partial)
        text_out = "".join(
            s["text"]
            for c in partial_create["components"]
            if c["component"] == "LPRichText_Default"
            for s in c["content"]
        )
        assert "<cite" not in text_out
        assert "<entity" not in text_out

    # Final truncated text degrades gracefully without dropping words
    trunc = _compile('Check <entity id="e1">Partial name and <cite source="s1', done=True)
    trunc_codes = {d["code"] for d in trunc["diagnostics"]}
    assert "truncated_tag" in trunc_codes or "unclosed_tag" in trunc_codes

    # Token-by-token AnswerStream replay matches one-shot compile_answer(..., done=True)
    stream = AnswerStream(
        "surface.cite-replay",
        LITTLEPRESS_CATALOG_ID,
        clock=lambda: 100.0,
        min_interval=0.0,
        format="lp-mdx",
        sources=_sources(),
        entities=_entities(),
    )
    streamed_messages: list[dict[str, Any]] = []
    for chunk in [full[i : i + 7] for i in range(0, len(full), 7)]:
        streamed_messages.extend(stream.feed(chunk))
    streamed_messages.extend(stream.finish())

    stream_comps, stream_data = fold_messages(streamed_messages)
    oneshot = compile_answer(
        full,
        surface_id="surface.cite-replay",
        catalog_id=LITTLEPRESS_CATALOG_ID,
        done=True,
        format="lp-mdx",
        sources=_sources(),
        entities=_entities(),
    )
    oneshot_comps, oneshot_data = fold_messages(oneshot["messages"])
    assert {c["id"]: c for c in stream_comps} == {c["id"]: c for c in oneshot_comps}
    assert stream_data == oneshot_data


def test_compile_answer_artifact_round_trips_sources_and_entities() -> None:
    request = AnswerCompileRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "req_cite_art_1",
            "surface_id": "surface.cite-art-1",
            "revision": 1,
            "answer": 'Summary for <entity id="e1"/> <cite source="s1"/>.',
            "done": True,
            "locale": "en-US",
            "format": "lp-mdx",
            "sources": [s.model_dump(mode="json", exclude_none=True) for s in _sources()],
            "entities": [e.model_dump(mode="json", exclude_none=True) for e in _entities()],
        }
    )
    artifact = compile_answer_artifact(request)
    create = artifact["messages"][0]["createSurface"]
    assert [s["id"] for s in create["dataModel"]["answer"]["sources"]] == ["s1"]
    assert list(create["dataModel"]["answer"]["entities"].keys()) == ["e1"]
    assert any(c["component"] == "SourcesPanel_Default" for c in create["components"])


def test_gfm_table_and_table_cell_compile_cite_and_entity_without_error() -> None:
    answer = (
        "Overview before table.\n\n"
        "| Company | Summary |\n"
        "| --- | --- |\n"
        '| <entity id="e1">Model Alias</entity> | Grew 14% <cite source="s1"/> |\n\n'
        "<table>\n"
        "  <table-row header><table-cell>Item</table-cell><table-cell>Note</table-cell></table-row>\n"
        '  <table-row><table-cell><entity id="e2"/></table-cell><table-cell>Verified <cite source="s2"/></table-cell></table-row>\n'
        "</table>\n\n"
        "Closing paragraph."
    )
    request = AnswerCompileRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "req_cite_table_1",
            "surface_id": "surface.cite-table-1",
            "revision": 1,
            "answer": answer,
            "done": True,
            "locale": "en-US",
            "format": "lp-mdx",
            "sources": [s.model_dump(mode="json", exclude_none=True) for s in _sources()],
            "entities": [e.model_dump(mode="json", exclude_none=True) for e in _entities()],
        }
    )
    artifact = compile_answer_artifact(request)
    create = artifact["messages"][0]["createSurface"]
    assert [s["id"] for s in create["dataModel"]["answer"]["sources"]] == ["s1", "s2"]
    assert list(create["dataModel"]["answer"]["entities"].keys()) == ["e1", "e2"]
    tables = [c for c in create["components"] if c["component"] == "LPTable_Default"]
    assert len(tables) == 2
    gfm_row = tables[0]["rows"][0]
    assert any(
        span.get("entity", {}).get("entityId") == "e1" and span["text"] == "Acme Corp"
        for span in gfm_row[0]["content"]
    )
    assert any(span.get("cite", {}).get("sourceId") == "s1" for span in gfm_row[1]["content"])
    mdx_row = tables[1]["rows"][0]
    assert any(
        span.get("entity", {}).get("entityId") == "e2" and span["text"] == "Kyoto Station"
        for span in mdx_row[0]["content"]
    )
    assert any(span.get("cite", {}).get("sourceId") == "s2" for span in mdx_row[1]["content"])


def test_code_and_file_sources_compile_with_optional_url_and_preview() -> None:
    sources = [
        AnswerSource(
            id="c1",
            kind="code",
            title="JWT expiry guard",
            path="src/auth/jwt.ts",
            line_start=42,
            line_end=44,
            preview="export function verifyExp(exp: number) {\n  return Date.now() < exp * 1000;\n}\n",
            preview_start_line=41,
            url="https://例え。jp/repo/jwt.ts#L42-L44",
        ),
        AnswerSource(
            id="c2",
            kind="code",
            title="Local formatter",
            path="pkg/fmt.go",
            line_start=12,
        ),
        AnswerSource(
            id="f1",
            kind="file",
            title="Q4 Launch Plan",
            file_name="Q4-plan.pdf",
            path="docs/plans/Q4-plan.pdf",
            excerpt="Rollout begins in November.",
        ),
    ]
    bundle = _compile(
        'Token checks live in <cite source="c1,c2"/> per <cite source="f1"/>.',
        sources=sources,
        entities=[],
    )
    assert bundle["diagnostics"] == []
    create = _create(bundle)
    stored = create["dataModel"]["answer"]["sources"]
    assert [(s["id"], s["kind"], s["index"]) for s in stored] == [
        ("c1", "code", 1),
        ("c2", "code", 2),
        ("f1", "file", 3),
    ]
    assert stored[0]["url"] == "https://xn--r8jz45g.jp/repo/jwt.ts#L42-L44"
    assert stored[0]["path"] == "src/auth/jwt.ts"
    assert stored[0]["lineStart"] == 42 and stored[0]["lineEnd"] == 44
    assert stored[0]["previewStartLine"] == 41 and "verifyExp" in stored[0]["preview"]
    assert "url" not in stored[1]
    assert "preview" not in stored[1]
    assert stored[2]["fileName"] == "Q4-plan.pdf"
    assert stored[2]["path"] == "docs/plans/Q4-plan.pdf"
    assert "url" not in stored[2]
