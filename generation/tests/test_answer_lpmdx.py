"""LP-MDX answers: Markdown plus component tags, compiled to the components every client draws."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_contracts.contracts import AnswerAction, AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.markdown import ANSWER_COMPONENTS, Compiled
from littlepress_generation.answer.mdx import (
    CONTROL_COMPONENTS,
    FORM,
    LPMDX_COMPONENTS,
    Tag,
    parse_tag,
    scan,
)
from littlepress_generation.answer.streaming import AnswerStream, compile_partial

FIXTURES = Path(__file__).resolve().parent / "fixtures/answer"
#: Components the renderers hold while ``answerState`` is ``streaming``; sent as written.
INERT_UNTIL_DONE = CONTROL_COMPONENTS | {FORM}
CATALOG = "https://littlepress.ai/catalogs/base"
ACTIONS = [AnswerAction.model_validate({
    "name": "confirm_order", "risk": "medium", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["id"],
                       "properties": {"id": {"type": "string"}, "qty": {"type": "integer", "minimum": 1}}},
})]

def test_open_tail_transforms_only_unfinished_text() -> None:
    from littlepress_generation.answer.mdx import compile_lpmdx

    for final, expected in ((False, "tail: growing"), (True, "growing")):
        compiled = compile_lpmdx("growing", final=final, open_tail=lambda text: f"tail: {text}")
        assert compiled.components["b1"]["content"] == [{"text": expected}]


MIXED = """# Two plans

Plan A is **cheaper**; see <Link url="https://example.com/plans">the <italic>full</italic> terms</Link>.

<card padding="lg" background="muted">
  <title size="lg">Plan A</title>
  <text>Fixed monthly payment of <bold>$3,416</bold>.</text>
  <row gap="sm"><badge color="success">Recommended</badge><icon name="circle-check" color="positive"/></row>
  <button action="confirm_order" payload='{"id": "A", "qty": 1}' intent="accent">Choose Plan A</button>
</card>

<grid columns="2">
  <card><caption>Rate</caption><text size="lg">3.1%</text></card>
  <card><caption>Term</caption><text size="lg">30 years</text></card>
</grid>

<list ordered>
  <list-item>Check your income</list-item>
  <list-item checked="true">Sign the form</list-item>
</list>

<table>
  <table-row header><table-cell>Plan</table-cell><table-cell>Interest</table-cell></table-row>
  <table-row><table-cell>A</table-cell><table-cell>$429,860</table-cell></table-row>
  <table-row><table-cell colSpan="2">Rates as of today</table-cell></table-row>
</table>

<widget>An unknown tag keeps its words.</widget>

<image src="https://example.com/chart.png" alt="Payment chart" ratio="wide"/>

<divider/>

`<card>` in code and \\<card> escaped stay text.

```html
<card>inside a fence</card>
```

That is all.
"""


#: The Host data includes the paths used by image bindings.
DATA: dict[str, Any] = {"plans": [{"name": "A", "chart": "https://example.com/chart.png"}],
                        "insecure": "http://example.com/a.png"}


def _compile(text: str, *, final: bool = True, actions: list[AnswerAction] | None = None,
             data: dict[str, Any] | None = None) -> Compiled:
    return compile_partial(text, final=final, format="lp-mdx", actions=ACTIONS if actions is None else actions,
                           data=DATA if data is None else data)


def _words(compiled: Compiled, block_id: str) -> str:
    return "".join(span["text"] for span in compiled.components[block_id]["content"])


def _subtree(components: dict[str, dict[str, Any]], block_id: str) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    pending = [block_id]
    while pending:
        component = components[pending.pop()]
        found[component["id"]] = component
        children = component.get("children")
        if isinstance(children, list):
            pending.extend(children)
    return found


def test_markdown_answers_match_recorded_artifacts() -> None:
    # Recorded partial and finished artifacts, including LP-MDX tags shown as literal text.
    goldens = json.loads((FIXTURES / "markdown-goldens.json").read_text())
    for case in goldens["cases"]:
        body = {"contract_version": "1.0", "request_id": f"req_{case['answer']}_{case['cut']}",
                "surface_id": f"ans_{case['answer']}", "revision": case["cut"],
                "answer": goldens["answers"][case["answer"]][:case["cut"]], "done": case["done"], "locale": "en-US"}
        assert compile_answer_artifact(AnswerCompileRequest.model_validate(body)) == case["artifact"]
        explicit = AnswerCompileRequest.model_validate({**body, "format": "markdown", "actions": [], "data": {"a": 1}})
        assert compile_answer_artifact(explicit) == case["artifact"]


def test_each_phase_one_tag_becomes_its_component() -> None:
    compiled = _compile(MIXED)
    got = compiled.components
    assert compiled.diagnostics == [{
        "code": "unknown_tag", "path": "/answer",
        "message": "line 28, column 1: <widget> is not an LP-MDX tag; its text is shown instead"}]
    assert got["b1"]["role"] == "title"
    assert got["b2"]["content"] == [
        {"text": "Plan A is "}, {"text": "cheaper", "marks": ["bold"]}, {"text": "; see "},
        {"text": "the ", "action": {"functionCall": {"call": "openUrl", "args": {"url": "https://example.com/plans"}}}},
        {"text": "full", "marks": ["italic"],
         "action": {"functionCall": {"call": "openUrl", "args": {"url": "https://example.com/plans"}}}},
        {"text": " terms", "action": {"functionCall": {"call": "openUrl", "args": {"url": "https://example.com/plans"}}}},
        {"text": "."}]
    assert {k: got["b3"][k] for k in ("component", "tone", "padding")} == {
        "component": "LPCard_Default", "tone": "tonal", "padding": "spacious"}
    assert got["b3.h1"] == {"id": "b3.h1", "component": "LPRichText_Default", "role": "title",
                            "content": [{"text": "Plan A"}], "headingLevel": 1}
    assert got["b3.p1"]["content"][1] == {"text": "$3,416", "marks": ["bold"]}
    assert got["b3.s1"]["axis"] == "horizontal" and got["b3.s1"]["children"] == ["b3.s1.x1", "b3.s1.n1"]
    assert got["b3.s1.x1"] == {"id": "b3.s1.x1", "component": "LPChip_Default", "label": "Recommended", "tone": "positive"}
    assert got["b3.s1.n1"] == {"id": "b3.s1.n1", "component": "LPIcon_Default", "name": "circle-check", "size": "md",
                               "tone": "positive", "decorative": True}
    assert got["b3.u1"] == {"id": "b3.u1", "component": "LPButton_Default", "label": "Choose Plan A", "intent": "accent",
                            "tapAction": {"event": {"name": "confirm_order", "context": {
                                "_littlepress": {"handler": "host", "risk": "medium", "loadingBehavior": "component",
                                                 "invokesModel": False}, "id": "A", "qty": 1}}}}
    assert got["b4"]["component"] == "LPGrid_Default" and got["b4"]["columns"] == 2
    assert [got[child]["component"] for child in got["b4"]["children"]] == ["LPCard_Default", "LPCard_Default"]
    assert got["b4.k1.p1"]["role"] == "caption" and got["b4.k1.p2"]["role"] == "heading"
    assert got["b5"] == {"id": "b5", "component": "LPList_Default", "ordered": True, "start": 1,
                         "children": ["b5.i1", "b5.i2"]}
    assert got["b5.i2"]["checked"] is True and _words(compiled, "b5.i1.p1") == "Check your income"
    assert got["b6"]["header"] == [[{"content": [{"text": "Plan"}]}, {"content": [{"text": "Interest"}]}]]
    assert got["b6"]["rows"][1] == [{"content": [{"text": "Rates as of today"}], "colSpan": 2}]
    assert _words(compiled, "b7") == "An unknown tag keeps its words."
    assert got["b8"] == {"id": "b8", "component": "LPImage_Default", "source": {"path": "/answer/images/b8"},
                         "alt": "Payment chart", "ratio": "wide"}
    assert compiled.data == {"answer": {"images": {"b8": "https://example.com/chart.png"}}}
    assert got["b9"] == {"id": "b9", "component": "LPDivider_Default", "emphasis": "normal"}
    assert _words(compiled, "b10") == "<card> in code and <card> escaped stay text."
    assert got["b11"]["code"] == "<card>inside a fence</card>\n"
    assert _words(compiled, "b12") == "That is all."


def test_the_compiled_lpmdx_answer_passes_the_catalog_and_names_its_format() -> None:
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 1, "answer": MIXED,
        "done": True, "locale": "en-US", "format": "lp-mdx", "actions": [a.model_dump() for a in ACTIONS],
        "data": DATA})
    artifact = compile_answer_artifact(request)
    SurfaceArtifact.model_validate(artifact)
    assert artifact["authoring"]["id"] == "littlepress.answer-lp-mdx"
    assert [d["code"] for d in artifact["diagnostics"]] == ["unknown_tag"]
    create = artifact["messages"][0]["createSurface"]
    assert create["dataModel"]["answer"] == {"images": {"b8": "https://example.com/chart.png"}}
    assert {c["component"] for c in create["components"]} <= ANSWER_COMPONENTS | LPMDX_COMPONENTS
    # A clean answer carries no diagnostics at all.
    clean = compile_answer_artifact(request.model_copy(update={"answer": "<text>Fine.</text>"}))
    assert "diagnostics" not in clean


@pytest.mark.parametrize(("text", "code", "shown"), [
    ("<widget>Inner **words**</widget>", "unknown_tag", "Inner words"),
    ('<card shadow="lg">\n<text>Hi</text>\n</card>', "invalid_attribute", "Hi"),
    ('<card padding="12px">\n<text>Hi</text>\n</card>', "invalid_attribute", "Hi"),
    ('<grid columns="5">\n<card><text>A</text></card>\n</grid>', "invalid_attribute", "A"),
    ('<grid>\n<grid-item span="5"><text>A</text></grid-item>\n</grid>', "invalid_attribute", "A"),
    ("<grid-item>Cell</grid-item>", "misplaced_tag", "Cell"),
    ("<grid>\n<card>\n<grid-item>Deep</grid-item>\n</card>\n</grid>", "misplaced_tag", "Deep"),
    ('<icon name="not-an-icon"/>', "invalid_attribute", None),
    ('<button action="confirm_order" onClick={() => go()}>Go</button>', "expression_attribute", "Go"),
    ('<button action="confirm_order" payload=\'{"id": "A"}\' disabled="maybe">Go</button>', "invalid_attribute", "Go"),
    ('<button action="delete_all" payload=\'{"id": "A"}\'>Delete</button>', "undeclared_action", "Delete"),
    ('<button action="confirm_order" payload=\'{"qty": 1}\'>Go</button>', "invalid_payload", "Go"),
    ('<button action="confirm_order" payload=\'{"id": "A", "qty": 0}\'>Go</button>', "invalid_payload", "Go"),
    ("<button action=\"confirm_order\" payload='{id: 1}'>Go</button>", "invalid_payload", "Go"),
    ('<button action="confirm_order" payload=\'{"id": {"nested": 1}}\'>Go</button>', "invalid_payload", "Go"),
    ('<image src="data:text/plain,not-an-image" alt="Alt words"/>', "unsafe_image", "Alt words"),
    ('<image src="/missing/photo" alt="Alt words"/>', "image_source_not_allowed", "Alt words"),
    ("<list>\nloose\n<list-item>a</list-item>\n</list>", "misplaced_tag", "loose a"),
    ("<list-item>alone</list-item>", "misplaced_tag", "alone"),
    ("<card>\n<text>Hi <bold>there</card>", "misnested_tag", "Hi there"),
    ("<card>\n<text>Never closed</text>", "unclosed_tag", "Never closed"),
    ("Some </card> stray", "stray_close_tag", "Some  stray"),
    ("import Thing from 'thing'", "unsupported_syntax", "import Thing from 'thing'"),
    ("Status: <badge>Done</badge> today", "misplaced_tag", "Status: Done today"),
    ("Use <b>raw</b> HTML", "unknown_tag", "Use raw HTML"),
])
def test_a_tag_that_cannot_be_drawn_falls_back_to_its_text_and_leaves_the_rest_alone(
        text: str, code: str, shown: str | None) -> None:
    compiled = _compile(f"Before.\n\n{text}\n\nAfter.")
    assert code in [diagnostic["code"] for diagnostic in compiled.diagnostics]
    assert all(diagnostic["path"] == "/answer" for diagnostic in compiled.diagnostics)
    assert _words(compiled, compiled.top[0]) == "Before."
    assert _words(compiled, compiled.top[-1]) == "After."
    middle = compiled.top[1:-1]
    components = {compiled.components[child]["component"] for block in middle
                  for child in _subtree(compiled.components, block)}
    assert "LPButton_Default" not in components and "LPImage_Default" not in components
    words = " ".join(" ".join(span["text"] for span in component.get("content", []))
                     for block in middle for component in _subtree(compiled.components, block).values())
    if shown is None:
        assert not words.strip()
    else:
        assert " ".join(words.split()) == " ".join(shown.split())
    # Only the rule and place are named, never what the attributes held.
    for value in ("12px", "example.com", "delete_all", "confirm_order", "go()", '"qty"', '{"nested', "{id"):
        assert value not in json.dumps(compiled.diagnostics), value


def test_a_grid_takes_four_columns_and_its_cells_span_columns_and_rows() -> None:
    compiled = _compile("""<grid columns="4" gap="sm">
<grid-item span="2" rowSpan="2">
<card><title size="sm">Big</title><text>Body</text></card>
</grid-item>
<card><text>A</text></card>
<grid-item visible="false">
<text>B1</text>
<text>B2</text>
</grid-item>
<grid-item span="4"><text>Wide</text></grid-item>
</grid>""")
    assert compiled.diagnostics == []
    grid = compiled.components["b1"]
    assert (grid["columns"], grid["gap"]) == (4, "sm")
    # A cell with one block is that block; a cell with more stacks them in a column.
    big, plain, both, wide = grid["children"]
    assert compiled.components[big]["component"] == "LPCard_Default"
    assert compiled.components[both]["component"] == "LPStack_Default"
    assert compiled.components[both]["axis"] == "vertical" and len(compiled.components[both]["children"]) == 2
    assert compiled.components[both]["visible"] is False
    assert grid["itemSpans"] == [{"columns": 2, "rows": 2}, {}, {}, {"columns": 4}]
    # A grid with no spanning cell sends no spans, and a span is cut to the grid's columns.
    plain_grid = _compile("<grid>\n<grid-item><text>A</text></grid-item>\n<text>B</text>\n</grid>").components["b1"]
    assert "itemSpans" not in plain_grid and len(plain_grid["children"]) == 2
    cut = _compile('<grid columns="2">\n<grid-item span="4" rowSpan="3"><text>A</text></grid-item>\n</grid>')
    assert cut.components["b1"]["itemSpans"] == [{"columns": 2, "rows": 3}]


def test_a_flow_is_a_masonry_whose_items_take_the_full_width_or_an_aspect_ratio() -> None:
    compiled = _compile("""<flow columns="3" gap="sm">
