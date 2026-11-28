"""The whole-answer compiler: Markdown in, the phase-1 components out, for every client."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from littlepress_foundation.contracts import AnswerAction
from littlepress_foundation.contracts.a2ui.validation import validate_a2ui_envelope_messages

from littlepress_generation.answer.checks import AnswerCompileError, check_messages
from littlepress_generation.answer.compiler import append_widget, compile_answer
from littlepress_generation.answer.markdown import (
    ANSWER_COMPONENTS,
    compile_markdown,
)
from littlepress_generation.answer.streaming import AnswerStream, hold_unclosed_marks, root_component

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "ui-foundation/surface/contracts/fixtures/renderer"
CATALOG = "https://littlepress.ai/catalogs/base"

ANSWER = """## 三种还款方式怎么选

按你给的条件，贷款 **¥800,000**、期限 `30 年`，年利率 3.1%。算法说明见[还款规则](https://example.com/loan-rules)。

1. **等额本息**：每月还款额固定。
   - 适合收入稳定的人
   - 前几年还的大多是利息
2. **等额本金**：每月本金固定，月供逐月减少。
3. **先息后本**：前期只还利息，到期还本金。

| 方式 | 首月月供 | 总利息 |
| :-- | --: | --: |
| 等额本息 | ¥3,416 | **¥429,860** |

- [x] 已核对收入证明
- [ ] 还要补近 6 个月的银行流水

> 原方案的 ~~4.2%~~ 利率已经下调，*最终以合同为准*。<b>写在回答里的 HTML</b>

```python
r = rate / 12
```

$$
M = P \\frac{r(1+r)^n}{(1+r)^n - 1}
$$

---

经办人：王经理\\
办理网点：见合同首页
"""


def _by_id(components: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {component["id"]: component for component in components}


def test_a_markdown_answer_becomes_the_blocks_the_shared_fixture_describes() -> None:
    compiled = compile_markdown(ANSWER)
    fixture = json.loads((FIXTURES / "answer-blocks.json").read_text())
    expected = _by_id(fixture["messages"][0]["createSurface"]["components"])
    got = compiled.components
    assert compiled.top == ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10"]
    # The same ids, kinds and spans as the fixture renderers test against.
    for block_id in ["b1", "b2", "b3", "b3.i1", "b3.i3.p1", "b3.i1.p1", "b3.i1.l1", "b3.i1.l1.i2.p1", "b5.i1", "b5.i2"]:
        assert got[block_id] == expected[block_id], block_id
    assert got["b4"]["columns"] == expected["b4"]["columns"]
    assert got["b4"]["header"] == expected["b4"]["header"]
    assert got["b4"]["rows"][0] == expected["b4"]["rows"][0]
    assert got["b6.p1"]["content"][:4] == expected["b6.p1"]["content"][:4]
    assert {k: v for k, v in got["b7"].items() if k != "tokens"} == {
        "id": "b7", "component": "LPCodeBlock_Default", "code": "r = rate / 12\n", "language": "python"}
    # Tokens spell the code exactly and carry only the kinds the component defines.
    assert "".join(token["text"] for token in got["b7"]["tokens"]) == got["b7"]["code"]
    assert [token["kind"] for token in got["b7"]["tokens"] if token["text"].strip()] == [
        "variable", "operator", "variable", "operator", "number"]
    assert got["b8"]["tex"] == expected["b8"]["tex"]
    assert got["b10"]["content"] == [{"text": "经办人：王经理\n办理网点：见合同首页"}]


def test_raw_html_stays_text_and_absolute_links_go_to_the_host() -> None:
    compiled = compile_markdown("看<b>这里</b>，[帮助](https://example.com/help)、[写信](mailto:a@example.com)、"
                                "[地图](maps://?q=kyoto)。")
    spans = compiled.components["b1"]["content"]
    assert "".join(span["text"] for span in spans) == "看<b>这里</b>，帮助、写信、地图。"
    links = [span["action"]["functionCall"]["args"]["url"] for span in spans if "action" in span]
    assert links == ["https://example.com/help", "mailto:a@example.com", "maps://?q=kyoto"]


def test_the_compiled_answer_is_valid_for_the_catalog() -> None:
    bundle = compile_answer(ANSWER, surface_id="answer.test", catalog_id=CATALOG)
    assert validate_a2ui_envelope_messages(bundle["messages"]) == []
    fixture = json.loads((FIXTURES / "answer-blocks.json").read_text())
    assert validate_a2ui_envelope_messages(fixture["messages"]) == []


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _apply(state: dict[str, dict[str, Any]], messages: list[dict[str, Any]]) -> None:
    for message in messages:
        body = message.get("createSurface") or message.get("updateComponents") or {}
        for component in body.get("components", []):
            state[component["id"]] = component


def test_an_open_mark_is_held_back_while_streaming_and_shown_as_written_if_it_never_closes() -> None:
    clock = _Clock()
    stream = AnswerStream("answer.stream", CATALOG, clock=clock)
    state: dict[str, dict[str, Any]] = {}
    _apply(state, stream.feed("按你给的条件，贷款 **¥800"))
    assert state["b1"]["streaming"] is True
    assert state["b1"]["content"] == [{"text": "按你给的条件，贷款 ¥800"}]
    clock.now += 0.1
    _apply(state, stream.feed(",000**。"))
    assert state["b1"]["content"][1] == {"text": "¥800,000", "marks": ["bold"]}
    # A second answer whose ** never closes: the last compile shows it literally.
    other = AnswerStream("answer.other", CATALOG, clock=clock)
    other_state: dict[str, dict[str, Any]] = {}
    _apply(other_state, other.feed("只写了一半 **未闭合"))
    assert other_state["b1"]["content"] == [{"text": "只写了一半 未闭合"}]
    _apply(other_state, other.finish())
    assert other_state["b1"] == {"id": "b1", "component": "LPRichText_Default", "role": "body",
                                 "content": [{"text": "只写了一半 **未闭合"}]}


def test_a_finished_block_is_sent_once_more_without_streaming_and_then_never_again() -> None:
    clock = _Clock()
    stream = AnswerStream("answer.stream", CATALOG, clock=clock)
    state: dict[str, dict[str, Any]] = {}
    _apply(state, stream.feed("第一段。\n\n1. 等额本"))
    assert "streaming" not in state["b1"]
    # Only the open text carries the flag; the list and item around it only gain children.
    assert "streaming" not in state["b2"] and "streaming" not in state["b2.i1"]
    assert state["b2.i1.p1"]["streaming"] is True
    clock.now += 0.1
    update = stream.feed("息\n2. 等额本金")
    sent = [component["id"] for message in update for component in message["updateComponents"]["components"]]
    assert "b1" not in sent
    _apply(state, update)
    assert "streaming" not in state["b2.i1.p1"] and state["b2.i2.p1"]["streaming"] is True
    _apply(state, stream.finish())
    assert not any(component.get("streaming") for component in state.values())


def test_replacements_wait_for_the_minimum_interval() -> None:
    clock = _Clock()
    stream = AnswerStream("answer.stream", CATALOG, clock=clock)
    first = stream.feed("一")
    assert any("updateComponents" in message for message in first)
    clock.now += 0.01
    assert stream.feed("二") == []
    clock.now += 0.05
    assert stream.feed("三")


def test_a_widget_after_the_answer_keeps_reading_and_writing_the_same_data() -> None:
    fixture = json.loads((FIXTURES / "action-payload.json").read_text())
    widget = copy.deepcopy(fixture["bundle"]["messages"])
    base = json.loads((ROOT / "ui-foundation/surface/contracts/catalog/base-catalog.json").read_text())
    wire = {c["name"]: c["wire_name"] for c in base["components"]}
    for item in widget[0]["createSurface"]["components"]:
        item["component"] = wire.get(item["component"], item["component"])
    original = _by_id(widget[0]["createSurface"]["components"])
    answer = compile_markdown("先看这三家。")
    components, data = append_widget([root_component(answer.top), *answer.ordered()],
                                     {"runtimeState": {"answerState": "done"}}, widget)
    by_id = _by_id(components)
    assert by_id["root"]["children"] == ["b1", "w.root"] or by_id["root"]["children"][-1].startswith("w.")
    for old_id, old in original.items():
        new = by_id["w." + old_id]
        # Bindings, an input's valuePath and every action context are unchanged; only ids move.
        for key in ("value", "valuePath", "text", "label", "tapAction", "submitAction", "itemId", "items"):
            if key in old:
                assert new[key] == old[key], (old_id, key)
    source = widget[0]["createSurface"]["dataModel"]
    assert data["data"] == source["data"]
    assert data["runtimeState"] == {**source["runtimeState"], "answerState": "done"}
    # An edit writes where the submit reads: the field's valuePath and its value binding agree.
    field = next(c for c in components if c["component"] in ("lp.input-field", "LPInputField_Default"))
    assert field["value"] == {"path": field["valuePath"]}
    pointer = field["valuePath"].strip("/").split("/")
    edited = copy.deepcopy(data)
    target = edited
    for part in pointer[:-1]:
        target = target[part]
    target[pointer[-1]] = "靠窗的位置"
    reread: Any = edited
    for part in pointer:
        reread = reread[part]
    assert reread == "靠窗的位置"
    messages = [{"version": "v1.0", "createSurface": {"surfaceId": "s", "catalogId": CATALOG,
                                                      "components": components, "dataModel": data}}]
    assert check_messages(messages) == messages


def test_a_widget_whose_data_would_replace_the_answers_is_refused() -> None:
    widget = [{"version": "v1.0", "createSurface": {"surfaceId": "w", "catalogId": CATALOG, "components": [
        {"id": "root", "component": "LPText_Default", "role": "body", "text": "x"}], "dataModel": {"answer": 1}}}]
    try:
        append_widget([root_component([])], {"answer": 2}, widget)
    except AnswerCompileError:
        pass
    else:
        raise AssertionError("expected the conflict to be refused")


def test_long_content_is_split_never_cut() -> None:
    code = "".join(f"line_{index} = {index}\n" for index in range(1800))  # about 25,000 characters
    tex = "x" * 2100
    long_text = "很长的一段话" * 700  # 4,200 characters
    rows = "\n".join(f"| 第 {index} 行 | {index} |" for index in range(205))
    markdown = f"```python\n{code}```\n\n$$\n{tex}\n$$\n\n{long_text}\n\n| 行 | 值 |\n| -- | -- |\n{rows}\n"
    bundle = compile_answer(markdown, surface_id="s", catalog_id=CATALOG)
    components = bundle["messages"][0]["createSurface"]["components"]
    codes = [c for c in components if c["component"] == "LPCodeBlock_Default" and c.get("language") == "python"]
    assert len(codes) > 1 and "".join(c["code"] for c in codes) == code
    latex = [c for c in components if c.get("language") == "latex"]
    assert latex and latex[0]["code"].strip() == tex
    paragraph = next(c for c in components if c["component"] == "LPRichText_Default" and c["content"][0]["text"].startswith("很长"))
    assert all(len(span["text"]) <= 4000 for span in paragraph["content"])
    assert "".join(span["text"] for span in paragraph["content"]) == long_text
    table_text = "".join(span["text"] for c in components if c["component"] == "LPRichText_Default"
                         and c["content"][0]["text"].startswith("行 · 值") for span in c["content"])
    assert "第 204 行 · 204" in table_text


def test_a_table_row_is_sent_only_once_its_line_ends() -> None:
    clock = _Clock()
    stream = AnswerStream("answer.table", CATALOG, clock=clock)
    state: dict[str, dict[str, Any]] = {}
    _apply(state, stream.feed("| 方案 | 金额 |\n| -- | --: |\n| 方案A | 12"))
    assert "b1" not in state or state["b1"]["component"] != "LPTable_Default" or not state["b1"]["rows"] \
        or state["b1"]["rows"][-1][1]["content"] != [{"text": "12"}]
    clock.now += 0.1
    _apply(state, stream.feed("00 |\n"))
    assert state["b1"]["rows"][-1][1]["content"] == [{"text": "1200"}]


def test_the_compiler_only_emits_the_chat_answer_scope() -> None:
    bundle = compile_answer(ANSWER, surface_id="s", catalog_id=CATALOG)
    kinds = {component["component"] for component in bundle["messages"][0]["createSurface"]["components"]}
    assert kinds <= ANSWER_COMPONENTS


def test_hold_unclosed_marks_leaves_closed_marks_and_code_fences_alone() -> None:
    assert hold_unclosed_marks("a **b** c") == "a **b** c"
    assert hold_unclosed_marks("* 条目") == "* 条目"
    assert hold_unclosed_marks("```py\nprint('**')") == "```py\nprint('**')"
    assert hold_unclosed_marks("看 [账单](https://exa") == "看 账单"


def test_the_answer_says_it_is_streaming_from_the_first_message_until_the_last() -> None:
    clock = _Clock()
    stream = AnswerStream("answer.stream", CATALOG, clock=clock)
    first = stream.feed("")
    assert first[0]["createSurface"]["dataModel"] == {"runtimeState": {"answerState": "streaming"}}
    clock.now += 0.1
    stream.feed("一段。")
    last = stream.finish()
    assert last[-1] == {"version": "v1.0", "updateDataModel": {
        "surfaceId": "answer.stream", "path": "/runtimeState/answerState", "value": "done"}}


def test_a_widget_is_taken_as_it_finally_is_after_its_updates() -> None:
    widget = [
        {"version": "v1.0", "createSurface": {"surfaceId": "w", "catalogId": CATALOG, "components": [
            {"id": "root", "component": "LPText_Default", "role": "title", "text": {"path": "/data/title"}}],
            "dataModel": {"data": {"title": "Before", "price": "¥120"}}}},
        {"version": "v1.0", "updateDataModel": {"surfaceId": "w", "path": "/data/title", "value": "After"}},
        {"version": "v1.0", "updateComponents": {"surfaceId": "w", "components": [
            {"id": "root", "component": "LPText_Default", "role": "heading", "text": {"path": "/data/title"}}]}},
    ]
    components, data = append_widget([root_component([])], {}, widget)
    assert data["data"] == {"title": "After", "price": "¥120"}
    assert _by_id(components)["w.root"]["role"] == "heading"


def test_code_in_an_unknown_language_or_while_streaming_has_no_tokens() -> None:
    compiled = compile_markdown("```no-such-language\nx = 1\n```\n")
    assert "tokens" not in compiled.components["b1"]
    clock = _Clock()
    stream = AnswerStream("answer.code", CATALOG, clock=clock)
    state: dict[str, dict[str, Any]] = {}
    _apply(state, stream.feed("```python\nx = 1\n"))
    assert state["b1"]["streaming"] is True and "tokens" not in state["b1"]
    _apply(state, stream.finish())
    assert "".join(token["text"] for token in state["b1"]["tokens"]) == "x = 1\n"


def test_widget_data_updates_follow_the_renderers_pointer_rules() -> None:
    from littlepress_generation.answer.compiler import _set_pointer

    assert _set_pointer({"items": ["A"]}, "/items/1", "B") == {"items": ["A", "B"]}
    assert _set_pointer({"items": ["A"]}, "/items/-", "B") == {"items": ["A", "B"]}
    assert _set_pointer({}, "/items/0/name", "等额本息") == {"items": [{"name": "等额本息"}]}
    assert _set_pointer({"data": {"a": 1, "b": 2}}, "/data/a", None) == {"data": {"b": 2}}
    assert _set_pointer({"items": ["A", "B"]}, "/items/0", None) == {"items": ["B"]}
    assert _set_pointer({"x": 1}, "/", 2) == {"x": 1, "": 2}
    assert _set_pointer({"x": 1}, "", {"y": 2}) == {"y": 2}


def test_the_form_progress_fixture_is_what_the_compiler_makes_of_its_lp_mdx() -> None:
    fixture = json.loads((FIXTURES / "form-progress.json").read_text())
    compiled = compile_answer(fixture["lpMdx"], surface_id="surface.form-progress", catalog_id=CATALOG,
                              format="lp-mdx", actions=[AnswerAction.model_validate(a) for a in fixture["actions"]],
                              data={})
    assert compiled["diagnostics"] == []
    assert compiled["messages"] == fixture["messages"]
    form = _by_id(fixture["messages"][0]["createSurface"]["components"])[fixture["formId"]]
    assert form["component"] == "LPForm_Default" and form["progress"] is True
