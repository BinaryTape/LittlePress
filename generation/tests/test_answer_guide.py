"""The LP-MDX authoring guide: rendered from the compiler's tag list, with examples that compile."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Any

import pytest

from littlepress_contracts.contracts import AnswerAction
import littlepress_generation
from littlepress_generation.answer import scripts as scripts_module
from littlepress_generation.answer.guide import authoring_guide
from littlepress_generation.answer.mdx import BLOCK_TAGS, KNOWN_TAGS, TAG_ATTRS, TONES, compile_lpmdx
from littlepress_generation.answer.scripts import REPO_CHECK_DIR, ScriptCheck, ScriptChecker

AEGIS_GUIDE = Path(__file__).resolve().parents[2] / "generation/aegis-check/src/aegis-ui/authoring-guide.md"
#: Written in place of the five tones wherever a value list holds all of them.
TONE = "<tone>"


def _action(name: str, properties: dict[str, Any]) -> AnswerAction:
    return AnswerAction.model_validate({
        "name": name, "risk": "low", "loading_behavior": "component", "invokes_model": False,
        "payload_schema": {"type": "object", "additionalProperties": False,
                           "required": sorted(properties), "properties": properties}})


#: The Host actions and data the guide's examples are written for.
EXAMPLE_ACTIONS = [_action("choose_plan", {"plan": {"type": "string"}}),
                   _action("book_table", {"date": {"type": "string"}, "guests": {"type": "integer"}})]
EXAMPLE_DATA = {"sales": [{"month": "Jan", "revenue": 120}, {"month": "Feb", "revenue": 150},
                          {"month": "Mar", "revenue": 170}]}


def _examples() -> list[str]:
    """The example answers, read from the guide's ``lp-mdx`` fences."""
    return re.findall(r"```lp-mdx\n(.*?)\n```", authoring_guide(), flags=re.S)


def _tags_section() -> list[str]:
    text = authoring_guide()
    return text[text.index("## Tags\n") + len("## Tags\n"):text.index("\n## Programs")].strip().splitlines()[1:]


def _attributes(listing: str) -> dict[str, tuple[str, ...] | None]:
    """``name=a|b c`` read back: each attribute, with its token values when it lists them."""

    listing = re.sub(r"'[^']*'|\"[^\"]*\"", "", listing)
    found: dict[str, tuple[str, ...] | None] = {}
    for token in listing.split():
        name, _, values = token.partition("=")
        assert re.fullmatch(r"[A-Za-z][A-Za-z-]*", name), token
        assert name not in found, f"{name} is listed twice"
        expanded = values.replace(TONE, "|".join(TONES))
        found[name] = tuple(expanded.split("|")) if values and not values.startswith(("N", "/")) \
            and re.fullmatch(r"[a-z|]+", expanded) else None
    return found


def guide_tags() -> dict[str, dict[str, tuple[str, ...] | None]]:
    """What the rendered guide says each tag takes, read from its text alone."""

    tags: dict[str, dict[str, tuple[str, ...] | None]] = {}
    shared: dict[str, tuple[str, ...] | None] = {}
    shared_tags: list[str] = []
    for line in _tags_section():
        if not line.startswith("- "):
            shared, shared_tags = {}, []
            if " all take: " in line:
                head, listing = line.split(" all take: ")
                shared_tags = [name.strip() for name in head.rsplit(". ", 1)[1].split(",")]
                shared = _attributes(listing)
                for tag in shared_tags:
                    tags[tag] = dict(shared)
            continue
        body = re.sub(r" \([^()]*\)$", "", line[2:])
        names, _, listing = body.partition(": ")
        for tag in (name.strip() for name in names.split(",")):
            assert tag not in tags or tag in shared_tags, f"{tag} is listed twice"
            own = _attributes(listing)
            assert not set(own) & set(shared), tag
            tags[tag] = {**shared, **own} if tag in shared_tags else own
    return tags


def test_every_tag_the_compiler_knows_is_in_the_guide_once_and_no_other() -> None:
    assert set(guide_tags()) == set(KNOWN_TAGS)