<flow-item aspectRatio="portrait"><card><text>Tall</text></card></flow-item>
<card><text>Plain</text></card>
<flow-item span="2">
<text>Wide</text>
<text>More</text>
</flow-item>
</flow>""")
    assert compiled.diagnostics == []
    flow = compiled.components["b1"]
    assert (flow["component"], flow["columns"], flow["gap"], flow["minItemWidth"]) == ("LPFlow_Default", 3, "sm", "medium")
    assert flow["itemLayouts"] == [{"aspectRatio": "portrait"}, {}, {"fullWidth": True}]
    assert compiled.components[flow["children"][2]]["component"] == "LPStack_Default"
    assert "itemLayouts" not in _compile("<flow>\n<card><text>A</text></card>\n</flow>").components["b1"]
    for text in ('<flow columns="5">\n<text>A</text>\n</flow>', '<flow>\n<flow-item aspectRatio="1 / 1"><text>A</text></flow-item>\n</flow>',
                 "<grid>\n<flow-item><text>A</text></flow-item>\n</grid>", "<flow>\n<grid-item><text>A</text></grid-item>\n</flow>"):
        assert _compile(text).diagnostics, text


@pytest.mark.parametrize("tag", ("grid", "flow"))
def test_layout_item_preserves_the_visibility_of_its_only_child(tag: str) -> None:
    compiled = _compile(
        f'<{tag}><{tag}-item visible="/data/show">'
        '<text visible="false">Hidden detail</text>'
        f'</{tag}-item></{tag}>',
        data={"show": True},
    )
    assert compiled.diagnostics == []
    layout = compiled.components[compiled.top[0]]
    item = compiled.components[layout["children"][0]]
    assert item["visible"] == {"path": "/data/show"}
    assert compiled.components[item["children"][0]]["visible"] is False


def test_a_spacer_in_a_row_pushes_the_groups_around_it_apart_and_draws_nothing() -> None:
    def row(text: str) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
        compiled = _compile(text)
        assert compiled.diagnostics == []
        return compiled.components[compiled.top[0]], compiled.components

    pair, _ = row("<row>\n<text>Total</text>\n<spacer/>\n<text>$5</text>\n</row>")
    assert (pair["justify"], pair["gap"], len(pair["children"])) == ("between", "sm", 2)
    # Groups of several blocks keep together and lean to their side; minSize is the least gap between groups.
    groups, components = row('<row gap="xs">\n<icon name="circle-check"/>\n<text>Paid</text>\n<spacer minSize="lg"/>\n'
                             '<badge>Done</badge>\n<button copy="x">Copy</button>\n</row>')
    assert (groups["justify"], groups["gap"]) == ("between", "lg")
    first, last = (components[child] for child in groups["children"])
    assert (first["justify"], first["gap"], len(first["children"])) == ("start", "xs", 2)
    assert (last["justify"], last["gap"], len(last["children"])) == ("end", "xs", 2)
    assert row("<row>\n<spacer/>\n<button copy=\"x\">Go</button>\n</row>")[0]["justify"] == "end"
    assert row("<row>\n<spacer/>\n<text>Mid</text>\n<spacer/>\n</row>")[0]["justify"] == "center"
    # Outside a row a spacer has nothing to push, and no spacer is ever a component.
    column = _compile("<col>\n<text>A</text>\n<spacer/>\n<text>B</text>\n</col>")
    assert [c["component"] for c in column.components.values()].count("LPStack_Default") == 1
    assert _compile('<row><spacer minSize="huge"/><text>A</text></row>').diagnostics[0]["code"] == "invalid_attribute"


def test_spacers_align_the_groups_that_render() -> None:
    compiled = _compile("<row><spacer/><text>Title</text><spacer/><col/></row>")
    row = compiled.components[compiled.top[0]]
    assert row["justify"] == "center"
    assert len(row["children"]) == 1


def test_attributes_the_renderers_cannot_draw_yet_are_ignored_with_a_note() -> None:
    compiled = _compile('<label htmlFor="x">Soft words</label>\n\n<badge pill>Tag</badge>\n\n'
                        '<checkbox bind="/data/done" lineThrough>Done</checkbox>')
    assert [c["component"] for c in compiled.components.values()] == [
        "LPRichText_Default", "LPChip_Default", "LPCheckbox_Default"]
    assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in compiled.diagnostics] == [
        ("ignored_attribute", "(htmlFor)"), ("ignored_attribute", "(pill)")]
    assert compiled.components["b3"]["lineThrough"] is True


def test_a_tag_cut_off_at_the_end_is_dropped_once_the_answer_is_done() -> None:
    for tail, code in (('<card padding="m', "truncated_tag"), ("<bad", "truncated_tag"), ("<T", None)):
        compiled = _compile("Before.\n\n" + tail)
        assert [d["code"] for d in compiled.diagnostics] == ([code] if code else [])
        # A `<` that could not start a known tag is ordinary text.
        assert [_words(compiled, block) for block in compiled.top] == (["Before."] if code else ["Before.", "<T"])


def test_tags_inside_code_or_escaped_are_text_and_lone_angle_brackets_are_not_tags() -> None:
    compiled = _compile("a < b, x<y, <https://example.com>, `<card>`, \\<card>\n\n~~~\n<card>\n~~~")
    assert compiled.diagnostics == []
    assert _words(compiled, "b1") == "a < b, x<y, https://example.com, <card>, <card>"
    assert compiled.components["b2"]["code"] == "<card>\n"
    tags = [item for item in scan('<card a="1" b c=\'2\'>').items if isinstance(item, Tag)]
    assert [(tag.kind, tag.attrs) for tag in tags] == [("open", {"a": "1", "b": True, "c": "2"})]
    assert parse_tag("<card pad", 0)[0] == "partial" and parse_tag("<a@b.com>", 0)[0] == "invalid"


def test_buttons_are_sent_while_streaming_and_the_renderers_hold_their_taps_until_done() -> None:
    text = '<row>\n<button action="confirm_order" payload=\'{"id": "A"}\'>Choose</button>\n</row>\n\nMore text'
    streaming = _compile(text, final=False)
    done = _compile(text)
    # The button is the same before and after: every renderer ignores taps while
    # /runtimeState/answerState is "streaming", so the compiler does not hold it back.
    assert streaming.top == done.top == ["b1", "b2"]
    assert streaming.components["b1.u1"] == done.components["b1.u1"]
    assert "disabled" not in done.components["b1.u1"]
    surface = compile_answer(text, surface_id="ans", catalog_id=CATALOG, done=False, format="lp-mdx",
                             actions=ACTIONS)["messages"][0]["createSurface"]
    assert surface["dataModel"]["runtimeState"] == {"answerState": "streaming"}


def _as_streamed(components: dict[str, dict[str, Any]], block_id: str) -> dict[str, dict[str, Any]]:
    """The block as the stream shows it before the answer is done: exactly as the finished answer
    holds it, since the renderers, not the compiler, hold controls and forms while streaming."""

    return _subtree(components, block_id)


def _cut_points(text: str) -> list[int]:
    # Every position, which includes cuts inside tag names, attribute quotes and closing tags.
    return list(range(len(text) + 1))


def test_streaming_never_shows_half_a_component_and_ends_as_one_compile_does() -> None:
    final = _compile(MIXED)
    tag_names = ("<car", '"lg', "</car", "<image src=\"https://exa", "</table-ro", "<list-item>Check")
    covered = {name: False for name in tag_names}
    for cut in _cut_points(MIXED):
        partial = _compile(MIXED[:cut], final=False)
        for name in tag_names:
            covered[name] |= MIXED[:cut].endswith(name)
        assert partial.diagnostics == [] or [d["code"] for d in partial.diagnostics] == ["unknown_tag"]
        # Each block shown is complete: it is already what the finished answer holds, apart
        # from the open Markdown block at the end.
        settled = partial.top[:-1] if partial.open_last else partial.top
        for block in settled:
            assert _subtree(partial.components, block) == _as_streamed(final.components, block), (cut, block)
        if partial.open_last and partial.top:
            open_block = partial.components[partial.top[-1]]
            assert open_block["component"] not in LPMDX_COMPONENTS
    assert all(covered.values())


def _fold(messages: list[dict[str, Any]], state: dict[str, Any]) -> None:
    for message in messages:
        if "createSurface" in message:
            state["components"] = {c["id"]: c for c in message["createSurface"]["components"]}
            state["data"] = json.loads(json.dumps(message["createSurface"]["dataModel"]))
        elif "updateComponents" in message:
            state["components"].update({c["id"]: c for c in message["updateComponents"]["components"]})
        elif "updateDataModel" in message:
            *parents, last = message["updateDataModel"]["path"].strip("/").split("/")
            target = state["data"]
            for part in parents:
                target = target.setdefault(part, {})
            if message["updateDataModel"]["value"] is None:
                # A null value deletes the field, as every renderer does.
                target.pop(last, None)
            else:
                target[last] = message["updateDataModel"]["value"]


@pytest.mark.parametrize("step", [1, 3, 7, 23])
def test_a_streamed_answer_ends_with_the_tree_of_a_one_shot_compile(step: int) -> None:
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", actions=ACTIONS, data=DATA)
    state: dict[str, Any] = {}
    for start in range(0, len(MIXED), step):
        _fold(stream.feed(MIXED[start:start + step]), state)
    _fold(stream.finish(), state)
    one_shot = compile_answer(MIXED, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", actions=ACTIONS,
                              data=DATA)
    create = one_shot["messages"][0]["createSurface"]
    reachable = _subtree(state["components"], "root")
    assert reachable == {c["id"]: c for c in create["components"]}
    assert state["data"] == create["dataModel"]


def test_the_answer_so_far_shows_text_before_an_open_tag_and_nothing_of_the_tag() -> None:
    for tail in ("<car", "<card", '<card padding="', '<card padding="lg">\n<text>Hel',
                 '<card padding="lg">\n<text>Hello</text>\n</car'):
        compiled = _compile("Intro.\n\n" + tail, final=False)
        assert compiled.top == ["b1"] and _words(compiled, "b1") == "Intro."
        assert compiled.diagnostics == []
    # An inline tag still open shows its words without the mark, as an open `**` does.
    compiled = _compile("Total: <bold>$80", final=False)
    assert compiled.components["b1"]["content"] == [{"text": "Total: $80"}]
    assert compiled.components["b1"]["streaming"] is True
    compiled = _compile("Total: <bold>$800</bold>", final=False)
    assert compiled.components["b1"]["content"][1] == {"text": "$800", "marks": ["bold"]}


def test_markdown_inside_containers_is_not_read_as_indented_code() -> None:
    compiled = _compile("<card>\n      Deeply indented **text**\n\n      - one\n      - two\n</card>")
    kinds = [compiled.components[child]["component"] for child in compiled.components["b1"]["children"]]
    assert kinds == ["LPRichText_Default", "LPList_Default"]


def test_box_row_col_and_card_map_tokens_onto_stack_and_card() -> None:
    compiled = _compile(
        '<box direction="row" gap="lg" justify="between">\n<text>a</text>\n<text>b</text>\n</box>\n\n'
        '<col padding="sm" background="accent">\n<text>c</text>\n</col>\n\n'
        '<row padding="md" background="success" border="strong" radius="full">\n<text>d</text>\n</row>\n\n'
        '<card background="warning">\n<text>e</text>\n</card>\n\n'
        '<card padding="sm" background="accent" variant="elevated" radius="none">\n<text>f</text>\n</card>')
    got = compiled.components
    assert {k: got["b1"][k] for k in ("component", "axis", "gap", "justify")} == {
        "component": "LPStack_Default", "axis": "horizontal", "gap": "lg", "justify": "between"}
    assert "padding" not in got["b1"] and "background" not in got["b1"]
    # A box with a surface stays a stack: the stack draws padding, background, border and radius.
    assert {k: got["b2"][k] for k in ("component", "axis", "padding", "background")} == {
        "component": "LPStack_Default", "axis": "vertical", "padding": "sm", "background": "accent"}
    assert {k: got["b3"][k] for k in ("component", "axis", "padding", "background", "border", "radius")} == {
        "component": "LPStack_Default", "axis": "horizontal", "padding": "md", "background": "positive",
        "border": "strong", "radius": "full"}
    # A tone on a card is a tinted card; `success` is the catalog's `positive`.
    assert got["b4"]["tone"] == "warning"
    assert {k: got["b5"][k] for k in ("tone", "padding", "variant", "radius")} == {
        "tone": "accent", "padding": "compact", "variant": "elevated", "radius": "none"}
    assert compiled.diagnostics == []


def test_an_answer_with_no_actions_turns_every_button_into_text() -> None:
    compiled = _compile('<button action="confirm_order" payload=\'{"id": "A"}\'>Choose</button>', actions=[])
    assert _words(compiled, "b1") == "Choose"
    assert [d["code"] for d in compiled.diagnostics] == ["undeclared_action"]


def test_an_image_accepts_a_literal_url_or_resolves_its_pointer() -> None:
    literal = _compile('<image src="https://example.com/chart.png" alt="Chart"/>', data={})
    assert literal.components["b1"]["component"] == "LPImage_Default"
    assert literal.data == {"answer": {"images": {"b1": "https://example.com/chart.png"}}}
    assert literal.diagnostics == []
    by_path = _compile('<image src="/plans/0/chart" alt="Chart"/>')
    assert by_path.data == literal.data and by_path.components["b1"]["alt"] == "Chart"
    for source, code in (
        ("/plans/9/chart", "image_source_not_allowed"),
        ("/plans", "image_source_not_allowed"),
        ("/plans/0/name", "unsafe_image"),
        ("./photo.png", "unsafe_image"),
    ):
        unavailable = _compile(f'<image src="{source}" alt="Chart"/>')
        assert _words(unavailable, "b1") == "Chart"
        assert unavailable.data == {}
        assert [d["code"] for d in unavailable.diagnostics] == [code]


@pytest.mark.parametrize(("tag", "code", "shown"), [
    ('<button action="missing" label="Choose a plan"/>', "undeclared_action", ["Choose a plan"]),
    ('<badge color="violet" label="Suggested"/>', "invalid_attribute", ["Suggested"]),
    ('<badge color="violet" label="*New* <b> & [x](y)"/>', "invalid_attribute", ["*New* <b> & [x](y)"]),
    ('<widget title="Shown" note="never shown"/>', "unknown_tag", ["Shown"]),
    ('<badge color="violet" variant="never shown"/>', "invalid_attribute", []),
    ('<button action="missing" payload=\'{"id": "never shown"}\'/>', "undeclared_action", []),
])
def test_a_tag_with_no_content_falls_back_to_its_label_and_nothing_else(
        tag: str, code: str, shown: list[str]) -> None:
    compiled = _compile(f"Before.\n\n{tag}\n\nAfter.")
    assert [_words(compiled, block) for block in compiled.top] == ["Before.", *shown, "After."]
    assert [d["code"] for d in compiled.diagnostics] == [code]
    assert "never shown" not in json.dumps(compiled.components)
    # Diagnostics name the attribute, never its value: not the action, not the label.
    diagnostics = json.dumps(compiled.diagnostics)
    assert "missing" not in diagnostics and "never shown" not in diagnostics and "violet" not in diagnostics
    if shown:
        assert shown[0] not in diagnostics
    # Written inside a sentence, the label takes the tag's place there.
    inline = _compile(f"Pick {tag} now.")
    assert " ".join(_words(inline, "b1").split()) == " ".join(["Pick", *shown, "now."])


# ---------------------------------------------------------------------------------------------
# Props, local actions, visibility, controls, forms and charts.

BOOK = AnswerAction.model_validate({
    "name": "book_trip", "risk": "medium", "loading_behavior": "container", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["name", "date"],
                       "properties": {"source": {"type": "string"}, "name": {"type": "string"},
                                      "date": {"type": "string"}, "city": {"type": "string"},
                                      "seat": {"type": "string"}, "nights": {"type": "integer"},
                                      "notes": {"type": "string"}}},
})
#: A form action whose payload requires a `guest` field.
BOOK_GUEST = AnswerAction.model_validate({
    "name": "book", "risk": "low", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["guest"],
                       "properties": {"guest": {"type": "string"}, "other": {"type": "string"}}},
})
CONTROL_ACTIONS = [*ACTIONS, BOOK, BOOK_GUEST]
CONTROL_DATA: dict[str, Any] = {
    "todo": {"passport": False}, "showMore": False,
    "trip": {"name": "", "seat": "window", "nights": 3},
    "cities": [{"value": "tokyo", "label": "Tokyo"}, {"value": "osaka", "label": "Osaka"}],
    "prices": [{"month": "Jan", "fare": 300, "hotel": 120}, {"month": "Feb", "fare": 280, "hotel": 110}],
    "budget": [{"item": "Fare", "share": 60}, {"item": "Hotel", "share": 40}],
    "code": "TRIP-42", "count": 2, "note": None, "photo": "https://example.com/chart.png",
    "private": {"card": "never shipped"},
}

CONTROLS = """## Plan your trip

<card variant="outline" radius="lg">
  <title size="md" color="accent" align="center">Trip</title>
  <checkbox bind="/data/todo/passport">Renew passport</checkbox>
  <button toggle="/data/showMore" variant="ghost" size="sm">Show details</button>
  <box visible="/data/showMore" padding="sm" background="muted" border="subtle" radius="md">
    <text color="muted">Visa takes two weeks.</text>
  </box>
</card>

<form action="book_trip" payload='{"source": "answer"}' title="Book">
  <input bind="/data/trip/name" name="name" label="Name" placeholder="Your name" required/>
  <date-picker bind="/data/trip/date" name="date" label="Date" min="2026-12-01" max="2027-06-30"/>
  <select bind="/data/trip/city" name="city" label="City" options="/data/cities"/>
  <radio-group bind="/data/trip/seat" name="seat" label="Seat">
    <radio value="window">Window</radio>
    <radio value="aisle">Aisle</radio>
  </radio-group>
  <slider bind="/data/trip/nights" name="nights" label="Nights" min="1" max="14" step="1"/>
  <textarea bind="/data/trip/notes" name="notes" label="Notes" rows="3"/>
  <button submit>Book trip</button>
</form>

<chart type="line" data="/data/prices" xAxis="month" series="fare,hotel" seriesLabels="Fare,Hotel" title="Prices" unit="USD"/>

<pie-chart data="/data/budget" xAxis="item" donut title="Budget"/>

<button copy="/data/code" label="Copy code"/>

<button href="https://example.com/help">Help</button>

<button set="/data/trip/seat" value="aisle" fullWidth>Pick aisle</button>

