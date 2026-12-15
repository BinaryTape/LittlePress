"""The Rust core's error surface: callback exceptions propagate, bad data is a compile error,
and `AnswerStream` options follow reassignment."""

from __future__ import annotations

from decimal import Decimal
import json

import pytest

from littlepress_contracts.contracts import AnswerAction
from littlepress_generation.answer import download, markdown
from littlepress_generation.answer._core import clean_text
from littlepress_generation.answer.checks import AnswerCompileError
from littlepress_generation.answer.compiler import _set_pointer, compile_answer, fold_messages
from littlepress_generation.answer.scripts import ScriptCheck, ScriptChecker
from littlepress_generation.answer.streaming import AnswerStream, compile_partial

CATALOG = "https://littlepress.ai/catalogs/base"
BLOCK = '<script-block fallback="A button.">\nfunction App() { return <Button>x</Button>; }\n</script-block>'


class Exploding(ScriptChecker):
    """A checker whose process layer fails: the exception must reach the caller."""

    def __init__(self) -> None:
        super().__init__([])

    def _run(self, program: str) -> ScriptCheck:
        raise OSError("checker host went away")


def test_script_checker_exception_is_not_swallowed_by_the_core() -> None:
    with pytest.raises(OSError, match="checker host went away"):
        compile_answer(BLOCK, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", scripts=Exploding())


def test_non_json_data_is_a_compile_error() -> None:
    with pytest.raises(AnswerCompileError, match="not JSON-serializable"):
        compile_partial("hi", final=True, format="lp-mdx", data={"x": Decimal("1.5")})


def test_answer_stream_uses_reassigned_actions() -> None:
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx")
    stream.feed("Intro\n\n")
    stream.actions = [
        AnswerAction.model_validate(
            {
                "name": "go",
                "risk": "low",
                "loading_behavior": "component",
                "invokes_model": False,
                "payload_schema": {"type": "object", "additionalProperties": False, "properties": {}},
            }
        )
    ]
    frames = stream.feed('<button action="go" payload="{}">Go</button>')
    assert any(c["component"] == "LPButton_Default" for frame in frames
               for c in frame.get("updateComponents", {}).get("components", []))


LONE_HIGH = "\ud83d"
LONE_LOW = "\ude00"


@pytest.mark.parametrize("fmt", ["markdown", "lp-mdx"])
@pytest.mark.parametrize("lone", [LONE_HIGH, LONE_LOW])
def test_lone_surrogate_compiles_as_replacement_character(fmt: str, lone: str) -> None:
    bundle = compile_answer(f"a{lone}b", surface_id="s", catalog_id=CATALOG, format=fmt)
    dumped = json.dumps(bundle, ensure_ascii=False)
    assert "a�b" in dumped
    dumped.encode("utf-8")


@pytest.mark.parametrize("fmt", ["markdown", "lp-mdx"])
@pytest.mark.parametrize("lone", [LONE_HIGH, LONE_LOW])
def test_stream_survives_lone_surrogate(fmt: str, lone: str) -> None:
    stream = AnswerStream("s", CATALOG, format=fmt, min_interval=0)
    stream.feed("hello ")
    stream.feed(lone)
    stream.feed(" tail")
    messages = stream.finish()
    assert "hello � tail" in json.dumps(messages, ensure_ascii=False)


@pytest.mark.parametrize("fmt", ["markdown", "lp-mdx"])
def test_split_emoji_halves_rejoin_across_deltas(fmt: str) -> None:
    stream = AnswerStream("s", CATALOG, format=fmt, min_interval=0)
    stream.feed("x \ud83d")
    stream.feed("\ude00 y")
    dumped = json.dumps(stream.finish(), ensure_ascii=False)
    assert "x \U0001f600 y" in dumped
    assert "�" not in dumped


@pytest.mark.parametrize("fmt", ["markdown", "lp-mdx"])
def test_paired_emoji_is_unchanged(fmt: str) -> None:
    bundle = compile_answer("hi \U0001f600!", surface_id="s", catalog_id=CATALOG, format=fmt)
    dumped = json.dumps(bundle, ensure_ascii=False)
    assert "hi \U0001f600!" in dumped
    assert "�" not in dumped
    assert clean_text("hi \U0001f600!") == "hi \U0001f600!"


def test_lone_surrogate_in_lpmdx_data_and_download_helpers_is_cleaned() -> None:
    plain = compile_answer(
        "Total: {data.x}",
        surface_id="s",
        catalog_id=CATALOG,
        format="lp-mdx",
        data={"x": f"a{LONE_HIGH}b"},
    )
    assert plain["diagnostics"] == []
    bundle = compile_answer(
        '<file-list data="/data/files"/>',
        surface_id="s",
        catalog_id=CATALOG,
        format="lp-mdx",
        data={"files": [{"id": "f-1", "name": f"a{LONE_HIGH}b.txt"}]},
    )
    dumped = json.dumps(bundle, ensure_ascii=False)
    assert "a\ufffdb.txt" in dumped
    dumped.encode("utf-8")
    assert download.unicode_clash([{f"c{LONE_HIGH}": 1}], [f"c{LONE_HIGH}"]) is None
    assert download.leading_bom([{f"c{LONE_HIGH}": "ok"}], [f"c{LONE_HIGH}"]) is False


def test_lone_surrogate_in_widget_messages_and_remaining_core_bridges_is_cleaned() -> None:
    widget_messages = [
        {
            "version": "v1.0",
            "createSurface": {
                "surfaceId": "w",
                "catalogId": CATALOG,
                "components": [
                    {
                        "id": "root",
                        "component": "LPText_Default",
                        "role": "body",
                        "text": f"hello {LONE_HIGH} world",
                    },
                ],
                "dataModel": {"data": {"note": f"n{LONE_LOW}m"}},
            },
        }
    ]
    bundle = compile_answer(
        "Intro",
        surface_id="s",
        catalog_id=CATALOG,
        format="markdown",
        widget_messages=widget_messages,
    )
    dumped = json.dumps(bundle, ensure_ascii=False)
    assert "hello \ufffd world" in dumped
    assert "n\ufffdm" in dumped
    dumped.encode("utf-8")

    components, data = fold_messages(widget_messages)
    assert any(c.get("text") == "hello \ufffd world" for c in components)
    assert data["data"]["note"] == "n\ufffdm"

    updated = _set_pointer({"k": f"old{LONE_HIGH}"}, f"/p{LONE_LOW}", f"v{LONE_HIGH}")
    assert updated == {"k": "old\ufffd", "p\ufffd": "v\ufffd"}

    assert markdown.plain_text({"content": [{"text": f"plain {LONE_HIGH} text"}]}) == "plain \ufffd text"
