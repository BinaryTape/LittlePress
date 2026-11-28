import json
from pathlib import Path

from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID
from littlepress_generation.answer.compiler import compile_answer


def test_a_writing_block_displays_markdown_and_copies_the_same_draft() -> None:
    fixture = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/renderer/writing-block.json"
    case = json.loads(fixture.read_text())
    answer = compile_answer(case["answer"], surface_id="answer.writing", catalog_id=LITTLEPRESS_CATALOG_ID,
                            format="lp-mdx")
    assert answer["diagnostics"] == []
    assert answer["messages"] == case["surface"]["messages"]
    surface = answer["messages"][0]["createSurface"]
    components = {component["id"]: component for component in surface["components"]}
    card = components[components["root"]["children"][0]]
    children = [components[child] for child in card["children"]]
    assert card["component"] == "LPCard_Default"
    assert [child["component"] for child in children] == [
        "LPRichText_Default", "LPDivider_Default", "LPRichText_Default",
        "LPList_Default", "LPRichText_Default", "LPButton_Default",
    ]
    assert children[0]["content"] == [{"text": "差旅安排 ✈️"}]
    assert "".join(span["text"] for span in children[2]["content"]) == "Hello team,\nHere is the plan."
    button = children[-1]
    assert button["tapAction"] == {
        "functionCall": {"call": "copyText", "args": {"text": {"path": f"/data/__lp_writing/{button['id']}"}}},
    }
    assert surface["dataModel"]["data"]["__lp_writing"][button["id"]].encode() == case["copyText"].encode()


def test_fences_and_inline_code_do_not_close_a_writing_block_or_arm_its_tags() -> None:
    source = """Intro.

<writing-block>
`</writing-block>`

```text
</writing-block>
```

<script-block fallback="Still text">
<input bind="/data/unsafe"/>
</writing-block>

Outro."""
    bundle = compile_answer(source, surface_id="answer.writing", catalog_id=LITTLEPRESS_CATALOG_ID,
                            format="lp-mdx")
    assert bundle["diagnostics"] == []
    components = bundle["messages"][0]["createSurface"]["components"]
    assert [component["component"] for component in components].count("LPButton_Default") == 1
    assert not any(component["component"] in {"LPAegisBlock_Default", "LPInputField_Default"} for component in components)
    assert components[-1]["content"] == [{"text": "Outro."}]


def test_incomplete_writing_block_does_not_offer_a_copy_of_a_partial_draft() -> None:
    text = "Intro.\n\n<writing-block>\nDraft remains readable once the answer ends."
    for done in (False, True):
        bundle = compile_answer(text, surface_id="answer.writing", catalog_id=LITTLEPRESS_CATALOG_ID,
                                format="lp-mdx", done=done)
        components = bundle["messages"][0]["createSurface"]["components"]
        assert all(component["component"] not in {"LPButton_Default", "LPCard_Default"} for component in components)
        assert any(
            span["text"] == "Draft remains readable once the answer ends."
            for component in components for span in component.get("content", [])
        ) is done


def test_a_long_copy_keeps_all_text_without_clobbering_host_data() -> None:
    text = "Line of draft text. " * 300
    answer = compile_answer(
        '<button copy="/data/__lp_writing">Copy Host text</button>\n\n'
        f"<writing-block>{text}</writing-block>",
        surface_id="answer.writing", catalog_id=LITTLEPRESS_CATALOG_ID, format="lp-mdx",
        data={"__lp_writing": "Host text"},
    )
    assert answer["diagnostics"] == []
    surface = answer["messages"][0]["createSurface"]
    data = surface["dataModel"]["data"]
    assert data["__lp_writing"] == "Host text"
    copy = next(component for component in surface["components"] if component.get("label") == "Copy")
    path = copy["tapAction"]["functionCall"]["args"]["text"]["path"]
    _, key, child = path.removeprefix("/").split("/")
    assert data[key][child] == text.rstrip()