Done.
"""


def _controls(text: str, *, final: bool = True, data: dict[str, Any] | None = None) -> Compiled:
    return compile_partial(text, final=final, format="lp-mdx", actions=CONTROL_ACTIONS,
                           data=CONTROL_DATA if data is None else data)


def _codes(compiled: Compiled) -> list[str]:
    return [diagnostic["code"] for diagnostic in compiled.diagnostics]


def test_controls_local_actions_visibility_and_charts_compile_to_their_components() -> None:
    compiled = _controls(CONTROLS)
    got = compiled.components
    assert compiled.diagnostics == []
    assert {k: got["b2"][k] for k in ("component", "variant", "radius")} == {
        "component": "LPCard_Default", "variant": "outline", "radius": "lg"}
    assert {k: got["b2.h1"][k] for k in ("tone", "align", "role")} == {"tone": "accent", "align": "center",
                                                                        "role": "heading"}
    assert got["b2.y1"] == {"id": "b2.y1", "component": "LPCheckbox_Default", "fieldId": "passport",
                            "valuePath": "/data/todo/passport", "label": "Renew passport", "disabled": False,
                            "required": False}
    assert got["b2.u1"] == {"id": "b2.u1", "component": "LPButton_Default", "label": "Show details",
                            "intent": "ghost", "size": "sm",
                            "tapAction": {"functionCall": {"call": "toggleLocalFlag", "args": {"path": "/data/showMore"}}}}
    assert got["b2.s1"]["visible"] == {"path": "/data/showMore"}
    assert {k: got["b2.s1"][k] for k in ("padding", "background", "border", "radius")} == {
        "padding": "sm", "background": "muted", "border": "subtle", "radius": "md"}
    assert got["b2.s1.p1"]["tone"] == "muted"

    form = got["b3"]
    assert form["component"] == "LPForm_Default" and form["title"] == "Book" and form["disabled"] is False
    assert form["submitLabel"] == "Book trip"
    assert form["submitAction"] == {"event": {"name": "book_trip", "context": {
        "_littlepress": {"handler": "host", "risk": "medium", "loadingBehavior": "container", "invokesModel": False},
        "source": "answer", "name": {"path": "/data/trip/name"}, "date": {"path": "/data/trip/date"},
        "city": {"path": "/data/trip/city"}, "seat": {"path": "/data/trip/seat"},
        "nights": {"path": "/data/trip/nights"}, "notes": {"path": "/data/trip/notes"}}}}
    assert [got[child]["component"] for child in form["children"]] == [
        "LPInputField_Default", "LPInputField_Default", "LPSelect_Default", "LPChoiceGroup_Default",
        "LPSlider_Default", "LPInputField_Default"]
    assert got["b3.e1"] == {"id": "b3.e1", "component": "LPInputField_Default", "fieldId": "name",
                            "valuePath": "/data/trip/name", "label": "Name", "disabled": False,
                            "value": {"path": "/data/trip/name"}, "inputType": "text", "validation": "none",
                            "required": True, "placeholder": "Your name"}
    assert {k: got["b3.e2"][k] for k in ("inputType", "validation", "min", "max")} == {
        "inputType": "date", "validation": "iso-date", "min": "2026-12-01", "max": "2027-06-30"}
    assert got["b3.o1"]["options"] == {"path": "/data/cities"}
    assert got["b3.r1"]["options"] == {"path": "/answer/options/b3.r1"} and got["b3.r1"]["multiple"] is False
    assert {k: got["b3.j1"][k] for k in ("min", "max", "step")} == {"min": 1, "max": 14, "step": 1}
    assert {k: got["b3.e3"][k] for k in ("inputType", "rows")} == {"inputType": "textarea", "rows": 3}

    assert got["b4"] == {"id": "b4", "component": "InsightChart_LineChart", "items": {"path": "/data/prices"},
                         "labelField": "month", "seriesFields": ["fare", "hotel"], "seriesLabels": ["Fare", "Hotel"],
                         "title": "Prices", "unit": "USD"}
    # Without `series` the chart reads the numeric fields of its first row.
    assert {k: got["b5"][k] for k in ("component", "seriesFields", "variant", "labelField")} == {
        "component": "InsightChart_PieChart", "seriesFields": ["share"], "variant": "donut", "labelField": "item"}
    assert got["b6"]["tapAction"] == {"functionCall": {"call": "copyText", "args": {"text": {"path": "/data/code"}}}}
    assert got["b7"]["tapAction"] == {"functionCall": {"call": "openUrl", "args": {"url": "https://example.com/help"}}}
    assert got["b8"]["tapAction"] == {"functionCall": {"call": "setValue",
                                                       "args": {"path": "/data/trip/seat", "value": "aisle"}}}
    assert got["b8"]["fullWidth"] is True

    # The data model holds what the components use: whole top-level keys of the Host's data,
    # plus the paths only a control declares, at their start values. Nothing else of data.
    assert compiled.data == {
        "answer": {"options": {"b3.r1": [{"value": "window", "label": "Window"}, {"value": "aisle", "label": "Aisle"}]}},
        "data": {"todo": {"passport": False}, "showMore": False,
                 "trip": {"name": "", "seat": "window", "nights": 3, "date": "", "city": "", "notes": ""},
                 "cities": CONTROL_DATA["cities"], "prices": CONTROL_DATA["prices"], "budget": CONTROL_DATA["budget"],
                 "code": "TRIP-42"}}
    assert "never shipped" not in json.dumps(compiled.data)


def test_the_controls_answer_passes_the_catalog_and_the_contract() -> None:
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_c", "surface_id": "ans_c", "revision": 1, "answer": CONTROLS,
        "done": True, "locale": "en-US", "format": "lp-mdx",
        "actions": [a.model_dump() for a in CONTROL_ACTIONS], "data": CONTROL_DATA})
    artifact = compile_answer_artifact(request)
    SurfaceArtifact.model_validate(artifact)
    assert "diagnostics" not in artifact
    create = artifact["messages"][0]["createSurface"]
    assert {c["component"] for c in create["components"]} <= ANSWER_COMPONENTS | LPMDX_COMPONENTS
    assert create["dataModel"]["data"]["trip"]["date"] == ""
    # Container taps are for repeated list rows only, and an answer never makes one.
    assert not any("tapAction" in c for c in create["components"] if c["component"] in ("LPCard_Default",
                                                                                         "LPStack_Default"))
    streaming = compile_answer_artifact(request.model_copy(update={"done": False}))
    SurfaceArtifact.model_validate(streaming)


@pytest.mark.parametrize(("text", "expected"), [
    ('<text color="secondary" textAlign="end">a</text>', {"tone": "muted", "align": "end"}),
    ('<caption color="success">a</caption>', {"tone": "positive"}),
    ('<badge variant="solid" size="sm" color="warning">New</badge>', {"variant": "solid", "size": "sm", "tone": "warning"}),
    ('<divider spacing="lg" emphasis="strong"/>', {"spacing": "lg", "emphasis": "strong"}),
    ('<button href="https://example.com" size="lg" block>Go</button>', {"size": "lg", "fullWidth": True}),
])
def test_style_attributes_map_onto_their_tokens(text: str, expected: dict[str, Any]) -> None:
    compiled = _controls(text)
    assert compiled.diagnostics == []
    component = compiled.components["b1"]
    assert {key: component[key] for key in expected} == expected


def test_a_table_cell_keeps_its_own_alignment() -> None:
    compiled = _controls('<table>\n<table-row><table-cell align="end">1</table-cell>'
                         '<table-cell>2</table-cell></table-row>\n</table>')
    assert compiled.components["b1"]["rows"] == [[{"content": [{"text": "1"}], "align": "end"},
                                                  {"content": [{"text": "2"}]}]]


def test_a_button_may_be_disabled_literally_or_by_a_flag_in_data() -> None:
    compiled = _controls('<button href="https://example.com" disabled>A</button>\n\n'
                         '<button href="https://example.com" disabled="false">B</button>\n\n'
                         '<button toggle="/data/showMore" disabled="/data/todo/passport">C</button>')
    assert [compiled.components[block].get("disabled") for block in compiled.top] == [
        True, False, {"path": "/data/todo/passport"}]
    assert compiled.diagnostics == []


@pytest.mark.parametrize(("text", "code", "attr"), [
    ('<button toggle="/runtimeState/answerState">Flip</button>', "invalid_path", "toggle"),
    ('<button toggle="showMore">Flip</button>', "invalid_path", "toggle"),
    ('<button toggle="/data/">Flip</button>', "invalid_path", "toggle"),
    ('<button toggle="/data/missing">Flip</button>', "undeclared_path", "toggle"),
    ('<button toggle="/data/code">Flip</button>', "invalid_attribute", "toggle"),
    ('<button set="/data/answer/x" value="1">Set</button>', "undeclared_path", "set"),
    ('<button set="/data/count" value="many">Set</button>', "invalid_attribute", "value"),
    ('<button set="/data/count">Set</button>', "invalid_attribute", "value"),
    ('<button set="/data/todo" value="x">Set</button>', "invalid_attribute", "value"),
    ('<button copy="/data/missing">Copy</button>', "undeclared_path", "copy"),
    ('<button copy="/data/count">Copy</button>', "invalid_attribute", "copy"),
    ('<button href="javascript:alert(1)">Open</button>', "unsafe_link", "href"),
    ('<button toggle="/data/showMore" copy="x">Both</button>', "invalid_attribute", "copy"),
    ('<button toggle="/data/showMore" value="x">Flip</button>', "invalid_attribute", "value"),
    ('<button toggle="/data/showMore" disabled="/data/code">Flip</button>', "invalid_attribute", "disabled"),
    ('<button toggle="/data/showMore" disabled="/other">Flip</button>', "invalid_path", "disabled"),
    ('<button toggle="/data/showMore" onClick="flip()">Flip</button>', "invalid_attribute", "onClick"),
    ('<button submit>Send</button>', "misplaced_tag", ""),
])
def test_a_local_action_must_name_a_declared_path_below_data(text: str, code: str, attr: str) -> None:
    compiled = _controls(f"Before.\n\n{text}\n\nAfter.")
    assert _codes(compiled) == [code]
    assert compiled.diagnostics[0]["message"].endswith(f"({attr})" if attr else "instead")
    assert all(c["component"] == "LPRichText_Default" for c in compiled.components.values())
    assert [_words(compiled, block) for block in compiled.top][0] == "Before."
    assert "data" not in compiled.data
    # Never the path, the value or the address the answer wrote.
    for value in ("answerState", "missing", "many", "example.com", "alert", "flip()", "/other"):
        assert value not in json.dumps(compiled.diagnostics), value


def test_set_values_take_the_type_their_target_holds() -> None:
    compiled = _controls('<button set="/data/count" value="3.5">A</button>\n\n'
                         '<button set="/data/showMore" value="true">B</button>\n\n'
                         '<button set="/data/note" value="x">C</button>')
    assert [compiled.components[b]["tapAction"]["functionCall"]["args"]["value"] for b in compiled.top] == [3.5, True, "x"]


def test_a_literal_copy_text_is_copied_as_written() -> None:
    compiled = _controls('<button copy="SAVE10">Copy code</button>')
    assert compiled.components["b1"]["tapAction"] == {"functionCall": {"call": "copyText", "args": {"text": "SAVE10"}}}
    assert "data" not in compiled.data


@pytest.mark.parametrize(("tag", "attr"), [
    ('<card action="confirm_order">\n<text>x</text>\n</card>', "action"),
    ('<box toggle="/data/showMore">\n<text>x</text>\n</box>', "toggle"),
    ('<row href="https://example.com">\n<text>x</text>\n</row>', "href"),
    ('<col copy="x">\n<text>x</text>\n</col>', "copy"),
])
def test_a_card_or_stack_is_never_tappable_in_an_answer(tag: str, attr: str) -> None:
    # LPCard and LPStack take a tapAction only as the root of a repeated list row.
    compiled = _controls(tag)
    assert _codes(compiled) == ["tap_not_allowed"]
    assert compiled.diagnostics[0]["message"].endswith(f"({attr})")
    assert [c["component"] for c in compiled.components.values()] == ["LPRichText_Default"]
    assert _words(compiled, "b1") == "x"


def test_visible_hides_a_component_literally_or_by_a_flag() -> None:
    compiled = _controls('<text visible="false">a</text>\n\n<badge visible>b</badge>\n\n'
                         '<card visible="/data/showMore">\n<text>c</text>\n</card>\n\n'
                         '<list>\n<list-item visible="/data/todo/passport">d</list-item>\n</list>\n\n'
                         '<chart data="/data/prices" xAxis="month" series="fare" visible="/data/showMore"/>')
    got = compiled.components
    assert compiled.diagnostics == []
    assert got["b1"]["visible"] is False and got["b2"]["visible"] is True
    assert got["b3"]["visible"] == {"path": "/data/showMore"} and "visible" not in got["b3.p1"]
    assert got["b4.i1"]["visible"] == {"path": "/data/todo/passport"}
    assert got["b5"]["visible"] == {"path": "/data/showMore"}


@pytest.mark.parametrize(("text", "code"), [
    ('<text visible="/data/code">a</text>', "invalid_attribute"),
    ('<text visible="/data/nothing">a</text>', "undeclared_path"),
    ('<text visible="/answer/x">a</text>', "invalid_path"),
    ('<text visible="sometimes">a</text>', "invalid_attribute"),
    ('Say <bold visible="false">a</bold>', "invalid_attribute"),
    ('<table>\n<table-row><table-cell visible="false">a</table-cell></table-row>\n</table>', "invalid_attribute"),
])
def test_visible_needs_a_boolean_or_a_declared_boolean_path(text: str, code: str) -> None:
    compiled = _controls(text)
    assert code in _codes(compiled)
    assert "a" in " ".join(_words(compiled, block) for block in compiled.top
                           if compiled.components[block]["component"] == "LPRichText_Default")
    assert "nothing" not in json.dumps(compiled.diagnostics)


def test_a_control_declares_its_path_for_toggles_and_visibility_anywhere_in_the_answer() -> None:
    # The toggle and the box come before the checkbox that declares the flag they read.
    text = ('<button toggle="/data/ui/extra">More</button>\n\n<box visible="/data/ui/extra">\n<text>x</text>\n</box>\n\n'
            '<checkbox bind="/data/ui/extra" label="Show extra"/>\n\n<slider bind="/data/level" label="Level" min="2" max="8" step="2"/>\n\n'
            '<input bind="/data/todo/note" label="Note"/>')
    compiled = _controls(text)
    assert compiled.diagnostics == []
    assert compiled.components["b1"]["tapAction"]["functionCall"]["args"] == {"path": "/data/ui/extra"}
    assert compiled.data["data"] == {"ui": {"extra": False}, "level": 2, "todo": {"passport": False, "note": ""}}
    # A path under something that is not an object cannot be declared.
    blocked = _controls('<input bind="/data/code/x" label="X"/>')
    assert _codes(blocked) == ["conflicting_path"]


@pytest.mark.parametrize(("text", "code", "attr"), [
    ('<checkbox bind="/data/code" label="A"/>', "invalid_attribute", "bind"),
    ('<checkbox bind="/data/a" label="A" name="1bad"/>', "invalid_attribute", "name"),
    ('<checkbox bind="data/a" label="A"/>', "invalid_path", "bind"),
    ('<checkbox label="A"/>', "invalid_attribute", "bind"),
    ('<input bind="/data/a"/>', "invalid_attribute", "label"),
    ('<input bind="/data/todo" label="A"/>', "invalid_attribute", "bind"),
    ('<input bind="/data/a" label="A" inputType="secret"/>', "invalid_attribute", "inputType"),
    ('<input bind="/data/count" label="A" inputType="password"/>', "invalid_attribute", "bind"),
    ('<input bind="/data/a" label="A" value={name}/>', "expression_attribute", "value"),
    ('<textarea bind="/data/a" label="A" rows="20"/>', "invalid_attribute", "rows"),
    ('<date-picker bind="/data/a" label="A" min="2026-02-30"/>', "invalid_attribute", "min"),
    ('<date-picker bind="/data/a" label="A" min="2026-03-01" max="2026-02-01"/>', "invalid_attribute", "max"),
    ('<date-picker bind="/data/code" label="A"/>', "invalid_attribute", "bind"),
    ('<slider bind="/data/count" label="A" min="5" max="9"/>', "invalid_attribute", "bind"),
    ('<slider bind="/data/count" label="A" min="0" max="10" step="3"/>', "invalid_attribute", "bind"),
    ('<slider bind="/data/a" label="A" min="9" max="1"/>', "invalid_attribute", "max"),
    ('<slider bind="/data/a" label="A" step="0"/>', "invalid_attribute", "step"),
    ('<slider bind="/data/a" label="A" marks={[1, 2]}/>', "expression_attribute", "marks"),
    ('<slider bind="/data/a" label="A" required/>', "invalid_attribute", "required"),
    ('<select bind="/data/a" label="A"/>', "invalid_attribute", "options"),
    ('<select bind="/data/a" label="A" options="/data/code"/>', "invalid_attribute", "options"),
    ('<select bind="/data/a" label="A" options="/data/nothing"/>', "undeclared_path", "options"),
    ('<select bind="/data/trip/seat" label="A" options="/data/cities"/>', "invalid_attribute", "bind"),
    ('<select bind="/data/a" label="A" options="/data/cities"><option value="x">X</option></select>',
     "invalid_attribute", "options"),
    ('<select bind="/data/a" label="A"><option value="x">X</option><option value="x">Y</option></select>',
     "invalid_attribute", "options"),
    ('<select bind="/data/a" label="A"><option>X</option></select>', "invalid_attribute", "value"),
    ('<radio-group bind="/data/a" label="A"><radio value="x">X</radio>loose</radio-group>', "misplaced_tag", "text"),
    ('<radio-group bind="/data/a" label="A"><option value="x">X</option></radio-group>', "misplaced_tag", "option"),
])
def test_a_control_that_cannot_be_drawn_falls_back_to_its_text(text: str, code: str, attr: str) -> None:
    compiled = _controls(f"Before.\n\n{text}\n\nAfter.")
    assert _codes(compiled) == [code]
    assert compiled.diagnostics[0]["message"].endswith(f"({attr})")
    assert {c["component"] for c in compiled.components.values()} == {"LPRichText_Default"}
    assert _words(compiled, compiled.top[0]) == "Before." and _words(compiled, compiled.top[-1]) == "After."
    assert "answer" not in compiled.data and "data" not in compiled.data
    for value in ("TRIP-42", "password", "2026-02-30", "nothing", "1bad"):
        assert value not in json.dumps(compiled.diagnostics), value


def test_a_control_that_falls_back_keeps_its_label_or_its_choices() -> None:
    compiled = _controls('<checkbox bind="/data/code" label="Agree"/>\n\n'
                         '<radio-group bind="/data/code" label="Size"><radio value="s">Small</radio>'
                         '<radio value="l">Large</radio></radio-group>')
    assert [_words(compiled, block) for block in compiled.top] == ["Agree", "Small Large"]


def test_controls_and_forms_are_sent_as_written_and_held_by_the_renderers_while_streaming() -> None:
    streaming = _controls(CONTROLS, final=False)
    done = _controls(CONTROLS)
    inert = [c for c in streaming.components.values() if c["component"] in INERT_UNTIL_DONE]
    # The catalog requires a boolean `disabled` on these: the author's value, or false.
    assert len(inert) == 8 and all(c["disabled"] is False for c in inert)
    assert all(done.components[c["id"]] == c for c in inert)
    authored = _controls('<checkbox bind="/data/x" label="A" disabled/>', final=False)
    assert authored.components["b1"]["disabled"] is True
    # What keeps them inert is the answer's state, which every renderer reads.
    surface = compile_answer(CONTROLS, surface_id="ans", catalog_id=CATALOG, done=False, format="lp-mdx",
                             actions=CONTROL_ACTIONS, data=CONTROL_DATA)["messages"][0]["createSurface"]
    assert surface["dataModel"]["runtimeState"] == {"answerState": "streaming"}
    # Buttons with local actions are sent as written; the renderers hold their taps.
    assert streaming.components["b2.u1"] == done.components["b2.u1"]


def test_a_form_posts_its_named_fields_to_a_declared_action() -> None:
    def form(body: str, attrs: str = 'action="book_trip"') -> Compiled:
        return _controls(f"<form {attrs}>\n{body}\n</form>")

    fields = ('<input bind="/data/f/name" name="name" label="Name"/>\n'
              '<date-picker bind="/data/f/date" name="date" label="Date"/>\n'
              '<checkbox bind="/data/f/extra" name="extra" label="Local only"/>\n')
    ok = form(fields + '<button submit label="Send"/>', 'action="book_trip" submitLabel="Book now"')
    assert ok.diagnostics == []
    context = ok.components["b1"]["submitAction"]["event"]["context"]
    # A field whose name the payload schema does not have stays local to the form.
    assert {k: v for k, v in context.items() if k != "_littlepress"} == {
        "name": {"path": "/data/f/name"}, "date": {"path": "/data/f/date"}}
    assert ok.components["b1"]["submitLabel"] == "Book now"
    cases = [
        (form(fields, 'action="refund"'), "undeclared_action", "action"),
        (form(fields), "invalid_attribute", "submitLabel"),
        (form('<input bind="/data/f/name" name="name" label="Name"/>\n<button submit>Go</button>'),
         "invalid_payload", "payload: required"),
        (form(fields + '<button submit>Go</button>', 'action="book_trip" payload=\'{"nights": "two"}\''),
         "invalid_payload", "payload: type"),
        (form(fields + '<button submit>Go</button>', 'action="book_trip" payload=\'{"extra": 1}\''),
         "invalid_payload", "payload: additionalProperties"),
        (form('<button submit>Go</button>'), "misplaced_tag", "form"),
        (form('<select bind="/data/f/name" name="name" label="Name"><option value="a">A</option></select>\n'
              '<image src="https://example.com/chart.png" alt="Chart"/>\n<button submit>Go</button>'),
         "invalid_payload", "payload: required"),
    ]
    for compiled, code, detail in cases:
        assert code in _codes(compiled), (code, compiled.diagnostics)
        message = next(d["message"] for d in compiled.diagnostics if d["code"] == code)
        assert message.endswith(f"({detail})"), message
        assert all(c["component"] == "LPRichText_Default" for c in compiled.components.values())
        # Nothing the form's fields wrote stays: no data, no written-out options, no image.
        assert compiled.data == {}
    duplicate = form('<input bind="/data/f/a" name="name" label="A"/>\n<input bind="/data/f/b" name="name" label="B"/>\n'
                     '<input bind="/data/f/date" name="date" label="Date"/>\n<button submit>Go</button>')
    assert _codes(duplicate) == ["invalid_attribute"] and duplicate.components["b1"]["component"] == "LPForm_Default"
    nested = form(fields + '<form action="book_trip">\n<button submit>Inner</button>\n</form>\n<button submit>Go</button>')
    assert "misplaced_tag" in _codes(nested) and nested.components["b1"]["component"] == "LPForm_Default"


@pytest.mark.parametrize(("text", "code", "attr"), [
    ('<chart data=\'[{"x": 1}]\' title="Sales"/>', "invalid_path", "data"),
    ('<chart title="Sales"/>', "invalid_attribute", "data"),
    ('<chart data="/data/nothing" title="Sales"/>', "undeclared_path", "data"),
    ('<chart data="/data/code" title="Sales"/>', "invalid_chart_data", "data"),
    ('<chart type="area" data="/data/prices" xAxis="month" title="Sales"/>', "invalid_chart_data", "data"),
    ('<chart data="/data/prices" xAxis="day" title="Sales"/>', "invalid_chart_data", "xAxis"),
    ('<chart data="/data/prices" xAxis="month" series="fare,tax" title="Sales"/>', "invalid_chart_data", "series"),
    ('<chart data="/data/prices" xAxis="month" series="fare,fare" title="Sales"/>', "invalid_attribute", "series"),
    ('<chart data="/data/prices" xAxis="month" series="fare" seriesLabels="A,B" title="Sales"/>', "invalid_attribute", "seriesLabels"),
    ('<chart type="line" data="/data/prices" xAxis="month" layout="vertical" title="Sales"/>', "invalid_attribute", "layout"),
    ('<chart type="line" data="/data/prices" xAxis="month" stacked title="Sales"/>', "invalid_attribute", "stacked"),
    ('<chart type="pie" data="/data/prices" title="Sales"/>', "invalid_attribute", "type"),
    ('<chart type="line" data="/data/prices" xAxis="month" xAxisLabel="Month" title="Sales"/>', "invalid_attribute", "xAxisLabel"),
    ('<pie-chart data="/data/prices" xAxis="month" title="Sales"/>', "invalid_chart_data", "series"),
    ('<pie-chart data="/data/losses" xAxis="item" title="Sales"/>', "invalid_chart_data", "series"),
])
def test_a_chart_draws_only_rows_from_data_its_component_accepts(text: str, code: str, attr: str) -> None:
    data = {**CONTROL_DATA, "losses": [{"item": "a", "v": -1}, {"item": "b", "v": 2}]}
    compiled = _controls(text, data=data)
    assert _codes(compiled) == [code]
    assert compiled.diagnostics[0]["message"].endswith(f"({attr})")
    assert [_words(compiled, block) for block in compiled.top] == ["Sales"]
    assert "data" not in compiled.data


SCATTER_DATA: dict[str, Any] = {
    "rides": [{"km": 1.2, "bike": 14}, {"km": 2.5, "bike": 19, "car": 12}, {"km": 6.8, "car": 24, "bike": None}],
    "named": [{"km": "near", "bike": 14}, {"km": "far", "bike": 19}],
    "texts": [{"km": 1, "bike": 14}, {"km": 2, "bike": "19"}],
    "empty": [{"km": 1, "bike": 14, "car": None}, {"km": 2, "bike": 19}],
    "wide": [{"km": 1, "a": 1, "b": 2, "c": 3, "d": 4, "e": 5}, {"km": 2, "a": 1, "b": 2, "c": 3, "d": 4, "e": 5}],
    "many": [{"km": index, "bike": index} for index in range(51)],
    "most": [{"km": index, "bike": index} for index in range(50)],
    # Each value is finite, but the span between them is not.
    "farX": [{"km": -1e308, "bike": 1}, {"km": 1e308, "bike": 2}],
    "farY": [{"km": 1, "bike": -1e308}, {"km": 2, "bike": 1e308}],
    "edge": [{"km": -9.9e299, "bike": -9.9e299}, {"km": 9.9e299, "bike": 9.9e299}],
    # A 401-digit JSON integer parses to a Python int no float can hold.
    "hugeX": [{"km": 10**400, "bike": 1}, {"km": 2, "bike": 2}],
    "hugeNegX": [{"km": -(10**400), "bike": 1}, {"km": 2, "bike": 2}],
    "hugeY": [{"km": 1, "bike": 10**400}, {"km": 2, "bike": 2}],
    "hugeNegY": [{"km": 1, "bike": -(10**400)}, {"km": 2, "bike": 2}],
}


def test_a_scatter_chart_reads_a_number_for_x_and_a_point_per_series_a_row_has() -> None:
    compiled = _controls('<chart type="scatter" data="/data/rides" xAxis="km" series="bike,car" '
                         'seriesLabels="Bike,Car" xAxisLabel="Distance (km)" unit="min" title="Rides"/>',
                         data=SCATTER_DATA)
    assert compiled.diagnostics == []
    assert compiled.components["b1"] == {
        "id": "b1", "component": "InsightChart_ScatterChart", "items": {"path": "/data/rides"}, "labelField": "km",
        "seriesFields": ["bike", "car"], "seriesLabels": ["Bike", "Car"], "title": "Rides", "unit": "min",
        "xAxisLabel": "Distance (km)"}
    # Without `series`, a scatter takes every number field any row holds, in the order they appear.
    implicit = _controls('<chart type="scatter" data="/data/rides" xAxis="km"/>', data=SCATTER_DATA)
    assert implicit.diagnostics == [] and implicit.components["b1"]["seriesFields"] == ["bike", "car"]
    # The cap is the component's: as many rows as its catalog data shape allows, and four series.
    assert _controls('<chart type="scatter" data="/data/most" xAxis="km"/>', data=SCATTER_DATA).diagnostics == []
    # Values just under the magnitude the axes can span are drawn.
    assert _controls('<chart type="scatter" data="/data/edge" xAxis="km"/>', data=SCATTER_DATA).diagnostics == []


@pytest.mark.parametrize(("text", "code", "attr"), [
    ('<chart type="scatter" data="/data/named" xAxis="km" title="Rides"/>', "invalid_chart_data", "xAxis"),
    ('<chart type="scatter" data="/data/texts" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/empty" xAxis="km" series="bike,car" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/wide" xAxis="km" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/many" xAxis="km" title="Rides"/>', "invalid_chart_data", "data"),
    ('<chart type="scatter" data="/data/farX" xAxis="km" title="Rides"/>', "invalid_chart_data", "xAxis"),
    ('<chart type="scatter" data="/data/farY" xAxis="km" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/hugeX" xAxis="km" title="Rides"/>', "invalid_chart_data", "xAxis"),
    ('<chart type="scatter" data="/data/hugeNegX" xAxis="km" title="Rides"/>', "invalid_chart_data", "xAxis"),
    ('<chart type="scatter" data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/hugeNegY" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="line" data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart data="/data/hugeNegY" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<pie-chart data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', "invalid_chart_data", "series"),
    ('<chart type="scatter" data="/data/rides" xAxis="km" stacked title="Rides"/>', "invalid_attribute", "stacked"),
    ('<chart type="scatter" data="/data/rides" xAxis="km" layout="vertical" title="Rides"/>', "invalid_attribute", "layout"),
])
def test_a_scatter_chart_it_cannot_draw_falls_back_alone_and_names_no_value(text: str, code: str, attr: str) -> None:
    compiled = _controls(f"Before.\n\n{text}\n\nAfter.", data=SCATTER_DATA)
    assert _codes(compiled) == [code]
    message = compiled.diagnostics[0]["message"]
    assert message.endswith(f"({attr})")
    # The diagnostic names the tag and the attribute, never a value from the rows.
    assert not any(value in message for value in ("near", "far", "19", "51", "e+308", "1e308"))
    assert [_words(compiled, block) for block in compiled.top] == ["Before.", "Rides", "After."]
    assert "data" not in compiled.data


@pytest.mark.parametrize("huge", [10**400, -(10**400)])
def test_a_control_bound_to_an_integer_no_float_holds_falls_back_alone(huge: int) -> None:
    # math.isfinite raised OverflowError on it, and the whole answer failed to compile.
    for text in ('<slider bind="/data/n" name="n" label="Rides" min="0" max="10"/>',
                 '<input bind="/data/n" name="n" label="Rides" inputType="number"/>'):
        compiled = _controls(f"Before.\n\n{text}\n\nAfter.", data={"n": huge})
        assert _codes(compiled) == ["invalid_attribute"], text
        assert compiled.diagnostics[0]["message"].endswith("(bind)")
        assert [_words(compiled, block) for block in compiled.top] == ["Before.", "Rides", "After."]


def test_the_shared_renderer_fixture_draws_what_the_scatter_tag_compiles_to() -> None:
    fixture = json.loads((Path(__file__).resolve().parents[2]
                          / "ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json").read_text())
    surface = fixture["messages"][0]["createSurface"]
    expected = next(component for component in surface["components"]
                    if component["component"] == "InsightChart_ScatterChart")
    text = ('<chart type="scatter" data="/data/loans" xAxis="amount" series="y20,y30" seriesLabels="20 年,30 年" '
            'xAxisLabel="贷款额（万元）" unit="元/月" title="贷款额与月供" '
            'summary="同样的贷款额，30 年期的月供比 20 年期低约四分之一。"/>')
    compiled = _controls(text, data=surface["dataModel"]["data"])
    assert compiled.diagnostics == []
    assert {**compiled.components["b1"], "id": expected["id"]} == expected


def test_a_bar_chart_reads_layout_and_stacking_like_recharts() -> None:
    compiled = _controls('<chart data="/data/prices" xAxis="month" layout="vertical" stacked/>\n\n'
                         '<chart type="area" data="/data/prices" xAxis="month" series="fare"/>', data={
                             **CONTROL_DATA, "prices": [{"month": m, "fare": 1, "hotel": 2} for m in "ABC"]})
    assert compiled.diagnostics == []
    assert {k: compiled.components["b1"][k] for k in ("component", "orientation", "variant", "seriesFields")} == {
        "component": "InsightChart_BarChart", "orientation": "horizontal", "variant": "stacked",
        "seriesFields": ["fare", "hotel"]}
    assert compiled.components["b2"]["variant"] == "overlay"


def test_the_stream_writes_what_its_components_read_and_ends_as_one_compile_does() -> None:
    final = _controls(CONTROLS)
    for cut in range(len(CONTROLS) + 1):
        partial = _controls(CONTROLS[:cut], final=False)
        assert partial.diagnostics == [], cut
        settled = partial.top[:-1] if partial.open_last else partial.top
        for block in settled:
            assert _subtree(partial.components, block) == _as_streamed(final.components, block), (cut, block)
    for step in (1, 5, 17):
        stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", actions=CONTROL_ACTIONS,
                              data=CONTROL_DATA)
        state: dict[str, Any] = {}
        for start in range(0, len(CONTROLS), step):
            _fold(stream.feed(CONTROLS[start:start + step]), state)
            assert all(c.get("disabled") is False for c in state["components"].values()
                       if c["component"] in INERT_UNTIL_DONE)
            assert state["data"]["runtimeState"]["answerState"] == "streaming"
        _fold(stream.finish(), state)
        create = compile_answer(CONTROLS, surface_id="ans", catalog_id=CATALOG, format="lp-mdx",
                                actions=CONTROL_ACTIONS, data=CONTROL_DATA)["messages"][0]["createSurface"]
        assert _subtree(state["components"], "root") == {c["id"]: c for c in create["components"]}
        assert state["data"] == create["dataModel"]


def test_an_lpmdx_answer_and_its_widget_share_data_but_not_a_key() -> None:
    from littlepress_generation.answer.checks import AnswerCompileError

    widget = [{"version": "v1.0", "createSurface": {
        "surfaceId": "w", "catalogId": CATALOG, "components": [{"id": "root", "component": "LPText_Default",
                                                                 "role": "body", "text": {"path": "/data/city"}}],
        "dataModel": {"data": {"city": "Kyoto"}}}}]
    text = '<checkbox bind="/data/agree" label="Agree"/>'
    merged = compile_answer(text, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", widget_messages=widget,
                            data={})["messages"][0]["createSurface"]["dataModel"]
    assert merged["data"] == {"agree": False, "city": "Kyoto"}
    with pytest.raises(AnswerCompileError, match="would replace the answer"):
        compile_answer('<checkbox bind="/data/city" label="City"/>', surface_id="ans", catalog_id=CATALOG,
                       format="lp-mdx", widget_messages=widget, data={})


def test_a_submit_button_can_disable_its_form() -> None:
    fields = ('<input bind="/data/f/name" name="name" label="Name"/>\n'
              '<input bind="/data/f/date" name="date" label="Date"/>\n')

    def form(submit: str, attrs: str = 'action="book_trip"') -> Compiled:
        return _controls(f"<form {attrs}>\n{fields}{submit}\n</form>")

    # LPForm disables its submit button only together with the form, so that is what happens.
    for compiled, disabled in ((form("<button submit disabled>Go</button>"), True),
                               (form('<button type="submit" disabled="true">Go</button>'), True),
                               (form('<button submit disabled="false">Go</button>'), False),
                               (form("<button submit>Go</button>"), False),
                               (form("", 'action="book_trip" submitLabel="Go" disabled'), True)):
        assert compiled.diagnostics == [], compiled.diagnostics
        assert compiled.components["b1"]["component"] == "LPForm_Default"
        assert compiled.components["b1"]["disabled"] is disabled
    # A form's disabled flag is a literal; a path cannot disable it.
    bound = form('<button submit disabled="/data/showMore">Go</button>')
    # The submit button falls back, and a form whose submit button falls back falls back too.
    assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in bound.diagnostics] == [
        ("invalid_attribute", "(submit)"), ("invalid_attribute", "(disabled)")]
    assert all(c["component"] == "LPRichText_Default" for c in bound.components.values())
    # The form draws its own submit button: a button's look is noted and ignored.
    styled = form('<button submit intent="danger" size="lg" fullWidth>Go</button>')
    assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in styled.diagnostics] == [
        ("ignored_attribute", "(intent)"), ("ignored_attribute", "(size)"), ("ignored_attribute", "(fullWidth)")]
    assert styled.components["b1"]["disabled"] is False


def test_a_form_asks_for_its_required_progress_only_with_progress() -> None:
    fields = ('<input bind="/data/f/name" name="name" label="Name" required/>\n'
              '<input bind="/data/f/date" name="date" label="Date"/>\n<button submit>Go</button>')

    def form(attrs: str) -> Compiled:
        return _controls(f'<form action="book_trip"{attrs}>\n{fields}\n</form>')

    for attrs, progress in ((" progress", True), (' progress="true"', True), (' progress="false"', False), ("", False)):
        compiled = form(attrs)
        assert compiled.diagnostics == [], compiled.diagnostics
        # Absent unless asked for, so a form written without it compiles exactly as before.
        assert compiled.components["b1"].get("progress") is (True if progress else None)
    # Like `disabled`, it is a literal: a path is refused and the form falls back.
    bound = form(' progress="/data/showMore"')
    assert _codes(bound) == ["invalid_attribute"] and bound.diagnostics[0]["message"].endswith("(progress)")
    assert all(c["component"] == "LPRichText_Default" for c in bound.components.values())
    # It names nothing a submit sends.
    assert "progress" not in form(" progress").components["b1"]["submitAction"]["event"]["context"]


@pytest.mark.parametrize(("text", "kept", "data"), [
    # One above the other: the data model can hold a string or an object at /data/contact, not both.
    ('<input bind="/data/contact" label="Contact"/>\n\n<input bind="/data/contact/name" label="Name"/>',
     "LPInputField_Default", {"contact": ""}),
    ('<input bind="/data/contact/name" label="Name"/>\n\n<input bind="/data/contact" label="Contact"/>',
     "LPInputField_Default", {"contact": {"name": ""}}),
    # The same new path, declared as a boolean and then as text.
    ('<checkbox bind="/data/agree" label="Agree"/>\n\n<input bind="/data/agree" label="Why"/>',
     "LPCheckbox_Default", {"agree": False}),
    # Other uses of a path above or below a declared one.
    ('<input bind="/data/c/name" label="Name"/>\n\n<text visible="/data/c">Shown</text>',
     "LPInputField_Default", {"c": {"name": ""}}),
    ('<input bind="/data/c" label="C"/>\n\n<button toggle="/data/c/open">Open</button>',
     "LPInputField_Default", {"c": ""}),
    ('<input bind="/data/c/name" label="Name"/>\n\n<chart data="/data/c" title="Chart"/>',
     "LPInputField_Default", {"c": {"name": ""}}),
])
def test_overlapping_bound_paths_keep_the_first_and_fall_back_on_the_later(
        text: str, kept: str, data: dict[str, Any]) -> None:
    compiled = _controls(text)
    assert [c["component"] for c in compiled.components.values()] == [kept, "LPRichText_Default"]
    assert _codes(compiled) == ["conflicting_path"]
    assert compiled.diagnostics[0]["message"].startswith("line 3, column 1:")
    assert compiled.data["data"] == data
    assert "contact" not in json.dumps(compiled.diagnostics) and "/data/" not in json.dumps(compiled.diagnostics)


@pytest.mark.parametrize("text", [
    '<input bind="/data/code/x" label="X"/>',  # through a string
    '<checkbox bind="/data/count/on" label="X"/>',  # through a number
    '<input bind="/data/cities/name" label="X"/>',  # into a list by name
    '<input bind="/data/cities/9/x" label="X"/>',  # past the end of a list
])
def test_a_bind_through_a_value_in_data_that_is_not_an_object_conflicts(text: str) -> None:
    compiled = _controls(f"Before.\n\n{text}\n\nAfter.")
    assert _codes(compiled) == ["conflicting_path"]
    assert [_words(compiled, block) for block in compiled.top] == ["Before.", "X", "After."]
    assert compiled.data == {}


def test_paths_in_data_and_shared_binds_do_not_conflict() -> None:
    # Two controls on one new path of the same kind share it; a path below an object in data
    # is new, and one already in data has one shape by construction.
    compiled = _controls('<checkbox bind="/data/a" label="A"/>\n\n<checkbox bind="/data/a" label="B"/>\n\n'
                         '<input bind="/data/trip/name" label="C"/>\n\n<input bind="/data/trip/extra" label="D"/>\n\n'
                         '<input bind="/data/cities/0/note" label="E"/>')
    assert compiled.diagnostics == []
    assert compiled.data["data"]["a"] is False and compiled.data["data"]["trip"]["extra"] == ""
    assert compiled.data["data"]["cities"][0] == {"value": "tokyo", "label": "Tokyo", "note": ""}


def test_a_tag_that_draws_nothing_puts_nothing_of_data_in_the_model() -> None:
    compiled = _controls('<box visible="/data/showMore">\n</box>\n\n<row visible="/data/todo/passport">\n<badge label=""/>\n</row>\n\n'
                         '<list visible="/data/todo/passport">\n</list>\n\nText.')
    assert compiled.diagnostics == []
    assert [c["component"] for c in compiled.components.values()] == ["LPRichText_Default"]
    assert compiled.data == {}


@pytest.mark.parametrize(("visible", "drawn"), [("", True), (' visible="true"', True), (' visible="false"', False),
                                                (' visible="/data/showMore"', False)])
def test_a_submit_button_is_visible_or_falls_back(visible: str, drawn: bool) -> None:
    compiled = _controls('<form action="book_trip">\n<input bind="/data/f/name" name="name" label="Name"/>\n'
                         f'<input bind="/data/f/date" name="date" label="Date"/>\n<button submit{visible}>Go</button>\n</form>')
    forms = [c for c in compiled.components.values() if c["component"] == "LPForm_Default"]
    assert bool(forms) is drawn
    if drawn:
        assert compiled.diagnostics == [] and "visible" not in forms[0]
    else:
        # The form cannot hide its submit button alone, so the button falls back, and with it the form.
        assert ("invalid_attribute", "(visible)") in [(d["code"], d["message"].rsplit(" ", 1)[-1])
                                                      for d in compiled.diagnostics]
        assert "data" not in compiled.data



FORM_FIELDS = ('<input bind="/data/f/name" name="name" label="Name"/>\n'
               '<input bind="/data/f/date" name="date" label="Date"/>\n')


@pytest.mark.parametrize("submit", [
    '<button submit visible="false">Book</button>',
    '<button submit visible="false" disabled>Book</button>',
    '<button submit visible="/data/showMore">Book</button>',
    '<button submit disabled="/data/showMore">Book</button>',
    '<button submit onClick="go()">Book</button>',
    '<button submit toggle="/data/showMore">Book</button>',
    '<button submit>Book</button>\n<button submit>Again</button>',
])
def test_a_submit_button_that_falls_back_takes_its_form_along_whatever_its_submit_label(submit: str) -> None:
    compiled = _controls(f'<form action="book_trip" submitLabel="Book via form">\n{FORM_FIELDS}{submit}\n</form>')
    # No clickable form is left, and nothing the invalid button said reached a form.
    assert all(c["component"] == "LPRichText_Default" for c in compiled.components.values())
    assert ("invalid_attribute", "(submit)") in [(d["code"], d["message"].rsplit(" ", 1)[-1])
                                                 for d in compiled.diagnostics]
    assert compiled.data == {}


def test_only_a_valid_submit_button_writes_the_forms_label_and_state() -> None:
    valid = _controls(f'<form action="book_trip">\n{FORM_FIELDS}<button submit disabled>Book</button>\n</form>')
    assert valid.components["b1"]["submitLabel"] == "Book" and valid.components["b1"]["disabled"] is True
    # Without a submit button the form's own submitLabel and disabled still apply.
    plain = _controls(f'<form action="book_trip" submitLabel="Book via form">\n{FORM_FIELDS}\n</form>')
    assert plain.components["b1"]["submitLabel"] == "Book via form" and plain.components["b1"]["disabled"] is False


@pytest.mark.parametrize(("first", "kept_after"), [
    # The first control falls back on its own attribute: it reserves nothing.
    ('<input bind="/data/contact" unknownAttr="x" label="Contact"/>', True),
    # The first control sits in a form that falls back: it is not drawn, so it reserves nothing.
    ('<form action="undeclared">\n<input bind="/data/contact" name="contact" label="Contact"/>\n'
     '<button submit>Go</button>\n</form>', True),
    # The first control is drawn: the later one conflicts with it.
    ('<input bind="/data/contact" label="Contact"/>', False),
])
def test_only_drawn_controls_reserve_their_paths(first: str, kept_after: bool) -> None:
    text = f'{first}\n\n<input bind="/data/contact/name" label="Name"/>\n\nDone.'
    compiled = _controls(text)
    later = [c for c in compiled.components.values() if c.get("valuePath") == "/data/contact/name"]
    assert bool(later) is kept_after
    assert ("conflicting_path" in _codes(compiled)) is not kept_after
    assert compiled.data["data"]["contact"] == ({"name": ""} if kept_after else "")
    # Streaming at every cut never shows the later field before the finished answer does,
    # and once both tags are complete it shows exactly what the finished answer shows.
    second = text.index('<input bind="/data/contact/name"')
    for cut in range(len(text) + 1):
        partial = _controls(text[:cut], final=False)
        shown = [c for c in partial.components.values() if c.get("valuePath") == "/data/contact/name"]
        if cut < second:
            assert not shown
        elif shown:
            assert kept_after and {**shown[0], "disabled": False} == later[0]
        assert "conflicting_path" not in _codes(partial) or not kept_after, cut


def test_a_later_control_that_falls_back_never_takes_a_path_from_an_earlier_one() -> None:
    compiled = _controls('<input bind="/data/contact" label="Contact"/>\n\n'
                         '<input bind="/data/contact/name" bad="1" label="Name"/>\n\n'
                         '<input bind="/data/contact/name" label="Name again"/>')
    assert [c["component"] for c in compiled.components.values()] == [
        "LPInputField_Default", "LPRichText_Default", "LPRichText_Default"]
    assert _codes(compiled) == ["invalid_attribute", "conflicting_path"]
    assert compiled.data["data"] == {"contact": ""}


def test_a_control_that_falls_back_no_longer_declares_its_path() -> None:
    compiled = _controls('<checkbox bind="/data/agree" bad="1" label="Agree"/>\n\n<button toggle="/data/agree">Flip</button>')
    assert _codes(compiled) == ["invalid_attribute", "undeclared_path"]
    assert compiled.data == {}


REPRO = ('<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>\n\n'
         '<input bind="/data/ui" unknownAttr="x" label="UI"/>\n\n'
         '<checkbox bind="/data/ui/show" label="Show"/>\n\n'
         '<button set="/data/guest" value="Ada">Prefill</button>\n\nDone.')


def test_a_control_drawn_again_after_another_falls_back_declares_its_path() -> None:
    # (b) falls back, which lets (c) declare /data/ui/show, which lets (a) be drawn: (a) must
    # then declare /data/guest for the data model and for the set button, as if (b) were text.
    compiled = _controls(REPRO, data={})
    assert [c["component"] for c in compiled.components.values()] == [
        "LPInputField_Default", "LPRichText_Default", "LPCheckbox_Default", "LPButton_Default", "LPRichText_Default"]
    assert _codes(compiled) == ["invalid_attribute"]
    assert compiled.components["b1"]["visible"] == {"path": "/data/ui/show"}
    assert compiled.data == {"data": {"ui": {"show": False}, "guest": ""}}
    final = compiled.components
    declared_from = REPRO.index("<checkbox")
    declared_at = REPRO.index("/>", declared_from) + 2
    for cut in range(len(REPRO) + 1):
        partial = _controls(REPRO[:cut], final=False, data={})
        settled = partial.top[:-1] if partial.open_last else partial.top
        if cut < declared_at:
            # Until the checkbox that declares /data/ui/show has arrived, (a) reads a path no
            # one declares yet and shows its label; it is never half a component.
            assert all(c["component"] != "LPInputField_Default" or c["id"] != "b1" for c in partial.components.values())
            continue
        assert "data" in partial.data and partial.data["data"]["guest"] == "", cut
        for block in settled:
            assert _subtree(partial.components, block) == _as_streamed(final, block), (cut, block)
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", actions=CONTROL_ACTIONS, data={})
    state: dict[str, Any] = {}
    for start in range(0, len(REPRO), 7):
        _fold(stream.feed(REPRO[start:start + 7]), state)
    _fold(stream.finish(), state)
    create = compile_answer(REPRO, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", actions=CONTROL_ACTIONS,
                            data={})["messages"][0]["createSurface"]
    assert _subtree(state["components"], "root") == {c["id"]: c for c in create["components"]}
    assert state["data"] == create["dataModel"]


#: Six controls whose paths overlap, and what reads them. Each control sits on its own line, so
#: replacing one with its label gives the text it falls back to, line for line.
PROPERTY_CONTROLS = [
    ('<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>', "Guest"),
    ('<input bind="/data/ui" label="UI"/>', "UI"),
    ('<checkbox bind="/data/ui/show" label="Show"/>', "Show"),
    ('<input bind="/data/contact" label="Contact"/>', "Contact"),
    ('<input bind="/data/contact/name" label="Name"/>', "Name"),
    ('<checkbox bind="/data/contact/name" label="Name flag"/>', "Name flag"),
]
PROPERTY_READERS = ('<button set="/data/guest" value="Ada">Prefill</button>\n\n<button toggle="/data/ui/show">Show more</button>'
                    '\n\n<text visible="/data/ui/show">Details</text>\n\n<button copy="/data/contact/name">Copy</button>')


def _property_answer(invalid: frozenset[int], *, as_text: bool) -> str:
    blocks = []
    for index, (tag, label) in enumerate(PROPERTY_CONTROLS):
        if index in invalid:
            blocks.append(label if as_text else tag.replace("/>", ' bogus="1"/>'))
        else:
            blocks.append(tag)
    return "\n\n".join([*blocks, PROPERTY_READERS])


@pytest.mark.parametrize("subset", range(2 ** len(PROPERTY_CONTROLS)))
def test_controls_that_fall_back_change_nothing_but_their_own_text(subset: int) -> None:
    invalid = frozenset(index for index in range(len(PROPERTY_CONTROLS)) if subset >> index & 1)
    with_invalid = _controls(_property_answer(invalid, as_text=False), data={})
    as_text = _controls(_property_answer(invalid, as_text=True), data={})
    assert with_invalid.components == as_text.components
    assert with_invalid.data == as_text.data
    own = [d for d in with_invalid.diagnostics if d["message"].endswith("(bogus)")]
    assert len(own) == len(invalid)
    assert [d for d in with_invalid.diagnostics if d not in own] == as_text.diagnostics


FORM_HEAD = '<form action="book_trip" submitLabel="Book via form">\n' + FORM_FIELDS


@pytest.mark.parametrize(("text", "codes"), [
    # The button's closing tag is missing: it is still open when the form closes.
    (FORM_HEAD + '<button submit disabled>Book\n</form>\n\nAfter.', ["invalid_attribute", "misnested_tag"]),
    (FORM_HEAD + '<button type="submit">Book\n</form>\n\nAfter.', ["invalid_attribute", "misnested_tag"]),
    # Nothing closes, the answer simply ends: no form is drawn either.
    (FORM_HEAD + '<button submit>Book', ["unclosed_tag", "unclosed_tag"]),
    # Cut off inside the button tag.
    (FORM_HEAD + '<button submit disab', ["unclosed_tag", "truncated_tag"]),
])
def test_a_submit_button_the_parser_drops_takes_its_form_along(text: str, codes: list[str]) -> None:
    compiled = _controls(text)
    # No form, so nothing submits; an unclosed form keeps its fields as content, as any
    # unclosed tag keeps its content, and the button's words stay as text.
    assert not any(c["component"] in ("LPForm_Default", "LPButton_Default") for c in compiled.components.values())
    assert sorted(_codes(compiled)) == sorted(codes)
    if "misnested_tag" in codes:
        assert all(c["component"] == "LPRichText_Default" for c in compiled.components.values())
        assert compiled.data == {}
    # While streaming, no cut ever shows a form either.
    for cut in range(len(text) + 1):
        partial = _controls(text[:cut], final=False)
        assert not any(c["component"] == "LPForm_Default" for c in partial.components.values()), cut


def test_a_stray_close_or_a_closed_submit_button_leaves_a_valid_form_alone() -> None:
    compiled = _controls(FORM_HEAD + '<button submit>Book</button>\n</form>')
    assert compiled.components["b1"]["component"] == "LPForm_Default" and compiled.diagnostics == []
    # A submit button outside any form never reaches a form, broken or not.
    outside = _controls('<button submit>Book\n\n' + FORM_HEAD + '<button submit>Go</button>\n</form>')
    assert any(c["component"] == "LPForm_Default" for c in outside.components.values())


def test_the_reviewers_four_controls_compile_as_if_the_invalid_one_were_text() -> None:
    guest = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>'
    name = '<input bind="/data/guest/name" label="Name"/>'
    show = '<checkbox bind="/data/ui/show" label="Show"/>'
    invalid = _controls("\n\n".join([guest, '<input bind="/data/ui" unknownAttr="x" label="UI"/>', name, show]), data={})
    as_text = _controls("\n\n".join([guest, "UI", name, show]), data={})
    assert invalid.components == as_text.components and invalid.data == as_text.data
    # The earliest drawn control keeps /data/guest; the later /data/guest/name conflicts.
    assert invalid.components["b1"]["component"] == "LPInputField_Default"
    assert invalid.data == {"data": {"ui": {"show": False}, "guest": ""}}


_RANDOM_PATHS = ("/data/a", "/data/a/b", "/data/c", "/data/c/d", "/data/e")
_RANDOM_DATA: tuple[dict[str, Any], ...] = ({}, {"e": True}, {"c": {}}, {"a": "text"})
#: Submit buttons a random form may end with; the last three fall back on their own.
_RANDOM_SUBMITS = ("", "<button submit>Send</button>", '<button submit visible="false">Send</button>',
                   '<button submit disabled="/data/e">Send</button>', "<button submit>Send")


def _random_control(rng: Any, number: int, name: str = "", *, wordless: bool = False) -> list[Any]:
    """A control as [kind, tag, the words it falls back to, number, path]; a control with only a
    placeholder has no words, so it leaves nothing behind when it falls back."""

    label = f"Field {'ABCDEFGH'[number]}"
    kind = rng.choice(("input", "checkbox"))
    visible = f' visible="{rng.choice(_RANDOM_PATHS)}"' if rng.random() < 0.35 else ""
    named = f' name="{name}"' if name else ""
    path = rng.choice(_RANDOM_PATHS)
    if wordless or kind == "input" and rng.random() < 0.3:
        return ["control", f'<input bind="{path}"{named}{visible} placeholder="{label}"/>', "", number, path]
    return ["control", f'<{kind} bind="{path}"{named}{visible} label="{label}"/>', label, number, path]


def _random_answer(rng: Any) -> tuple[list[list[Any]], dict[str, Any]]:
    """Up to six controls on overlapping paths, some visible by a path, some in forms (with or
    without a submit button, required fields covered or not), and tags reading those paths
    (half of them a path a form field binds), in a random document order."""

    blocks: list[list[Any]] = []
    count = rng.randint(1, 6)
    number = 0
    forms = 0
    while number < count:
        if rng.random() < 0.35:
            size = min(rng.randint(1, 2), count - number)
            names = ["guest", "other"] if rng.random() < 0.7 else ["other", "guest"]
            # Some forms have no words at all and no way to submit: they fall back leaving
            # nothing, so the tags after them take their ids.
            wordless = rng.random() < 0.25
            fields = [_random_control(rng, number + offset, names[offset], wordless=wordless) for offset in range(size)]
            number += size
            action = "book" if rng.random() < 0.85 else "undeclared"
            label = ' submitLabel="Book"' if rng.random() < 0.4 and not wordless else ""
            # Mostly a submit button that is drawn; sometimes none, or one that falls back.
            submit = "" if wordless else _RANDOM_SUBMITS[1] if rng.random() < 0.6 else rng.choice(_RANDOM_SUBMITS)
            blocks.append(["form", action, label, fields, submit, forms])
            forms += 1
        else:
            blocks.append(_random_control(rng, number))
            number += 1
    form_paths = [field[4] for block in blocks if block[0] == "form" for field in block[3]]
    for index in range(rng.randint(0, 3)):
        path = rng.choice(form_paths) if form_paths and rng.random() < 0.5 else rng.choice(_RANDOM_PATHS)
        blocks.append(["reader", rng.choice((f'<button set="{path}" value="x">Set {index}</button>',
                                             f'<button toggle="{path}">Toggle {index}</button>',
                                             f'<text visible="{path}">Shown {index}</text>'))])
    rng.shuffle(blocks)
    if rng.random() < 0.4:
        # A withdrawn form right before a form that takes its ids, and later a tag reading the
        # withdrawn form's path: nothing of the withdrawn form may stay alive.
        withdrawn_field = _random_control(rng, 6, "guest", wordless=True)
        withdrawn: list[Any] = ["form", "book", "", [withdrawn_field], "", forms]
        taker = ["form", "book", "", [_random_control(rng, 7, "guest")], _RANDOM_SUBMITS[1], forms + 1]
        at = rng.randint(0, len(blocks))
        blocks[at:at] = [withdrawn, taker]
        path = withdrawn_field[4]
        reader = rng.choice((f'<button set="{path}" value="x">Set late</button>', f'<button toggle="{path}">Toggle late</button>',
                             f'<text visible="{path}">Shown late</text>', f'<button copy="{path}">Copy late</button>'))
        blocks.insert(rng.randint(at + 2, len(blocks)), ["reader", reader])
    return blocks, rng.choice(_RANDOM_DATA)


#: Ways a control falls back on its own: an attribute it does not take, a malformed name.
_INVALID_MARKS = (' bogus="1"', ' name="1bad"')


def _render(blocks: list[list[Any]], invalid: dict[int, str], *, as_text: bool,
            invalid_forms: frozenset[int] = frozenset()) -> str:
    def control(block: list[Any]) -> str:
        tag, words, number = str(block[1]), str(block[2]), int(block[3])
        if number not in invalid:
            return tag
        return words if as_text else tag.replace("/>", invalid[number] + "/>")

    out = []
    for block in blocks:
        if block[0] == "reader":
            out.append(block[1])
        elif block[0] == "control":
            out.append(control(block))
        else:
            _, action, label, fields, submit, number = block
            if as_text and (number in invalid_forms or _form_falls_back_alone(block, invalid)):
                # A form that falls back leaves its fields' and its submit button's words; one
                # with none leaves nothing, and the tags after it take its ids.
                words = [word for word in [str(field[2]) for field in fields] + (["Send"] if submit else []) if word]
                out.append("\n\n".join(words))
                continue
            inner = "\n\n".join([*(control(field) for field in fields), *([submit] if submit else [])])
            bogus = ' bogus="1"' if number in invalid_forms else ""
            out.append(f'<form{bogus} action="{action}"{label}>\n\n{inner}\n\n</form>')
    return "\n\n".join(out)


def _form_falls_back_alone(block: list[Any], invalid: dict[int, str]) -> bool:
    """Whether a random form falls back whatever the answer's paths are: an undeclared action,
    no way to submit, a submit button that cannot be drawn, or no valid `guest` field."""

    _, action, label, fields, submit, _ = block
    guest = [field for field in fields if ' name="guest"' in field[1] and field[3] not in invalid]
    return (action == "undeclared" or (not submit and not label) or submit not in ("", _RANDOM_SUBMITS[1])
            or not guest)


def _numbers(blocks: list[list[Any]]) -> list[int]:
    return [field[3] for block in blocks for field in ([block] if block[0] == "control" else
                                                      block[3] if block[0] == "form" else [])]


def test_random_answers_compile_as_if_their_invalid_controls_were_text() -> None:
    import random

    rng = random.Random(20261126)
    for example in range(2000):
        blocks, data = _random_answer(rng)
        invalid = {number: rng.choice(_INVALID_MARKS) for number in _numbers(blocks) if rng.random() < 0.4}
        forms = frozenset(block[5] for block in blocks if block[0] == "form" and rng.random() < 0.3)
        marked = _render(blocks, invalid, as_text=False, invalid_forms=forms)
        written = _render(blocks, invalid, as_text=True, invalid_forms=forms)
        got = _controls(marked, data=data)
        want = _controls(written, data=data)
        assert got.components == want.components, (example, marked)
        assert got.data == want.data, (example, marked)
        if example % 200 == 0:
            # The stream ends where a one-shot compile of the same answer does.
            stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", actions=CONTROL_ACTIONS, data=data)
            state: dict[str, Any] = {}
            for start in range(0, len(marked), 13):
                _fold(stream.feed(marked[start:start + 13]), state)
            _fold(stream.finish(), state)
            create = compile_answer(marked, surface_id="ans", catalog_id=CATALOG, format="lp-mdx",
                                    actions=CONTROL_ACTIONS, data=data)["messages"][0]["createSurface"]
            assert _subtree(state["components"], "root") == {c["id"]: c for c in create["components"]}, example
            assert state["data"] == create["dataModel"], example


_GUEST = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>'
_GUEST_REST = ['<input bind="/data/guest/name" label="Name"/>', '<checkbox bind="/data/ui/show" label="Show"/>']


@pytest.mark.parametrize(("form", "words"), [
    # No submit button and no submitLabel.
    ('<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n</form>', "UI"),
    # A submit label, but the required field is not one of its fields.
    ('<form action="book" submitLabel="Go">\n<input bind="/data/ui" name="other" label="UI"/>\n</form>', "UI"),
    # An action the request does not declare.
    ('<form action="undeclared" submitLabel="Go">\n<input bind="/data/ui" name="guest" label="UI"/>\n</form>', "UI"),
    # A submit button that cannot be drawn: hidden, disabled by a path, never closed.
    ('<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit visible="false">Go</button>\n</form>',
     "UI\n\nGo"),
    ('<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit disabled="/data/x">Go</button>\n</form>',
     "UI\n\nGo"),
    ('<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go\n</form>', "UI\n\nGo"),
    # Two submit buttons.
    ('<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go</button>\n'
     '<button submit>Again</button>\n</form>', "UI\n\nGo\n\nAgain"),
])
def test_a_form_that_falls_back_on_its_own_reserves_none_of_its_fields_paths(form: str, words: str) -> None:
    compiled = _controls("\n\n".join([_GUEST, form, *_GUEST_REST]), data={})
    as_text = _controls("\n\n".join([_GUEST, words, *_GUEST_REST]), data={})
    assert compiled.components == as_text.components
    assert compiled.data == as_text.data == {"data": {"ui": {"show": False}, "guest": ""}}


def test_a_form_inside_a_form_falls_back_and_reserves_nothing() -> None:
    inner = '<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go</button>\n</form>'
    outer = f'<form action="book">\n<input bind="/data/z" name="guest" label="Z"/>\n{inner}\n<button submit>Send</button>\n</form>'
    compiled = _controls("\n\n".join([_GUEST, outer, *_GUEST_REST]), data={})
    assert compiled.components["b1"]["component"] == "LPInputField_Default"
    assert "ui" in compiled.data["data"] and compiled.data["data"]["guest"] == ""


WITHDRAWN = ('<form action="book">\n<input name="unrelated" bind="/data/old" placeholder="Old"/>\n</form>\n\n'
             '<form action="book">\n<input name="guest" bind="/data/guest" label="Guest"/>\n<button submit>Book</button>\n</form>\n\n'
             '<button set="/data/old" value="Ada">Prefill</button>')


def test_a_withdrawn_form_leaves_nothing_behind_even_when_its_ids_are_reused() -> None:
    # Form 1 misses its required field and has no words, so it leaves nothing: form 2 takes
    # its ids. Its control must not look drawn, and /data/old must not be declared.
    compiled = _controls(WITHDRAWN, data={})
    without = _controls(WITHDRAWN.split("\n\n", 1)[1], data={})
    assert compiled.components == without.components and compiled.data == without.data
    assert compiled.data == {"data": {"guest": ""}}
    assert compiled.components["b1"]["component"] == "LPForm_Default"
    assert compiled.components["b2"]["component"] == "LPRichText_Default"
    assert "undeclared_path" in _codes(compiled)


def _many_selects(count: int, options: int) -> str:
    blocks = []
    for index in range(count):
        choices = "".join(f'<option value="v{index}_{choice}">Choice {choice} of select {index}</option>'
                          for choice in range(options))
        blocks.append(f"Text before select {index}.")
        blocks.append(f'<select bind="/data/s{index}" label="Select {index}">{choices}</select>')
    # One tag that falls back at the end, after every choice is stored.
    blocks.append('<select bind="/data/late" label="Late" bogus="1"><option value="x">X</option></select>')
    return "\n\n".join(blocks)


def test_a_checkpoint_copies_nothing_the_answer_already_holds(monkeypatch: pytest.MonkeyPatch) -> None:
    # Every tag takes a checkpoint, so one that copied the stored choices (or any other table
    # that grows with the answer) would make compiling quadratic: 120 selects of 20 choices
    # went from 79 ms to 408 ms that way. Copies are counted instead of timed.
    import copy

    copied: list[int] = []
    deepcopy = copy.deepcopy

    def counting(value: Any, *args: Any) -> Any:
        copied.append(len(json.dumps(value, default=str)))
        return deepcopy(value, *args)

    monkeypatch.setattr(copy, "deepcopy", counting)
    text = _many_selects(120, 20)
    compiled = _controls(text, data={})
    stored = len(json.dumps(compiled.data["answer"]["options"]))
    assert len(compiled.data["answer"]["options"]) == 120 and stored > 100_000
    assert _codes(compiled) == ["invalid_attribute"]
    # What is copied is the data the answer's controls start with, once, never the choices.
    assert sum(copied) < 2_000, (len(copied), sum(copied))


def test_a_checkbox_may_strike_its_label_through_once_checked() -> None:
    compiled = _controls('<checkbox bind="/data/a" lineThrough>Pack</checkbox>\n\n'
                         '<checkbox bind="/data/b" lineThrough="false">Ship</checkbox>\n\n<checkbox bind="/data/c">Pay</checkbox>')
    assert [compiled.components[block].get("lineThrough") for block in compiled.top] == [True, False, None]
    assert compiled.diagnostics == []


MARKS = '[{"value": 0, "label": "None"}, {"value": 4}, {"value": 8, "label": "All"}]'


def test_slider_marks_come_from_the_tag_or_from_data() -> None:
    written = _controls(f"<slider bind=\"/data/n\" label=\"Guests\" min=\"0\" max=\"8\" marks='{MARKS}'/>")
    assert written.diagnostics == []
    assert written.components["b1"]["marks"] == json.loads(MARKS)
    data = {"stops": json.loads(MARKS), "n": 4}
    from_data = compile_partial('<slider bind="/data/n" label="Guests" min="0" max="8" marks="/data/stops"/>',
                                final=True, format="lp-mdx", data=data)
    assert from_data.diagnostics == [] and from_data.components["b1"]["marks"] == json.loads(MARKS)
    surface = compile_answer('<slider bind="/data/n" label="Guests" min="0" max="8" marks="/data/stops"/>',
                             surface_id="ans", catalog_id=CATALOG, format="lp-mdx", data=data)
    assert surface["messages"][0]["createSurface"]["components"][1]["marks"] == json.loads(MARKS)


@pytest.mark.parametrize("marks", [
    "marks", "marks='not json'", "marks='{\"value\": 1}'", "marks='[1, 2]'", "marks='[{\"value\": \"1\"}]'",
    "marks='[{\"value\": true}]'", "marks='[{\"value\": 1, \"color\": \"red\"}]'",
    "marks='[{\"value\": 1, \"label\": \"\"}]'", "marks='[{\"value\": 99}]'", "marks='[{\"value\": 1}, {\"value\": 1}]'",
    "marks='" + json.dumps([{"value": n % 9} for n in range(21)]) + "'",
    'marks="/data/missing"', 'marks="/data/label"',
])
def test_slider_marks_that_do_not_fit_make_the_slider_its_text(marks: str) -> None:
    compiled = compile_partial(f'<slider bind="/data/n" label="Guests" min="0" max="8" {marks}/>', final=True,
                               format="lp-mdx", data={"n": 4, "label": "x"})
    assert [component["component"] for component in compiled.components.values()] == ["LPRichText_Default"]
    assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in compiled.diagnostics][0][0] in (
        "invalid_attribute", "undeclared_path")
    assert compiled.diagnostics[0]["message"].endswith("(marks)")


# -- carousels and tappable images ----------------------------------------------------------------

CAROUSEL_FIXTURE = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/renderer/carousel.json"
PHOTOS = {"photos": [{"url": f"https://example.com/{n}.jpg", "alt": f"Photo {n}"} for n in range(14)]}
PHOTO_ACTIONS = [AnswerAction.model_validate({
    "name": "open_photo", "risk": "low", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["photo"],
                       "properties": {"photo": {"type": "string"}}},
})]


def _media(count: int) -> str:
    return "\n".join(f'<carousel-media-item src="/photos/{n}/url" alt="Photo {n}"/>' for n in range(count))


def test_the_shared_carousel_fixture_is_what_the_compiler_sends_for_its_answer() -> None:
    fixture = json.loads(CAROUSEL_FIXTURE.read_text(encoding="utf-8"))
    actions = [AnswerAction.model_validate(action) for action in fixture["actions"]]
    bundle = compile_answer(fixture["answer"], surface_id="surface.carousel", catalog_id=CATALOG, format="lp-mdx",
                            actions=actions, data=fixture["data"])
    # The renderers are tested against these messages; an answer that compiles differently must
    # update the fixture, and every renderer with it.
    assert bundle["diagnostics"] == []
    assert bundle["messages"] == fixture["messages"]
    components = {c["id"]: c for c in fixture["messages"][0]["createSurface"]["components"]}
    for carousel in fixture["expect"]["carousels"]:
        pager = components[carousel["id"]]
        assert pager["component"] == "LPPager_Default" and len(pager["children"]) == carousel["items"]
        assert (pager["label"], pager["visibleItems"], pager.get("gap", "sm")) == (
            carousel["label"], carousel["visibleItems"], carousel["gap"])
    assert [i for i, c in components.items() if c.get("preview")] == fixture["expect"]["previewImages"]
    event = components[fixture["expect"]["hostEventImage"]["id"]]["tapAction"]["event"]
    assert event["name"] == "open_photo" and event["context"]["photo"] == "lobby"


def test_a_carousel_is_a_pager_with_one_child_per_item() -> None:
    text = f"""<carousel label="Photos of  the hotel" gap="md" visibleItems="3" showArrows="false">
