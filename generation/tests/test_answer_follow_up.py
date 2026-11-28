import json
from pathlib import Path

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer.streaming import compile_partial


FIXTURE = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/renderer/follow-up.json"


def test_follow_up_fixture_is_the_compiler_output() -> None:
    fixture = json.loads(FIXTURE.read_text())
    request = AnswerCompileRequest.model_validate(fixture["request"])
    assert compile_answer_artifact(request) == fixture["surface"]
    create = fixture["surface"]["messages"][0]["createSurface"]
    button = create["components"][-1]
    assert button["component"] == "LPButton_Default" and button["intent"] == "ghost"
    event = button["tapAction"]["event"]
    assert event["name"] == fixture["event"]["name"]
    assert event["context"]["query"] == fixture["event"]["payload"]["query"]


def test_only_the_first_four_valid_suggestions_get_actions_and_other_labels_stay() -> None:
    answer = """Start.

<follow-up query="Misplaced?">Misplaced</follow-up>
<card><follow-up query="Nested?">Nested</follow-up>Card content.</card>

Keep this.

<follow-up query="   ">Blank query</follow-up>
<follow-up query="   "/>
<follow-up query="First?">First</follow-up>
<follow-up query="Self-closing?"/>
<follow-up query="Wrong body?"><follow-up query="Nested again?">Inner</follow-up>Wrong markup</follow-up>
<follow-up query="Wrong attribute?" action="other">Wrong attribute</follow-up>
<follow-up query="Empty body?">   </follow-up>
<follow-up query="Fourth?">Fourth</follow-up>
<follow-up query="Overflow?">Overflow</follow-up>
<follow-up query="Overflow self-closing?"/>
<follow-up query="Unfinished?">Unfinished
"""
    compiled = compile_partial(answer, final=True, format="lp-mdx")
    buttons = [node for node in compiled.components.values() if node["component"] == "LPButton_Default"]
    assert [(node["label"], node["tapAction"]["event"]["context"]["query"]) for node in buttons] == [
        ("First", "First?"),
        ("Self-closing?", "Self-closing?"),
        ("Empty body?", "Empty body?"),
        ("Fourth", "Fourth?"),
    ]
    spans = [span["text"] for node in compiled.components.values() for span in node.get("content", [])]
    assert spans == [
        "Start.", "Misplaced", "Nested", "Card content.", "Keep this.", "Blank query",
        "InnerWrong markup", "Wrong attribute", "Overflow", "Overflow self-closing?", "Unfinished",
    ]
    assert [note["code"] for note in compiled.diagnostics] == [
        "misplaced_tag", "misplaced_tag", "invalid_follow_up", "invalid_follow_up", "invalid_follow_up",
        "invalid_attribute", "follow_up_limit", "follow_up_limit", "unclosed_tag",
    ]


def test_follow_up_does_not_render_while_its_label_is_unfinished() -> None:
    source = '<follow-up query="Next?">Next step'
    compiled = compile_partial(source, final=False, format="lp-mdx")
    assert not compiled.components
    compiled = compile_partial(source + "</follow-up>", final=False, format="lp-mdx")
    assert next(iter(compiled.components.values()))["label"] == "Next step"


def test_self_closing_follow_up_renders_query_as_label_while_streaming() -> None:
    compiled = compile_partial('<follow-up query="How should I warm up on Saturday?"/>', final=False, format="lp-mdx")
    button = next(iter(compiled.components.values()))
    assert button["component"] == "LPButton_Default"
    assert button["label"] == "How should I warm up on Saturday?"
    assert button["tapAction"]["event"]["context"]["query"] == "How should I warm up on Saturday?"
    assert compiled.diagnostics == []