def test_every_drawn_attribute_and_token_is_in_the_guide_and_nothing_else_is() -> None:
    read = guide_tags()
    for tag in sorted(KNOWN_TAGS):
        expected = {name: rule for name, rule in TAG_ATTRS[tag].items()
                    if rule.drawn and not rule.alias and name != "visible"}
        assert set(read[tag]) == set(expected), tag
        for name, rule in expected.items():
            if rule.kind == "enum":
                assert read[tag][name] == tuple(v for v in rule.values if v not in rule.ignored), (tag, name)


def test_attributes_the_renderers_ignore_are_left_out_so_a_model_is_not_taught_them() -> None:
    read = guide_tags()
    ignored = {(tag, name) for tag, spec in TAG_ATTRS.items() for name, rule in spec.items() if not rule.drawn}
    assert ignored == {("label", "htmlFor"), ("Link", "title"), ("badge", "pill"), ("table-cell", "header"),
                       ("radio-group", "direction"), ("chart", "height"), ("pie-chart", "height"),
                       ("table-section", "rowDivider")}
    assert all(name not in read[tag] for tag, name in ignored)
    # A tone on a card is drawn as a tinted card.
    assert read["card"]["background"] == ("surface", "muted", "accent", *TONES)
    compiled = compile_lpmdx('<card background="success">Hi</card>', final=True)
    assert compiled.diagnostics == [] and compiled.components["b1"]["tone"] == "positive"


def test_an_alias_is_drawn_like_the_attribute_it_spells_but_only_that_one_is_taught() -> None:
    read = guide_tags()
    aliases = {(tag, name): rule.alias for tag, spec in TAG_ATTRS.items() for name, rule in spec.items() if rule.alias}
    assert aliases == {(tag, "textAlign"): "align" for tag in ("text", "title", "caption", "label")} | {
        ("Link", "href"): "url", ("list", "marker"): "ordered", ("button", "fullWidth"): "block",
        ("button", "type"): "submit"}
    for (tag, name), taught in aliases.items():
        assert name not in read[tag] and taught in read[tag], (tag, name)
    pairs = [('<text textAlign="center">Hi</text>', '<text align="center">Hi</text>'),
             ('Read <Link href="https://example.com">this</Link>.', 'Read <Link url="https://example.com">this</Link>.'),
             ('<list marker="number"><list-item>A</list-item></list>', "<list ordered><list-item>A</list-item></list>"),
             ('<button copy="x" fullWidth>Copy</button>', '<button copy="x" block>Copy</button>')]
    for alias, taught in pairs:
        compiled, expected = compile_lpmdx(alias, final=True), compile_lpmdx(taught, final=True)
        assert compiled.components == expected.components and compiled.diagnostics == [], alias


def test_the_carousel_tags_are_taught_with_their_limits() -> None:
    read = guide_tags()
    assert read["carousel"] == {"label": None, "gap": ("xs", "sm", "md", "lg"), "showArrows": None,
                                "visibleItems": None}
    assert set(read["carousel-media-item"]) == {"src", "alt", "caption"} and read["carousel-item"] == {}
    assert {"preview", "action", "payload"} <= set(read["image"])
    lines = _tags_section()
    assert "- carousel: label=\"…\" gap=xs|sm|md|lg showArrows visibleItems=1-3 (up to 12 items)" in lines
    assert any(line.startswith("- carousel-item (inside `carousel`") for line in lines)
    assert "`action` (on `button`, `form` or `image`)" in authoring_guide()


def test_visible_is_described_once_with_the_block_tags_that_do_not_take_it() -> None:
    without = sorted(tag for tag in BLOCK_TAGS if "visible" not in TAG_ATTRS[tag])
    assert without == ["follow-up", "option", "popover-content", "popover-trigger", "radio", "segment", "svg",
                       "table-cell", "table-row", "table-section"]
    rule = next(line for line in authoring_guide().splitlines() if line.startswith("- `visible="))
    assert rule.endswith("except " + ", ".join(f"`{tag}`" for tag in without) + ".")
    assert all("visible" not in attributes for attributes in guide_tags().values())