<carousel-item>
<card><title size="sm">Room</title><text>Quiet.</text></card>
</carousel-item>
<carousel-item><title size="sm">Lobby</title><text>Open all night.</text></carousel-item>
{_media(2)}
</carousel>"""
    compiled = _compile(text, data=PHOTOS)
    assert compiled.diagnostics == [] and compiled.top == ["b1"]
    pager = compiled.components["b1"]
    assert pager == {"id": "b1", "component": "LPPager_Default", "children": ["b1.s1", "b1.s2", "b1.v1", "b1.v2"],
                     "label": "Photos of the hotel", "gap": "md", "visibleItems": 3, "showArrows": False}
    # Each item of blocks is one column; a photo is an image that opens in the preview.
    assert {k: compiled.components["b1.s2"][k] for k in ("component", "axis", "children")} == {
        "component": "LPStack_Default", "axis": "vertical", "children": ["b1.s2.h1", "b1.s2.p1"]}
    assert compiled.components["b1.s1"]["children"] == ["b1.s1.k1"]
    assert compiled.components["b1.v2"] == {
        "id": "b1.v2", "component": "LPImage_Default", "source": {"path": "/answer/images/b1.v2"},
        "alt": "Photo 1", "ratio": "feature", "preview": True}
    assert compiled.data["answer"]["images"]["b1.v1"] == "https://example.com/0.jpg"
    # With nothing written, the renderers' defaults stand: one item in view, a small gap, arrows.
    plain = _compile(f"<carousel>\n{_media(1)}\n</carousel>", data=PHOTOS)
    assert plain.components["b1"] == {"id": "b1", "component": "LPPager_Default", "children": ["b1.v1"]}


def test_a_carousel_item_may_be_hidden_and_an_empty_carousel_draws_nothing() -> None:
    hidden = _compile('<carousel>\n<carousel-item visible="false"><text>A</text></carousel-item>\n'
                      '<carousel-media-item src="/photos/0/url" alt="A" visible="/data/show"/>\n</carousel>',
                      data={**PHOTOS, "show": True})
    assert hidden.components["b1.s1"]["visible"] is False
    assert hidden.components["b1.v1"]["visible"] == {"path": "/data/show"}
    empty = _compile("Before.\n\n<carousel>\n<carousel-item>   </carousel-item>\n</carousel>\n\nAfter.")
    assert [_words(empty, block) for block in empty.top] == ["Before.", "After."]
    assert empty.diagnostics == []


@pytest.mark.parametrize(("text", "code", "shown"), [
    (f"<carousel>\n{_media(13)}\n</carousel>", "too_large", " ".join(f"Photo {n}" for n in range(13))),
    ('<carousel visibleItems="4">\n<carousel-item>A</carousel-item>\n</carousel>', "invalid_attribute", "A"),
    ('<carousel gap="xl">\n<carousel-item>A</carousel-item>\n</carousel>', "invalid_attribute", "A"),
    (f'<carousel label="{"x" * 201}">\n<carousel-item>A</carousel-item>\n</carousel>', "invalid_attribute", "A"),
    ("<carousel>\nloose words\n<carousel-item>A</carousel-item>\n</carousel>", "misplaced_tag", "loose words A"),
    ("<carousel>\n<card><text>A</text></card>\n</carousel>", "misplaced_tag", "A"),
    ("<carousel-item>alone</carousel-item>", "misplaced_tag", "alone"),
    ('<carousel-media-item src="/photos/0/url" alt="Alone"/>', "misplaced_tag", "Alone"),
    ('<card>\n<carousel-media-item src="/photos/0/url" alt="In a card"/>\n</card>', "misplaced_tag", "In a card"),
])
def test_a_carousel_written_wrong_shows_its_words(text: str, code: str, shown: str) -> None:
    compiled = _compile(text, data=PHOTOS)
    assert code in [d["code"] for d in compiled.diagnostics]
    assert "LPPager_Default" not in {c["component"] for c in compiled.components.values()}
    words = " ".join(_words(compiled, block_id) for block_id, component in compiled.components.items()
                     if component["component"] == "LPRichText_Default")
    assert " ".join(words.split()) == shown


def test_twelve_items_fit_and_a_carousel_never_goes_inside_another() -> None:
    assert len(_compile(f"<carousel>\n{_media(12)}\n</carousel>", data=PHOTOS).components["b1"]["children"]) == 12
    nested = _compile("<carousel>\n<carousel-item>\n<carousel>\n<carousel-item>Inner</carousel-item>\n</carousel>\n"
                      "</carousel-item>\n</carousel>")
    assert [c["component"] for c in nested.components.values()] == [
        "LPPager_Default", "LPStack_Default", "LPRichText_Default"]
    assert _words(nested, "b1.s1.p1") == "Inner"
    assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in nested.diagnostics] == [
        ("misplaced_tag", "(carousel)")]


def test_an_unresolved_or_invalid_carousel_image_shows_its_alt_text() -> None:
    compiled = _compile('<carousel>\n<carousel-media-item src="/photos/0/url" alt="Kept"/>\n'
                        '<carousel-media-item src="/photos/19/url" alt="Not loaded"/>\n'
                        '<carousel-media-item src="/bad" alt="Invalid image"/>\n</carousel>',
                        data={**PHOTOS, "bad": "data:text/plain,secret"})
    assert compiled.components["b1"]["children"] == ["b1.v1", "b1.p1", "b1.p2"]
    assert [_words(compiled, "b1.p1"), _words(compiled, "b1.p2")] == ["Not loaded", "Invalid image"]
    assert [d["code"] for d in compiled.diagnostics] == ["image_source_not_allowed", "unsafe_image"]
    assert list(compiled.data["answer"]["images"]) == ["b1.v1"]
    assert "secret" not in json.dumps(compiled.diagnostics)


def test_an_image_opens_the_preview_or_sends_a_declared_host_event() -> None:
    preview = _compile('<image src="/plans/0/chart" alt="Chart" preview/>')
    assert preview.components["b1"]["preview"] is True and "tapAction" not in preview.components["b1"]
    assert "preview" not in _compile('<image src="/plans/0/chart" alt="Chart" preview="false"/>').components["b1"]
    data = {**DATA, **PHOTOS}
    event = _compile('<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": "lobby"}\'/>',
                     actions=PHOTO_ACTIONS, data=data)
    assert event.diagnostics == []
    assert event.components["b1"]["tapAction"] == {"event": {"name": "open_photo", "context": {
        "_littlepress": {"handler": "host", "risk": "low", "loadingBehavior": "component", "invokesModel": False},
        "photo": "lobby"}}}
    assert "preview" not in event.components["b1"]
    # A tappable image is a button, so it needs a name: its alt text, or else its caption.
    captioned = _compile('<image src="/photos/2/url" alt="" caption="The lobby" action="open_photo" '
                         'payload=\'{"photo": "lobby"}\'/>', actions=PHOTO_ACTIONS, data=data)
    assert captioned.diagnostics == [] and captioned.components["b1"]["tapAction"]["event"]["name"] == "open_photo"
    for unnamed in ('<image src="/photos/2/url" alt="" action="open_photo" payload=\'{"photo": "lobby"}\'/>',
                    '<image src="/photos/2/url" alt=" " caption=" " action="open_photo"/>',
                    '<image src="/photos/2/url" action="open_photo"/>'):
        refused = _compile(unnamed, actions=PHOTO_ACTIONS, data=data)
        assert "LPImage_Default" not in {c["component"] for c in refused.components.values()}, unnamed
        assert [(d["code"], d["message"].rsplit(" ", 1)[-1]) for d in refused.diagnostics] == [
            ("invalid_attribute", "(alt)")], unnamed
        assert refused.data == {}
    for text, code in [
        ('<image src="/photos/2/url" alt="Lobby" action="delete_photo"/>', "undeclared_action"),
        ('<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": 1}\'/>', "invalid_payload"),
        ('<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": "a"}\' preview/>',
         "invalid_attribute"),
        ('<image src="/photos/2/url" alt="Lobby" payload=\'{"photo": "a"}\'/>', "invalid_attribute"),
    ]:
        fallback = _compile(text, actions=PHOTO_ACTIONS, data=data)
        assert [c["component"] for c in fallback.components.values()] == ["LPRichText_Default"], text
        assert _words(fallback, "b1") == "Lobby" and fallback.data == {}
        assert [d["code"] for d in fallback.diagnostics] == [code], text


def test_a_carousel_streams_whole_and_its_taps_wait_for_the_answer() -> None:
    text = (f'Look.\n\n<carousel label="Photos">\n{_media(3)}\n</carousel>\n\n'
            '<image src="/photos/0/url" alt="Big" preview/>\n\nDone.')
    final = _compile(text, data=PHOTOS)
    for cut in range(len(text) + 1):
        partial = _compile(text[:cut], final=False, data=PHOTOS)
        if "b2" in partial.components:
            # Only once its closing tag has arrived, and then exactly as the finished answer has it.
            assert text[:cut].count("</carousel>") == 1
            assert _subtree(partial.components, "b2") == _subtree(final.components, "b2")
    # The renderers hold arrows, previews and taps while answerState is "streaming".
    surface = compile_answer(text, surface_id="ans", catalog_id=CATALOG, done=False, format="lp-mdx",
                             data=PHOTOS)["messages"][0]["createSurface"]
    assert surface["dataModel"]["runtimeState"] == {"answerState": "streaming"}
    assert {c["id"]: c.get("preview") for c in surface["components"] if c["component"] == "LPImage_Default"} == {
        "b2.v1": True, "b2.v2": True, "b2.v3": True, "b3": True}


SECTIONED = """<table>
<table-row header><table-cell>Store</table-cell><table-cell>Item</table-cell><table-cell>Q1</table-cell></table-row>
<table-section label="East">
<table-row><table-cell rowSpan="2">Shanghai</table-cell><table-cell>Tea</table-cell><table-cell>1,200</table-cell></table-row>
<table-row><table-cell>Cake</table-cell><table-cell>860</table-cell></table-row>
</table-section>
<table-section label=" South ">
<table-row><table-cell>Canton</table-cell><table-cell>Tea</table-cell></table-row>
</table-section>
<table-row footer><table-cell colSpan="2">Total</table-cell><table-cell>3,040</table-cell></table-row>
</table>"""


def _cells(rows: list[list[dict[str, Any]]]) -> list[list[tuple[str, int, int]]]:
    return [[("".join(span["text"] for span in cell["content"]), cell.get("colSpan", 1), cell.get("rowSpan", 1))
             for cell in row] for row in rows]


def test_table_sections_head_their_rows_and_footer_rows_come_last() -> None:
    compiled = _controls(SECTIONED)
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert table["component"] == "LPTable_Default"
    assert _cells(table["header"]) == [[("Store", 1, 1), ("Item", 1, 1), ("Q1", 1, 1)]]
    assert _cells(table["rows"]) == [
        [("East", 3, 1)],
        [("Shanghai", 1, 2), ("Tea", 1, 1), ("1,200", 1, 1)],
        [("Cake", 1, 1), ("860", 1, 1)],
        [("South", 3, 1)],
        # A short row is filled; the section label is trimmed.
        [("Canton", 1, 1), ("Tea", 1, 1), ("", 1, 1)],
        [("Total", 2, 1), ("3,040", 1, 1)],
    ]
    assert table["sectionRows"] == [0, 3]
    assert table["footerRows"] == 1


def test_section_and_row_flags_put_rows_in_the_header_or_the_footer_wherever_written() -> None:
    compiled = _controls("""<table>
<table-section footer><table-row><table-cell>Sum</table-cell><table-cell>3</table-cell></table-row></table-section>
<table-row><table-cell>a</table-cell><table-cell>1</table-cell></table-row>
<table-section><table-row><table-cell>b</table-cell><table-cell>2</table-cell></table-row></table-section>
<table-section header><table-row><table-cell>Name</table-cell><table-cell>N</table-cell></table-row></table-section>
</table>""")
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert _cells(table["header"]) == [[("Name", 1, 1), ("N", 1, 1)]]
    assert _cells(table["rows"]) == [[("a", 1, 1), ("1", 1, 1)], [("b", 1, 1), ("2", 1, 1)],
                                     [("Sum", 1, 1), ("3", 1, 1)]]
    # A section without a label groups rows and draws nothing of its own.
    assert "sectionRows" not in table and table["footerRows"] == 1


def test_row_spans_take_their_columns_in_the_header_and_the_body() -> None:
    compiled = _controls("""<table>
<table-row header><table-cell rowSpan="2">Time</table-cell><table-cell colSpan="2" align="center">Week</table-cell></table-row>
<table-row header><table-cell>Mon</table-cell><table-cell>Tue</table-cell></table-row>
<table-row><table-cell>09:00</table-cell><table-cell rowSpan="2">Stand-up</table-cell><table-cell>Design</table-cell></table-row>
<table-row><table-cell>10:00</table-cell><table-cell>Review</table-cell></table-row>
<table-row><table-cell>11:00</table-cell></table-row>
</table>""")
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert len(table["columns"]) == 3
    assert _cells(table["header"]) == [[("Time", 1, 2), ("Week", 2, 1)], [("Mon", 1, 1), ("Tue", 1, 1)]]
    assert table["header"][0][1]["align"] == "center"
    # Row two has two free columns, row three is filled to three.
    assert _cells(table["rows"]) == [[("09:00", 1, 1), ("Stand-up", 1, 2), ("Design", 1, 1)],
                                     [("10:00", 1, 1), ("Review", 1, 1)],
                                     [("11:00", 1, 1), ("", 1, 1), ("", 1, 1)]]
    # A row span in the last column leaves the rows it covers short; they are filled to the left of it.
    edge = _controls("<table>\n<table-row><table-cell>a</table-cell><table-cell>b</table-cell>"
                     '<table-cell rowSpan="2">c</table-cell></table-row>\n'
                     "<table-row><table-cell>d</table-cell></table-row>\n</table>")
    assert edge.diagnostics == []
    assert _cells(edge.components["b1"]["rows"]) == [[("a", 1, 1), ("b", 1, 1), ("c", 1, 2)],
                                                    [("d", 1, 1), ("", 1, 1)]]


@pytest.mark.parametrize(("text", "code", "detail"), [
    # A span past its group: the end of the table, of a section, of the header, or into the footer.
    ('<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row>',
     "invalid_table_span", "rowSpan"),
    ('<table-section label="X"><table-row><table-cell rowSpan="2">a</table-cell></table-row></table-section>'
     '<table-section label="Y"><table-row><table-cell>b</table-cell></table-row></table-section>',
     "invalid_table_span", "rowSpan"),
    ('<table-row header><table-cell rowSpan="2">h</table-cell></table-row>'
     '<table-row><table-cell>a</table-cell></table-row>', "invalid_table_span", "rowSpan"),
    ('<table-row><table-cell rowSpan="2">a</table-cell></table-row>'
     '<table-row footer><table-cell>t</table-cell></table-row>', "invalid_table_span", "rowSpan"),
    # A column span over a column a row span above has taken.
    ('<table-row><table-cell>a</table-cell><table-cell rowSpan="2">b</table-cell></table-row>'
     '<table-row><table-cell colSpan="2">c</table-cell></table-row>', "invalid_table_span", "colSpan"),
    # Caps.
    ('<table-row><table-cell rowSpan="17">a</table-cell></table-row>', "invalid_attribute", "rowSpan"),
    ('<table-row><table-cell rowSpan="0">a</table-cell></table-row>', "invalid_attribute", "rowSpan"),
    ('<table-row><table-cell colSpan="17">a</table-cell></table-row>', "invalid_attribute", "colSpan"),
    ('<table-row><table-cell>a</table-cell></table-row>'
     + '<table-row footer><table-cell>t</table-cell></table-row>' * 5, "too_large", ""),
    # Seventeen columns, counting the one a row span above takes.
    ('<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row>'
     '<table-row>' + '<table-cell>y</table-cell>' * 16 + '</table-row>', "too_large", ""),
    # Where rows go.
    ('<table-section label="X"><table-row><table-cell>a</table-cell></table-row></table-section>'
     '<table-row><table-cell>b</table-cell></table-row>', "misplaced_tag", "table-row"),
    ('<table-section label="X"><table-row><table-cell>a</table-cell></table-row></table-section>'
     '<table-section><table-row><table-cell>b</table-cell></table-row></table-section>',
     "misplaced_tag", "table-section"),
    ('<table-section label="X"><table-row header><table-cell>a</table-cell></table-row></table-section>',
     "misplaced_tag", "table-row"),
    ('<table-section><table-section><table-row><table-cell>a</table-cell></table-row></table-section></table-section>',
     "misplaced_tag", "table-section"),
    ('<table-row footer><table-cell>t</table-cell></table-row>', "misplaced_tag", "table-row"),
    ('<table-section label="X"></table-section>', "misplaced_tag", "table-row"),
    # Attributes that cannot go together.
    ('<table-section label="X" header><table-row><table-cell>a</table-cell></table-row></table-section>',
     "invalid_attribute", "label"),
    ('<table-section label=" "><table-row><table-cell>a</table-cell></table-row></table-section>',
     "invalid_attribute", "label"),
    ('<table-section header footer><table-row><table-cell>a</table-cell></table-row></table-section>',
     "invalid_attribute", "footer"),
    ('<table-row header footer><table-cell>a</table-cell></table-row>', "invalid_attribute", "footer"),
    ('<table-section label="X" visible="false"><table-row><table-cell>a</table-cell></table-row></table-section>',
     "invalid_attribute", "visible"),
])
def test_a_table_that_cannot_be_drawn_falls_back_to_its_text(text: str, code: str, detail: str) -> None:
    compiled = _controls(f"Before.\n\n<table>\n{text}\n</table>\n\nAfter.")
    assert _codes(compiled) == [code]
    assert compiled.diagnostics[0]["message"].endswith(f"({detail})" if detail else "instead")
    assert {c["component"] for c in compiled.components.values()} == {"LPRichText_Default"}
    assert _words(compiled, compiled.top[0]) == "Before." and _words(compiled, compiled.top[-1]) == "After."


def test_section_parts_outside_a_table_are_misplaced() -> None:
    compiled = _controls('<table-section label="X"><table-row><table-cell>a</table-cell></table-row></table-section>')
    assert _codes(compiled) == ["misplaced_tag"]
    assert [_words(compiled, block) for block in compiled.top] == ["a"]


def test_a_row_divider_is_accepted_but_not_drawn() -> None:
    compiled = _controls('<table>\n<table-section label="X" rowDivider><table-row><table-cell>a</table-cell>'
                         '</table-row></table-section>\n</table>')
    assert _codes(compiled) == ["ignored_attribute"]
    assert compiled.components["b1"]["sectionRows"] == [0]


def test_a_password_input_binds_like_any_text_field() -> None:
    compiled = _controls('<input bind="/data/login/password" name="password" label="Password" inputType="password" '
                         'placeholder="At least 8 characters" required/>', data={})
    field = next(c for c in compiled.components.values() if c["component"] == "LPInputField_Default")
    assert {k: field[k] for k in ("inputType", "validation", "required", "value", "valuePath", "fieldId")} == {
        "inputType": "password", "validation": "none", "required": True,
        "value": {"path": "/data/login/password"}, "valuePath": "/data/login/password", "fieldId": "password"}
    assert field["placeholder"] == "At least 8 characters"
    assert compiled.data["data"] == {"login": {"password": ""}}


def test_tables_and_a_password_field_pass_the_catalog_and_the_contract() -> None:
    answer = SECTIONED + '\n\n<input bind="/data/pin" label="PIN" inputType="password"/>'
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_t", "surface_id": "ans_t", "revision": 1, "answer": answer,
        "done": True, "locale": "en-US", "format": "lp-mdx", "actions": [], "data": {}})
    artifact = compile_answer_artifact(request)
    SurfaceArtifact.model_validate(artifact)
    assert "diagnostics" not in artifact
    components = {c["id"]: c for c in artifact["messages"][0]["createSurface"]["components"]}
    assert components["b1"]["sectionRows"] == [0, 3] and components["b2"]["inputType"] == "password"


def test_a_row_the_cells_above_fill_completely_is_kept_empty_so_their_span_ends_where_written() -> None:
    compiled = _controls("""<table>