class _Passing(ScriptChecker):
    """Every program passes, without a process."""

    def __init__(self) -> None:
        super().__init__([])

    def _run(self, program: str) -> ScriptCheck:
        return ScriptCheck("ok", compiled=b";compiled;",
                           runtime={"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "a" * 64})


def _real_checker() -> ScriptChecker | None:
    node = shutil.which("node")
    if node is None or not (REPO_CHECK_DIR / "dist/aegis-ui/index.js").is_file():
        return None
    return scripts_module.ScriptChecker(scripts_module.checker_command(REPO_CHECK_DIR, node))


def test_every_example_in_the_guide_compiles_with_no_diagnostics() -> None:
    examples = _examples()
    assert len(examples) == 3
    for text in examples:
        compiled = compile_lpmdx(text, final=True, actions=EXAMPLE_ACTIONS, data=EXAMPLE_DATA, scripts=_Passing())
        assert compiled.diagnostics == [], text.split()[0]
        assert compiled.components, "the example draws something"


@pytest.mark.skipif(_real_checker() is None, reason="Node or the built Aegis checker (generation/aegis-check/dist) is missing")
def test_the_examples_programs_pass_the_real_checker() -> None:
    checker = _real_checker()
    assert checker is not None
    programs = [text for text in _examples() if "<script-block" in text]
    assert programs
    for text in programs:
        compiled = compile_lpmdx(text, final=True, data=EXAMPLE_DATA, scripts=checker)
        assert compiled.diagnostics == [] and compiled.scripts


def test_the_components_named_for_programs_are_ones_the_aegis_guide_describes() -> None:
    table = AEGIS_GUIDE.read_text(encoding="utf-8").split("### Ready-made components", 1)[1].split("<!--", 1)[0]
    described = set(re.findall(r"^\| `([A-Z][A-Za-z]+)`(?:, `([A-Z][A-Za-z]+)`)?", table, flags=re.MULTILINE))
    described = {name for pair in described for name in pair if name}
    line = next(line for line in authoring_guide().splitlines() if line.startswith("- `<script-block"))
    named = re.findall(r"`([A-Z][A-Za-z]+)`", line.split("and the components ", 1)[1].split(";", 1)[0])
    assert len(named) >= 10
    assert set(named) <= described, set(named) - described


def test_the_guide_is_the_same_text_in_every_process() -> None:
    code = "from littlepress_generation import authoring_guide_sha256 as s; print(s())"
    digests = {
        subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                       env={**os.environ, "PYTHONHASHSEED": seed}).stdout.strip()
        for seed in ("1", "2", "3")
    }
    assert digests == {littlepress_generation.authoring_guide_sha256()}
    assert littlepress_generation.authoring_guide_sha256() == hashlib.sha256(
        authoring_guide().encode("utf-8")).hexdigest()


def test_the_guide_teaches_table_sections_row_spans_and_password_fields() -> None:
    read = guide_tags()
    assert {"label", "header", "footer"} <= set(read["table-section"])
    assert set(read["table-row"]) == {"header", "footer"}
    assert "rowSpan" in read["table-cell"] and "colSpan" in read["table-cell"]
    assert "password" in (read["input"]["inputType"] or ())
    line = next(line for line in _tags_section() if line.startswith("- table-cell"))
    assert "rowSpan=1-16" in line


def test_the_guide_documents_common_program_props_and_interactive_tool_uses() -> None:
    text = authoring_guide()
    programs = text[text.index("## Programs\n"):text.index("\n## Examples")]
    for expected in (
        "`Button` (`onClick`, `variant`)",
        "`Switch`/`Checkbox` (`label`, `checked`, `onChange(boolean)`)",
        "`Select` (`label`, `options`, `value`, `onChange(value)`)",
        "`Tabs` (`tabs`, `value`, `onChange(value)`)",
        "`Progress` (`value`, `max`, `label`)",
        "`Row`/`Column` (numeric `gap`)",
        "interactive tool, mini app, or small game",
    ):
        assert expected in programs, expected


def test_the_guide_stays_lean() -> None:
    # A budget, so growth is a decision, not an accident. About 2,100 tokens (o200k_base) at
    # 7,800 characters; 12,000 leaves room for the remaining ChatGPT-parity tags at about
    # 3,300 tokens, still small next to a Host's own system prompt.
    assert len(authoring_guide()) < 12_000