<table-row header><table-cell>Day</table-cell><table-cell>Hours</table-cell></table-row>
<table-row><table-cell rowSpan="2" colSpan="2">Closed for the holiday</table-cell></table-row>
<table-row></table-row>
<table-row><table-cell>Mon</table-cell><table-cell>9-5</table-cell></table-row>
</table>""")
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    # Two columns, not four: the empty row takes the span's second row.
    assert len(table["columns"]) == 2
    assert _cells(table["rows"]) == [[("Closed for the holiday", 2, 2)], [], [("Mon", 1, 1), ("9-5", 1, 1)]]


def test_an_empty_row_a_span_covers_in_part_is_filled_and_one_no_span_reaches_is_dropped() -> None:
    compiled = _controls("""<table>
<table-row></table-row>
<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row>
<table-row></table-row>
<table-row><table-cell>c</table-cell><table-cell>d</table-cell></table-row>
<table-row></table-row>
</table>""")
    assert compiled.diagnostics == []
    assert _cells(compiled.components["b1"]["rows"]) == [
        [("a", 1, 2), ("b", 1, 1)], [("", 1, 1)], [("c", 1, 1), ("d", 1, 1)]]


def test_covered_empty_rows_count_in_the_header_sections_and_footer_too() -> None:
    compiled = _controls("""<table>
<table-row header><table-cell rowSpan="2">Time</table-cell><table-cell rowSpan="2">Room</table-cell></table-row>
<table-row header></table-row>
<table-section label="Monday">
<table-row><table-cell colSpan="2" rowSpan="2">Off-site</table-cell></table-row>
<table-row></table-row>
</table-section>
<table-section footer>
<table-row><table-cell rowSpan="2" colSpan="2">See you</table-cell></table-row>
<table-row></table-row>
</table-section>
<table-row><table-cell>x</table-cell></table-row>
</table>""")
    assert _codes(compiled) == ["misplaced_tag"]  # a plain row after a labelled section
    compiled = _controls("""<table>
<table-row header><table-cell rowSpan="2">Time</table-cell><table-cell rowSpan="2">Room</table-cell></table-row>
<table-row header></table-row>
<table-section label="Monday">
<table-row><table-cell colSpan="2" rowSpan="2">Off-site</table-cell></table-row>
<table-row></table-row>
</table-section>
<table-section footer>
<table-row><table-cell rowSpan="2" colSpan="2">See you</table-cell></table-row>
<table-row></table-row>
</table-section>
</table>""")
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert len(table["columns"]) == 2
    assert _cells(table["header"]) == [[("Time", 1, 2), ("Room", 1, 2)], []]
    assert _cells(table["rows"]) == [[("Monday", 2, 1)], [("Off-site", 2, 2)], [], [("See you", 2, 2)], []]
    assert table["sectionRows"] == [0] and table["footerRows"] == 2


def test_a_span_still_cannot_run_past_its_group_through_empty_rows() -> None:
    compiled = _controls("""<table>
<table-section label="A"><table-row><table-cell rowSpan="3">a</table-cell></table-row><table-row></table-row></table-section>
<table-section label="B"><table-row><table-cell>b</table-cell></table-row></table-section>
</table>""")
    assert _codes(compiled) == ["invalid_table_span"]


EDGE_SPANS_AFTER_SECTIONS = """<table>
<table-section label="一月">
<table-row><table-cell>收入</table-cell><table-cell>¥12,000</table-cell></table-row>
</table-section>
<table-section label="二月">
<table-row><table-cell>收入</table-cell><table-cell>¥9,800</table-cell></table-row>
</table-section>
<table-row header><table-cell rowSpan="2" colSpan="2" align="center">家庭账本</table-cell></table-row>
<table-row header></table-row>
<table-row footer><table-cell rowSpan="2" colSpan="2">两个月合计 ¥21,800</table-cell></table-row>
<table-row footer></table-row>
</table>"""


def test_header_and_footer_spans_written_after_a_labelled_section_move_to_the_edges() -> None:
    compiled = _controls(EDGE_SPANS_AFTER_SECTIONS)
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert _cells(table["header"]) == [[("家庭账本", 2, 2)], []]
    assert _cells(table["rows"]) == [[("一月", 2, 1)], [("收入", 1, 1), ("¥12,000", 1, 1)],
                                     [("二月", 2, 1)], [("收入", 1, 1), ("¥9,800", 1, 1)],
                                     [("两个月合计 ¥21,800", 2, 2)], []]
    assert table["sectionRows"] == [0, 2] and table["footerRows"] == 2
    # The shared renderer fixture draws exactly this table.
    fixture = json.loads((Path(__file__).resolve().parents[2]
                          / "ui-foundation/surface/contracts/fixtures/renderer/answer-blocks.json").read_text())
    drawn = next(c for c in fixture["messages"][0]["createSurface"]["components"] if c["id"] == "b17")
    assert {**table, "id": "b17"} == drawn


@pytest.mark.parametrize("where", ["before", "after"])
def test_header_and_footer_rows_are_free_of_the_section_rule_wherever_written(where: str) -> None:
    edges = ('<table-row header><table-cell rowSpan="2" colSpan="2">H</table-cell></table-row>'
             '<table-row header></table-row>'
             '<table-row footer><table-cell>T</table-cell><table-cell>1</table-cell></table-row>')
    body = ('<table-section label="S"><table-row><table-cell>a</table-cell><table-cell>b</table-cell>'
            '</table-row></table-section>')
    compiled = _controls(f"<table>\n{edges + body if where == 'before' else body + edges}\n</table>")
    assert compiled.diagnostics == []
    table = compiled.components["b1"]
    assert _cells(table["header"]) == [[("H", 2, 2)], []]
    assert _cells(table["rows"])[-1] == [("T", 1, 1), ("1", 1, 1)] and table["footerRows"] == 1


def test_after_a_labelled_section_an_empty_body_row_is_dropped_and_a_written_one_is_misplaced() -> None:
    body = '<table-section label="S"><table-row><table-cell>a</table-cell></table-row></table-section>'
    assert _controls(f"<table>\n{body}<table-row></table-row>\n</table>").diagnostics == []
    late = _controls(f"<table>\n{body}<table-row><table-cell>b</table-cell></table-row>\n</table>")
    assert _codes(late) == ["misplaced_tag"]


def test_popover_compiles_with_button_and_text_triggers_and_passes_catalog_check() -> None:
    src = """<popover placement="bottom" label="Fee breakdown" closeLabel="Dismiss">
<popover-trigger><button variant="outline" intent="ink" size="sm">View fees</button></popover-trigger>
<popover-content>
<text size="sm">Origination fee: 0.5%</text>
<text size="sm">Escrow reserve: 2 months</text>
</popover-content>
</popover>

<popover placement="top">
<popover-trigger>Details</popover-trigger>
<popover-content>
<text>Simple note</text>
</popover-content>
</popover>"""
    compiled = _compile(src)
    assert compiled.diagnostics == []
    first = compiled.components[compiled.top[0]]
    assert first["component"] == "LPPopover_Default"
    assert first["placement"] == "bottom"
    assert first["label"] == "Fee breakdown"
    assert first["closeLabel"] == "Dismiss"
    assert first["triggerVariant"] == "outline"
    assert first["triggerIntent"] == "ink"
    assert first["triggerSize"] == "sm"
    assert len(first["children"]) == 2
    trigger, content = (compiled.components[cid] for cid in first["children"])
    # Plain trigger button unwraps to rich text so Web never renders nested <button>.
    assert trigger["component"] == "LPRichText_Default"
    assert _words(compiled, trigger["id"]) == "View fees"
    assert content["component"] == "LPStack_Default"
    assert len(content["children"]) == 2

    second = compiled.components[compiled.top[1]]
    assert second["component"] == "LPPopover_Default"
    assert second["placement"] == "top"
    assert "triggerVariant" not in second
    assert _words(compiled, second["children"][0]) == "Details"
    assert _words(compiled, second["children"][1]) == "Simple note"

    surface = compile_answer(src, surface_id="ans.popover", catalog_id=CATALOG, format="lp-mdx")
    assert surface["messages"][0]["createSurface"]["components"]


@pytest.mark.parametrize("snippet,expected_code", [
    ('<popover><popover-trigger>A</popover-trigger></popover>', "misplaced_tag"),
    ('<popover><popover-content><text>B</text></popover-content></popover>', "misplaced_tag"),
    ('<popover>stray<popover-trigger>A</popover-trigger><popover-content><text>B</text></popover-content></popover>',
     "misplaced_tag"),
    ('<popover><popover-trigger><button action="confirm_order" payload=\'{"id":"A"}\'>Go</button></popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "invalid_attribute"),
    ('<popover placement="diagonal"><popover-trigger>A</popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "invalid_attribute"),
    ('<popover label="   "><popover-trigger>A</popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "invalid_attribute"),
    ('<popover><popover-trigger>See [docs](https://example.com)</popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "misplaced_tag"),
    ('<popover><popover-trigger><Link url="https://example.com">Docs</Link></popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "misplaced_tag"),
    ('<popover><popover-trigger><segmented-control><segment label="A"><text>1</text></segment>'
     '<segment label="B"><text>2</text></segment></segmented-control></popover-trigger>'
     '<popover-content><text>B</text></popover-content></popover>', "misplaced_tag"),
    ('<popover-trigger>Orphan trigger</popover-trigger>', "misplaced_tag"),
    ('<popover-content><text>Orphan content</text></popover-content>', "misplaced_tag"),
])
def test_invalid_or_misplaced_popover_degrades_cleanly_to_text(snippet: str, expected_code: str) -> None:
    compiled = _compile(snippet)
    assert any(d["code"] == expected_code for d in compiled.diagnostics), compiled.diagnostics
    assert all(c["component"] != "LPPopover_Default" for c in compiled.components.values())


def test_nested_popover_degrades_inner_while_keeping_outer() -> None:
    snippet = (
        '<popover><popover-trigger>A</popover-trigger><popover-content>'
        '<popover><popover-trigger>Inner</popover-trigger><popover-content><text>Nested</text></popover-content></popover>'
        '</popover-content></popover>'
    )
    compiled = _compile(snippet)
    assert any(d["code"] == "misplaced_tag" for d in compiled.diagnostics), compiled.diagnostics
    popovers = [c for c in compiled.components.values() if c["component"] == "LPPopover_Default"]
    assert len(popovers) == 1


def test_popover_rejects_form_controls_spanning_outer_form_but_allows_standalone_form_inside() -> None:
    # A form control hidden inside a popover belonging to an outer form would bypass validation while closed.
    spanning = (
        '<form action="book" submitLabel="Register">\n'
        '<popover><popover-trigger>Extra</popover-trigger><popover-content>\n'
        '<input bind="/data/guest" name="guest" label="Guest" required/>\n'
        '</popover-content></popover>\n'
        '</form>'
    )
    compiled = _controls(spanning, data={"guest": ""})
    assert any(d["code"] == "misplaced_tag" for d in compiled.diagnostics), compiled.diagnostics
    assert all(c["component"] != "LPPopover_Default" for c in compiled.components.values())

    # A complete standalone form inside popover-content is valid.
    inside = (
        '<popover><popover-trigger>Book now</popover-trigger><popover-content>\n'
        '<form action="book" submitLabel="Register">\n'
        '<input bind="/data/guest" name="guest" label="Guest" required/>\n'
        '</form>\n'
        '</popover-content></popover>'
    )
    ok = _controls(inside, data={"guest": ""})
    assert ok.diagnostics == []
    assert any(c["component"] == "LPPopover_Default" for c in ok.components.values())
    assert any(c["component"] == "LPForm_Default" for c in ok.components.values())


def test_popover_waits_for_closing_tag_while_streaming() -> None:
    partial = compile_partial(
        'Intro text.\n\n<popover><popover-trigger>Info</popover-trigger><popover-content><text>Still typing',
        final=False, format="lp-mdx",
    )
    assert all(c["component"] != "LPPopover_Default" for c in partial.components.values())
    assert len(partial.top) == 1


def test_segmented_control_switches_segment_panels_and_passes_catalog_check() -> None:
    src = """<segmented-control default="1">
<segment label="Monthly">
<text>Pay $29 every month.</text>
</segment>
<segment label="Yearly">
<title size="sm">Save 20%</title>
<text>Pay $278 once a year.</text>
</segment>
</segmented-control>"""
    compiled = _compile(src)
    assert compiled.diagnostics == []
    tabs = compiled.components[compiled.top[0]]
    assert tabs["component"] == "LPTabs_Default"
    assert tabs["variant"] == "segmented"
    assert tabs["labels"] == ["Monthly", "Yearly"]
    assert tabs["initialIndex"] == 1
    assert len(tabs["children"]) == 2
    assert compiled.components[tabs["children"][0]]["component"] == "LPRichText_Default"
    assert compiled.components[tabs["children"][1]]["component"] == "LPStack_Default"

    selected_src = """<segmented-control>
<segment label="Overview"><text>Summary</text></segment>
<segment label="Specs" selected><text>Details</text></segment>
</segmented-control>"""
    selected_compiled = _compile(selected_src)
    assert selected_compiled.diagnostics == []
    assert selected_compiled.components[selected_compiled.top[0]]["initialIndex"] == 1

    surface = compile_answer(src, surface_id="ans.seg.tabs", catalog_id=CATALOG, format="lp-mdx")
    assert surface["messages"][0]["createSurface"]["components"]


def test_segmented_control_binds_data_path_and_works_inside_forms() -> None:
    src = """<form action="book" submitLabel="Confirm">
<segmented-control bind="/data/guest" name="guest" label="Billing">
<option value="monthly">Monthly</option>
<option value="yearly">Yearly</option>
</segmented-control>
</form>"""
    compiled = _controls(src, data={"guest": "monthly"})
    assert compiled.diagnostics == []
    form = compiled.components[compiled.top[0]]
    assert form["component"] == "LPForm_Default"
    choice = compiled.components[form["children"][0]]
    assert choice["component"] == "LPChoiceGroup_Default"
    assert choice["variant"] == "segmented"
    assert choice["multiple"] is False
    assert choice["valuePath"] == "/data/guest"
    assert compiled.data["answer"]["options"][choice["id"]] == [
        {"value": "monthly", "label": "Monthly"},
        {"value": "yearly", "label": "Yearly"},
    ]

    # Standalone bound segmented-control declares its path when not in data.
    standalone = compile_partial(
        '<segmented-control bind="/data/billing" label="Billing">'
        '<option value="monthly">Monthly</option><option value="yearly">Yearly</option>'
        '</segmented-control>\n\n<button set="/data/billing" value="yearly">Switch</button>',
        final=True, format="lp-mdx", data={},
    )
    assert standalone.diagnostics == []
    assert standalone.data["data"]["billing"] == ""
    assert standalone.components[standalone.top[0]]["variant"] == "segmented"

    surface = compile_answer(
        '<segmented-control bind="/data/billing" label="Billing">'
        '<option value="monthly">Monthly</option><option value="yearly">Yearly</option>'
        '</segmented-control>',
        surface_id="ans.seg.choice", catalog_id=CATALOG, format="lp-mdx", data={"billing": "yearly"},
    )
    assert surface["messages"][0]["createSurface"]["components"]


@pytest.mark.parametrize("snippet,expected_code", [
    ('<segmented-control></segmented-control>', "misplaced_tag"),
    ('<segmented-control default="3"><segment label="A"><text>1</text></segment></segmented-control>',
     "invalid_attribute"),
    ('<segmented-control default="0"><segment label="A" selected><text>1</text></segment></segmented-control>',
     "invalid_attribute"),
    ('<segmented-control><segment label="A" selected><text>1</text></segment>'
     '<segment label="B" selected><text>2</text></segment></segmented-control>', "invalid_attribute"),
    ('<segmented-control label="Billing"><segment label="A"><text>1</text></segment></segmented-control>',
     "invalid_attribute"),
    ('<segmented-control bind="/data/x" label="Billing" default="0"><option value="a">A</option></segmented-control>',
     "invalid_attribute"),
    ('<segmented-control bind="/data/x" label="Billing"><segment label="A"><text>1</text></segment></segmented-control>',
     "misplaced_tag"),
    ('<segment label="Orphan"><text>Text</text></segment>', "misplaced_tag"),
])
def test_invalid_or_misplaced_segmented_control_degrades_to_text(snippet: str, expected_code: str) -> None:
    compiled = _compile(snippet, data={"x": "a"})
    assert any(d["code"] == expected_code for d in compiled.diagnostics), compiled.diagnostics
    assert all(c["component"] not in ("LPTabs_Default", "LPChoiceGroup_Default")
               for c in compiled.components.values())


_RANGES_SAMPLE = (
    "# Title\r\n\r\nText with **bold**, `code`, [a link](https://example.com) and $x^2$.\n\n"
    "| Plan | Price |\n| --- | --- |\n| A | 12 |\n\n> quoted\n> **still open\n\n"
    "- one\n  - nested\n- [ ] task\n\n1. first\n2) second\n\n```py\nprint(1)\n```\n\n"
    "$$\nx^2\n$$\n\n    indented\n\n<callout tone=\"info\">\nInside **a** tag\n</callout>\n\n"
    "<chart type=\"bar\" data=\"/data/rows\" />\n\n[ref]: https://example.com\n\nNUL \0 here\n---\n"
)


def test_top_level_ranges_match_a_full_parse_at_every_cut() -> None:
    from littlepress_generation.answer.markdown import _MD, _MDX, top_level_ranges

    for parser in (_MD, _MDX):
        for cut in range(len(_RANGES_SAMPLE) + 1):
            text = _RANGES_SAMPLE[:cut]
            full = [(token.map[0], token.map[1]) for token in parser.parse(text)
                    if token.level == 0 and token.map is not None and token.nesting in (0, 1)]
            assert top_level_ranges(text, parser=parser) == full, cut
