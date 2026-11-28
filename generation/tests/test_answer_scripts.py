"""LP-MDX script blocks and svg: checked by the Aegis UI checker in a child process, drawn inline."""

from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
from typing import Any

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest, SurfaceArtifact, parse_aegis_artifact
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer import scripts as scripts_module
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.markdown import Compiled
from littlepress_generation.answer.mdx import AEGIS, compile_lpmdx
from littlepress_generation.answer.scripts import (
    MAX_PROGRAM_BYTES,
    REPO_CHECK_DIR,
    ScriptCheck,
    ScriptChecker,
    default_script_checker,
)
from littlepress_generation.answer.streaming import AnswerStream
from littlepress_generation.answer.svg import svg_program

CATALOG = "https://littlepress.ai/catalogs/base"
PIN = "a" * 64

#: Stands in for `node generation/aegis-check/scripts/ui-check.mjs`: the same arguments, output and exit
#: codes. What it does depends on a word in the program: INVALID, SLEEP, CRASH, or ok.
FAKE_CHECKER = f'''
import json, sys, time
args = sys.argv[1:]
source = open(args[0], encoding="utf-8").read()
out = args[args.index("--out") + 1]
base = {{"target": {{"runtimeId": "aegis-quickjs-ui", "runtimeVersion": "2.0.0"}}, "unsupported": []}}
if "SLEEP" in source:
    time.sleep(30)
if "CRASH" in source:
    sys.stderr.write("TypeError: boom " + source)
    sys.exit(3)
if "INVALID" in source:
    print(json.dumps({{**base, "status": "invalid", "diagnostics": [
        {{"severity": "warning", "code": "UNSUPPORTED", "message": source}},
        {{"severity": "error", "code": "PARSE_ERROR", "message": "near " + source}}]}}))
    sys.exit(1)
open(out, "w", encoding="utf-8").write(";compiled(" + json.dumps(source) + ");")
print(json.dumps({{**base, "status": "ok", "diagnostics": [],
                   "runtime": {{"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "{PIN}"}}}}))
'''


@pytest.fixture
def fake(tmp_path: Path) -> ScriptChecker:
    script = tmp_path / "ui-check.py"
    script.write_text(FAKE_CHECKER, encoding="utf-8")
    return ScriptChecker([sys.executable, str(script)], timeout=5)


class Recording(ScriptChecker):
    """A checker that runs no process: every program passes, and each one checked is recorded."""

    def __init__(self, verdict: str = "ok") -> None:
        super().__init__([])
        self.verdict = verdict
        self.checked: list[str] = []

    def _run(self, program: str) -> ScriptCheck:
        self.checked.append(program)
        if self.verdict != "ok":
            return ScriptCheck(self.verdict, code="PARSE_ERROR" if self.verdict == "invalid" else "")  # type: ignore[arg-type]
        return ScriptCheck("ok", compiled=f";compiled({hashlib.sha256(program.encode()).hexdigest()});".encode(),
                           runtime={"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": PIN})


PROGRAM = """function App() {
  const [n, setN] = useState(0);
  return <Button onClick={() => setN(n + 1)}>{`Tapped ${n}`}</Button>;
}"""


def block(program: str = PROGRAM, fallback: str = "A button that counts taps.", extra: str = "") -> str:
    return f'<script-block fallback="{fallback}"{extra}>\n{program}\n</script-block>'


def _compile(text: str, checker: ScriptChecker, *, final: bool = True) -> Compiled:
    return compile_lpmdx(text, final=final, scripts=checker)


def _blocks(compiled: Compiled) -> list[dict[str, Any]]:
    return [component for component in compiled.ordered() if component["component"] == AEGIS]


def _codes(compiled: Compiled) -> list[str]:
    return [diagnostic["code"] for diagnostic in compiled.diagnostics]


def _words(compiled: Compiled) -> str:
    return " ".join(str(span["text"]) for component in compiled.ordered()
                    for span in component.get("content", []) if isinstance(span, dict))


def test_a_script_block_that_passes_becomes_an_aegis_block_with_its_program_alongside(fake: ScriptChecker) -> None:
    compiled = _compile(f"Try it:\n\n{block(extra=' maxHeight=\"320\"')}\n\nDone.", fake)
    [aegis] = _blocks(compiled)
    assert compiled.diagnostics == []
    assert aegis["fallback"] == {"strategy": "replace_with_text", "text": "A button that counts taps."}
    assert aegis["maxHeight"] == 320
    assert "title" not in aegis and "chrome" not in aegis
    artifact = parse_aegis_artifact(aegis["artifact"])
    assert artifact.runtime.model_dump() == {"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": PIN}
    assert (artifact.inputs, artifact.outputs, artifact.required_actions, artifact.client_effects) == ({}, {}, [], [])
    assert artifact.fallback.text == "A button that counts taps."
    # The program is taken verbatim, and its compiled bytes travel beside the surface, not in it.
    program = compiled.scripts[artifact.source.asset_key]
    assert program == (";compiled(" + json.dumps(f"\n{PROGRAM}\n") + ");").encode()
    assert (artifact.source.size_bytes, artifact.source.sha256) == (len(program), hashlib.sha256(program).hexdigest())
    assert "compiled(" not in json.dumps(compiled.ordered())
    assert [component["component"] for component in compiled.ordered()] == ["LPRichText_Default", AEGIS, "LPRichText_Default"]


def test_script_block_title_and_chrome_describe_only_the_host_frame() -> None:
    checker = Recording()
    [plain] = _blocks(_compile(block(), checker))
    [titled] = _blocks(_compile(block(extra=' title="Live counter" chrome="none"'), checker))
    assert titled == {**plain, "title": "Live counter", "chrome": "none"}

    invalid = _compile(block(extra=f' title="{"x" * 121}"'), checker)
    assert _codes(invalid) == ["invalid_attribute"]
    assert not _blocks(invalid)
    assert "A button that counts taps." in _words(invalid)


def test_the_compiled_answer_passes_the_catalog_and_the_artifact_carries_the_programs(fake: ScriptChecker) -> None:
    text = f"{block()}\n\n{block()}\n\n{block(PROGRAM + ' // two')}"
    bundle = compile_answer(text, surface_id="ans_1", catalog_id=CATALOG, format="lp-mdx", scripts=fake)
    assert len(bundle["scripts"]) == 2  # the same program twice is one asset
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 1,
        "answer": text, "done": True, "locale": "en", "format": "lp-mdx"})
    artifact = compile_answer_artifact(request, scripts=fake)
    SurfaceArtifact.model_validate(artifact)
    components = artifact["messages"][0]["createSurface"]["components"]
    sources = [component["artifact"]["source"] for component in components if component["component"] == AEGIS]
    assert len(sources) == 3
    assert [{key: entry[key] for key in ("asset_key", "media_type", "size_bytes", "sha256")}
            for entry in artifact["scripts"]] == [sources[0], sources[2]]
    for entry in artifact["scripts"]:
        assert hashlib.sha256(base64.b64decode(entry["content_base64"])).hexdigest() == entry["sha256"]


def test_a_markdown_answer_never_reads_a_script_block() -> None:
    checker = Recording()
    bundle = compile_answer(block(), surface_id="ans_1", catalog_id=CATALOG, scripts=checker)
    assert checker.checked == [] and "scripts" not in bundle
    kinds = {component["component"] for component in bundle["messages"][0]["createSurface"]["components"]}
    assert AEGIS not in kinds


def test_a_refused_program_shows_its_fallback_and_never_its_source_or_the_checkers_words(fake: ScriptChecker) -> None:
    compiled = _compile(f"Before.\n\n{block('INVALID secret_token_1234')}\n\nAfter.", fake)
    assert _blocks(compiled) == [] and compiled.scripts == {}
    assert _words(compiled) == "Before. A button that counts taps. After."
    assert _codes(compiled) == ["script_invalid"]
    assert compiled.diagnostics[0]["message"].endswith("(PARSE_ERROR)")
    assert "secret_token_1234" not in json.dumps(compiled.diagnostics) + json.dumps(compiled.ordered())


def test_a_check_that_runs_out_of_time_falls_back_and_is_not_tried_again(tmp_path: Path) -> None:
    script = tmp_path / "ui-check.py"
    script.write_text(FAKE_CHECKER, encoding="utf-8")
    slow = ScriptChecker([sys.executable, str(script)], timeout=0.5)
    first = _compile(block("SLEEP"), slow)
    assert _codes(first) == ["script_timeout"] and _words(first) == "A button that counts taps."
    assert _compile(block("SLEEP"), slow).diagnostics == first.diagnostics
    assert slow.runs == 1


def test_a_checker_that_is_missing_or_crashes_falls_back_and_is_asked_again(
        tmp_path: Path, fake: ScriptChecker, monkeypatch: pytest.MonkeyPatch) -> None:
    missing = ScriptChecker([str(tmp_path / "no-node"), "ui-check.mjs"])
    for _ in range(2):
        compiled = _compile(block(), missing)
        assert _codes(compiled) == ["script_unavailable"] and _words(compiled) == "A button that counts taps."
    assert missing.runs == 2  # once per compile, and nothing cached: a checker that comes back is used

    crashed = _compile(block("CRASH secret_token_1234"), fake)
    assert _codes(crashed) == ["script_unavailable"]
    assert "secret_token_1234" not in json.dumps(crashed.diagnostics)

    # The process default finds no checker in an empty directory, and starts no process.
    monkeypatch.setenv(scripts_module.CHECK_DIR_VARIABLE, str(tmp_path))
    assert default_script_checker().check(PROGRAM).status == "unavailable"
    compiled = compile_lpmdx(block(), final=True)
    assert _codes(compiled) == ["script_unavailable"] and _blocks(compiled) == []


def test_the_checker_finds_its_directory_from_the_environment_then_the_checkout_then_the_image(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(scripts_module.CHECK_DIR_VARIABLE, str(tmp_path))
    assert scripts_module.configured_check_dir() == tmp_path
    monkeypatch.delenv(scripts_module.CHECK_DIR_VARIABLE)
    expected = REPO_CHECK_DIR if (REPO_CHECK_DIR / scripts_module.CHECKER_SCRIPT).is_file() else scripts_module.IMAGE_CHECK_DIR
    assert scripts_module.configured_check_dir() == expected
    monkeypatch.setattr(scripts_module, "REPO_CHECK_DIR", tmp_path / "elsewhere")
    assert scripts_module.configured_check_dir() == Path("/app/generation/aegis-check")


def test_a_checker_receives_only_path_from_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    script = tmp_path / "env.py"
    script.write_text("import json, os, sys\nprint(json.dumps(sorted(os.environ)), file=sys.stderr)\nsys.exit(3)\n")
    monkeypatch.setenv("LITTLEPRESS_TOKEN", "secret")
    seen: list[Any] = []
    real = subprocess.run

    def spy(*args: Any, **kwargs: Any) -> Any:
        seen.append(kwargs["env"])
        return real(*args, **kwargs)

    monkeypatch.setattr(subprocess, "run", spy)
    assert ScriptChecker([sys.executable, str(script)]).check(PROGRAM).status == "unavailable"
    assert list(seen[0]) == ["PATH"]


def test_at_most_three_blocks_are_drawn_counted_as_the_renderers_count_them() -> None:
    checker = Recording()
    compiled = _compile("\n\n".join(block(f"{PROGRAM} // {n}", f"Program {n}.") for n in range(5)), checker)
    assert len(_blocks(compiled)) == 3
    assert _codes(compiled) == ["script_limit", "script_limit"]
    assert _words(compiled) == "Program 3. Program 4."
    assert len(checker.checked) == 3  # a block over the limit is never checked

    # Blocks repeated in a list count once per item, as each item draws its own.
    items = "\n".join(f"<list-item>{block(f'{PROGRAM} // {n}', f'Item {n}.')}</list-item>" for n in range(4))
    listed = _compile(f"<list>\n{items}\n</list>", Recording())
    assert len(_blocks(listed)) == 3 and _codes(listed) == ["script_limit"]
    assert _words(listed) == "Item 3."


def test_a_block_that_falls_back_does_not_count() -> None:
    class Picky(Recording):
        def _run(self, program: str) -> ScriptCheck:
            return ScriptCheck("invalid", code="PARSE_ERROR") if "bad" in program else super()._run(program)

    text = "\n\n".join(block(f"{PROGRAM} // {name}", name) for name in ("one", "bad", "two", "three", "four"))
    compiled = _compile(text, Picky())
    assert [entry["fallback"]["text"] for entry in _blocks(compiled)] == ["one", "two", "three"]
    assert _codes(compiled) == ["script_invalid", "script_limit"]


def test_a_block_inside_a_tag_that_falls_back_gives_its_place_back() -> None:
    # The form has no submit button, so it falls back after drawing its block: that block is
    # text, as the whole form is, and the three after it are drawn.
    form = f'<form action="book">\n{block(PROGRAM + " // in form", "In the form.")}\n</form>'
    rest = "\n\n".join(block(f"{PROGRAM} // {n}", f"After {n}.") for n in range(3))
    from littlepress_foundation.contracts import AnswerAction

    action = AnswerAction.model_validate({"name": "book", "risk": "low", "loading_behavior": "none", "invokes_model": False,
                                          "payload_schema": {"type": "object", "additionalProperties": False, "properties": {}}})
    compiled = compile_lpmdx(f"{form}\n\n{rest}", final=True, actions=[action], scripts=Recording())
    assert [entry["fallback"]["text"] for entry in _blocks(compiled)] == ["After 0.", "After 1.", "After 2."]
    assert _words(compiled).startswith("In the form.")
    assert len(compiled.scripts) == 3


def test_a_program_over_the_size_limit_is_never_checked() -> None:
    checker = Recording()
    compiled = _compile(block("x" * (MAX_PROGRAM_BYTES + 1)), checker)
    assert _codes(compiled) == ["script_limit"] and checker.checked == []


def test_a_script_block_needs_a_fallback_and_a_program() -> None:
    checker = Recording()
    assert _codes(_compile(f"<script-block>\n{PROGRAM}\n</script-block>", checker)) == ["invalid_attribute"]
    assert _codes(_compile('<script-block fallback="Nothing here."/>', checker)) == ["script_invalid"]
    assert _codes(_compile('<script-block fallback="Nothing here.">\n \n</script-block>', checker)) == ["script_invalid"]
    assert _codes(_compile(block(extra=' maxHeight="40"'), checker)) == ["invalid_attribute"]
    assert _codes(_compile(block(extra=" onClick={run}"), checker)) == ["expression_attribute"]
    assert checker.checked == []


def test_the_program_is_raw_text_tags_markdown_and_fences_inside_it_are_not_read() -> None:
    program = 'function App() {\n  return <card><text>**not bold**</text></card>;\n}\n```\n<button action="x">'
    checker = Recording()
    compiled = _compile(f"{block(program)}\n\nAfter **bold**.", checker)
    assert checker.checked == [f"\n{program}\n"] and len(_blocks(compiled)) == 1 and compiled.diagnostics == []
    # In a code fence or inline code, a script block is code.
    fenced = _compile(f"```\n{block()}\n```\n\nand `{block()}`", checker)
    assert _blocks(fenced) == [] and checker.checked == [f"\n{program}\n"]


def test_a_block_inside_a_sentence_shows_its_fallback_words_there() -> None:
    compiled = _compile(f"See {block(fallback='the counter')} here.", Recording())
    assert _blocks(compiled) == [] and _codes(compiled) == ["misplaced_tag"]
    assert _words(compiled) == "See the counter here."


def test_a_block_never_closed_shows_its_fallback_once_the_answer_is_done() -> None:
    checker = Recording()
    compiled = _compile('Intro.\n\n<script-block fallback="A chart.">\nfunction App() { return <p>', checker)
    assert checker.checked == [] and _blocks(compiled) == []
    assert _words(compiled) == "Intro. A chart." and _codes(compiled) == ["unclosed_tag"]
    assert "fallback text is shown" in compiled.diagnostics[0]["message"]


def _escape(words: str) -> str:
    """The words as plain Markdown text: on one line, every ASCII punctuation mark escaped."""

    return "".join("\\" + char if char.isascii() and not char.isalnum() and not char.isspace() else char
                   for char in " ".join(words.split()))


_ALPHABET = "abcXYZ 019 *_~`#>-+!|[](){}<>&;:,./\\ 你好 é\t"


@pytest.mark.parametrize("seed", range(40))
def test_a_block_that_falls_back_is_exactly_its_fallback_text(seed: int) -> None:
    generator = random.Random(seed)
    fallback = "".join(generator.choice(_ALPHABET) for _ in range(generator.randint(1, 40)))
    if not fallback.strip():
        fallback = "x" + fallback
    quote = "'" if generator.random() < 0.5 else '"'
    attr = f"fallback={quote}{fallback}{quote}"
    before, after = "Intro with **bold**.", "- after\n- list"
    shell = generator.choice(["{}", "<card>\n{}\n</card>", "<list>\n<list-item>{}</list-item>\n</list>"])
    degraded = _compile(f"{before}\n\n{shell.format(f'<script-block {attr}>INVALID</script-block>')}\n\n{after}",
                        Recording("invalid"))
    plain = _compile(f"{before}\n\n{shell.format(_escape(fallback))}\n\n{after}", Recording())
    assert _codes(degraded) == ["script_invalid"] and plain.diagnostics == []
    assert degraded.ordered() == plain.ordered()
    assert " ".join(fallback.split()) in _words(degraded)


def _cuts(text: str) -> list[int]:
    return list(range(1, len(text) + 1))


def test_while_streaming_a_block_shows_only_once_closed_and_is_checked_once() -> None:
    text = f"Intro paragraph.\n\n{block()}\n\n<svg viewBox=\"0 0 4 4\"><title>Dot</title><circle r=\"1\"/></svg>\n\nThe end."
    checker = Recording()
    closed = text.index("</script-block>") + len("</script-block>")
    for cut in _cuts(text):
        compiled = compile_lpmdx(text[:cut], final=False, scripts=checker)
        shown = len(_blocks(compiled))
        assert shown == (0 if cut < closed else 1 if cut < text.index("</svg>") + 6 else 2), cut
        assert compiled.diagnostics == []
    # Only whole programs were ever checked, each once, however often the text was compiled.
    svg = svg_program('<svg viewBox="0 0 4 4"><title>Dot</title><circle r="1"/></svg>')[0]
    assert checker.checked == [f"\n{PROGRAM}\n", svg]

    stream = AnswerStream("ans_1", CATALOG, format="lp-mdx", scripts=checker, min_interval=0)
    for char in text:
        stream.feed(char)
    stream.finish()
    assert checker.checked == [f"\n{PROGRAM}\n", svg] and len(stream.scripts) == 2


def test_a_streamed_answer_with_blocks_ends_as_one_compile_does() -> None:
    text = f"Intro.\n\n<card>\n{block()}\n</card>\n\n{block(PROGRAM + ' // 2', 'Second.')}\n\nEnd."
    checker = Recording()
    stream = AnswerStream("ans_1", CATALOG, format="lp-mdx", scripts=checker, min_interval=0)
    components: dict[str, dict[str, Any]] = {}
    for start in range(0, len(text), 7):
        for message in stream.feed(text[start:start + 7]):
            for component in message.get("updateComponents", {}).get("components", []):
                components[component["id"]] = component
    for message in stream.finish():
        for component in message.get("updateComponents", {}).get("components", []):
            components[component["id"]] = component
    one_shot = compile_answer(text, surface_id="ans_1", catalog_id=CATALOG, format="lp-mdx", scripts=checker)
    final = {component["id"]: component for component in one_shot["messages"][0]["createSurface"]["components"]}
    assert {key: components[key] for key in final} == final
    assert stream.scripts == one_shot["scripts"]


def test_an_svg_is_drawn_by_a_generated_program_with_use_and_symbol_expanded() -> None:
    markup = ('<svg viewBox="0 0 20 10" xmlns="http://www.w3.org/2000/svg" onload="steal()" class="x">'
              '<title>Two dots &amp; a bar</title><defs><symbol id="dot" viewBox="0 0 2 2"><circle cx="1" cy="1" r="1"/>'
              '</symbol></defs><use xlink:href="#dot" x="1" y="1" width="4" height="4"/><rect id="bar" width="2" height="1"/>'
              '<use href="#bar" x="5" fill="red"/><text x="1" y="9">{x} &lt;b&gt;</text></svg>')
    checker = Recording()
    compiled = _compile(f"A picture:\n\n{markup}\n\nDone.", checker)
    [aegis] = _blocks(compiled)
    assert aegis["fallback"]["text"] == "Two dots & a bar" and "maxHeight" not in aegis
    [program] = checker.checked
    tree = json.loads(program.split("const SVG = ", 1)[1].split(";\n", 1)[0])

    def tags(node: Any) -> list[str]:
        return [node[0], *(tag for child in node[2] if isinstance(child, list) for tag in tags(child))] if isinstance(node, list) else []

    assert "use" not in tags(tree) and "symbol" not in tags(tree)
    assert tree[1]["aria-label"] == "Two dots & a bar" and tree[1]["role"] == "img"
    assert "onload" not in tree[1] and "class" not in tree[1]
    assert ["svg", {"x": "1", "y": "1", "width": "4", "height": "4", "viewBox": "0 0 2 2"},
            [["circle", {"cx": "1", "cy": "1", "r": "1"}, []]]] in tree[2]
    assert ["g", {"fill": "red", "transform": "translate(5 0)"}, [["rect", {"width": "2", "height": "1"}, []]]] in tree[2]
    assert ["text", {"x": "1", "y": "9"}, ["{x} <b>"]] in tree[2]
    # Markup only ever reaches the program as a JSON literal.
    assert "steal" not in program and program.count("React.createElement") == 1


@pytest.mark.parametrize(("markup", "fallback", "code"), [
    ('<svg viewBox="0 0 2 2"><rect></svg>', "Image", "script_invalid"),
    ('<svg aria-label="A red square"><!DOCTYPE x><rect/></svg>', "A red square", "script_invalid"),
    ('<svg><title>Loop</title><g id="a"><use href="#a"/></g></svg>', None, None),
    ("<svg>" + '<g><rect/></g>' * 2100 + "</svg>", "Image", "script_limit"),
    ('<svg viewBox={box}><rect/></svg>', "Image", "expression_attribute"),
])
def test_an_svg_that_cannot_be_drawn_shows_its_label_or_title(markup: str, fallback: str | None, code: str | None) -> None:
    compiled = _compile(f"Before.\n\n{markup}\n\nAfter.", Recording())
    if code is None:
        assert len(_blocks(compiled)) == 1 and compiled.diagnostics == []
        return
    assert _blocks(compiled) == [] and _codes(compiled) == [code]
    assert _words(compiled) == f"Before. {fallback} After."


def test_an_svg_never_closed_shows_its_fallback_once_the_answer_is_done() -> None:
    compiled = _compile('Look:\n\n<svg aria-label="A map"><rect/>', Recording())
    assert _words(compiled) == "Look: A map" and _codes(compiled) == ["unclosed_tag"]


def _real_checker() -> ScriptChecker | None:
    node = shutil.which("node")
    if node is None or not (REPO_CHECK_DIR / "dist/aegis-ui/index.js").is_file():
        return None
    return scripts_module.ScriptChecker(scripts_module.checker_command(REPO_CHECK_DIR, node))


@pytest.mark.skipif(_real_checker() is None, reason="Node or the built Aegis checker (generation/aegis-check/dist) is missing")
def test_the_real_checker_passes_a_program_and_an_svg_and_refuses_a_broken_one() -> None:
    checker = _real_checker()
    assert checker is not None
    text = (f"{block()}\n\n<svg viewBox=\"0 0 10 10\"><title>Dot</title><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg>\n\n"
            f"{block('function App() { return <div>{ }', 'Broken.')}")
    compiled = _compile(text, checker)
    blocks = _blocks(compiled)
    assert [entry["fallback"]["text"] for entry in blocks] == ["A button that counts taps.", "Dot"]
    assert _codes(compiled) == ["script_invalid"] and _words(compiled) == "Broken."
    registered = REPO_CHECK_DIR.parents[1] / "ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.0.0/manifest.json"
    for entry in blocks:
        artifact = parse_aegis_artifact(entry["artifact"])
        assert artifact.runtime.version == "2.0.0"
        assert artifact.runtime.manifest_sha256 == hashlib.sha256(registered.read_bytes()).hexdigest()
        assert b"__lpMount" in compiled.scripts[artifact.source.asset_key]


@pytest.mark.skipif(_real_checker() is None, reason="Node or the built Aegis checker (generation/aegis-check/dist) is missing")
def test_the_real_checker_pins_2_1_0_only_when_host_image_is_used() -> None:
    checker = _real_checker()
    assert checker is not None
    host_image_program = 'function App() { return <HostImage imageKey="coffee" alt="Coffee cup" />; }'
    verdict = checker.check(host_image_program)
    assert verdict.status == "ok" and verdict.runtime is not None
    registered_210 = REPO_CHECK_DIR.parents[1] / "ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.1.0/manifest.json"
    assert verdict.runtime == {
        "id": "aegis-quickjs-ui",
        "version": "2.1.0",
        "manifest_sha256": hashlib.sha256(registered_210.read_bytes()).hexdigest(),
    }
    compiled = _compile(block(host_image_program, "Coffee photo."), checker)
    blocks = _blocks(compiled)
    assert len(blocks) == 1
    artifact = parse_aegis_artifact(blocks[0]["artifact"])
    assert artifact.runtime.version == "2.1.0"
    assert artifact.runtime.manifest_sha256 == verdict.runtime["manifest_sha256"]

    # Plain text mentioning "lp-image" or "HostImage" must stay on 2.0.0.
    plain_text_verdict = checker.check('function App() { return <p>Mentioning lp-image and HostImage as text.</p>; }')
    assert plain_text_verdict.status == "ok" and plain_text_verdict.runtime is not None
    assert plain_text_verdict.runtime["version"] == "2.0.0"


@pytest.mark.parametrize("opening", ["```jsx", "```tsx", "```", "  ```jsx  ", "````jsx"])
def test_a_code_fence_around_the_whole_program_is_taken_off(opening: str) -> None:
    closing = "`" * max(3, opening.strip().count("`"))
    checker = Recording()
    compiled = _compile(f"{block(f'{opening}{chr(10)}{PROGRAM}{chr(10)}{closing}')}\n\nAfter.", checker)
    assert checker.checked == [f"{PROGRAM}\n"]
    assert len(_blocks(compiled)) == 1 and compiled.diagnostics == []


@pytest.mark.parametrize("program", [
    f"```js\n{PROGRAM}\n```",                      # another language
    f"~~~jsx\n{PROGRAM}\n~~~",                      # not a backtick fence
    f"// note\n```jsx\n{PROGRAM}\n```",             # text before the fence
    f"```jsx\n{PROGRAM}\n```\nconst extra = 1;",    # text after it
    f"```jsx\n{PROGRAM}\n```\n```jsx\n{PROGRAM}\n```",  # two fences
    f"````jsx\n{PROGRAM}\n```",                     # a closing fence shorter than the opening
    f"```jsx {PROGRAM}```",                         # one line
])
def test_anything_but_one_whole_fence_is_the_program_as_written(program: str) -> None:
    checker = Recording()
    _compile(block(program), checker)
    assert checker.checked == [f"\n{program}\n"]


def test_an_unwrapped_program_is_checked_once_while_streaming() -> None:
    text = f"Intro.\n\n{block(f'```jsx{chr(10)}{PROGRAM}{chr(10)}```')}\n\nEnd."
    checker = Recording()
    for cut in range(1, len(text) + 1):
        compile_lpmdx(text[:cut], final=cut == len(text), scripts=checker)
    assert checker.checked == [f"{PROGRAM}\n"]


def _flat(compiled: Compiled) -> str:
    return " ".join(_words(compiled).split())


TRICKY_SVG = ('<svg viewBox="0 0 20 10"><title>Sales chart</title>'
              '<!-- an old marker </svg> <card>not a tag</card> marker -->'
              '<g aria-label="a &gt; b"><rect width="5" height="5"/></g>'
              '<text x="1" y="9"><![CDATA[a < b </svg> & c]]></text></svg>')
AFTER = "The **next** paragraph."


def test_an_svg_ends_at_its_own_closing_tag_not_one_in_a_comment_or_cdata() -> None:
    checker = Recording()
    compiled = _compile(f"Intro.\n\n{TRICKY_SVG}\n\n{AFTER}", checker)
    [aegis] = _blocks(compiled)
    assert compiled.diagnostics == [] and aegis["fallback"]["text"] == "Sales chart"
    assert _flat(compiled) == "Intro. The next paragraph."
    assert compiled.components[compiled.top[-1]]["content"][1] == {"text": "next", "marks": ["bold"]}
    shown = json.dumps(compiled.ordered())
    assert "marker" not in shown and "-->" not in shown and "not a tag" not in shown
    [program] = checker.checked
    tree = json.loads(program.split("const SVG = ", 1)[1].split(";\n", 1)[0])
    assert ["text", {"x": "1", "y": "9"}, ["a < b </svg> & c"]] in tree[2]
    assert "marker" not in program  # comments are not drawn


def test_a_quoted_attribute_or_cdata_title_is_read_as_xml() -> None:
    titled = '<svg viewBox="0 0 4 4"><title><![CDATA[Sales & <costs>]]></title><desc>Words</desc><rect/></svg>'
    checker = Recording()
    compiled = _compile(f"{titled}\n\n{AFTER}", checker)
    assert [entry["fallback"]["text"] for entry in _blocks(compiled)] == ["Sales & <costs>"]
    assert "desc" not in checker.checked[0]
    # A `>` or `/>` inside a quoted value does not end a tag, so the drawing is read whole.
    quoted = '<svg><title><![CDATA[Q & A]]></title><g aria-label="1 > 0 /> x"><rect/></g></svg>'
    drawn = _compile(f"{quoted}\n\n{AFTER}", Recording())
    assert [entry["fallback"]["text"] for entry in _blocks(drawn)] == ["Q & A"] and drawn.diagnostics == []
    assert _flat(drawn) == "The next paragraph."


@pytest.mark.parametrize("declaration", ["<!DOCTYPE svg>", '<!ENTITY x "y">', "<?php echo 1 ?>"])
def test_an_svg_with_a_declaration_is_still_refused(declaration: str) -> None:
    compiled = _compile(f'<svg aria-label="A box">{declaration}<rect/></svg>\n\n{AFTER}', Recording())
    assert _blocks(compiled) == [] and _codes(compiled) == ["script_invalid"]
    assert _flat(compiled) == "A box The next paragraph."


def test_while_streaming_a_cut_inside_a_comment_or_cdata_shows_nothing_of_the_svg() -> None:
    text = f"Intro.\n\n{TRICKY_SVG}\n\n{AFTER}"
    start, close = text.index("<svg"), text.index(TRICKY_SVG) + len(TRICKY_SVG)
    checker = Recording()
    for cut in range(start, len(text) + 1):
        compiled = compile_lpmdx(text[:cut], final=False, scripts=checker)
        shown = json.dumps(compiled.ordered())
        assert "marker" not in shown and "not a tag" not in shown and "-->" not in shown, cut
        assert len(_blocks(compiled)) == (1 if cut >= close else 0), cut
        assert compiled.diagnostics == [], cut
        assert _words(compiled).startswith("Intro."), cut
    assert len(checker.checked) == 1


BROKEN_QUOTE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5 cy="5"/></svg>\n\nAfter.'


def test_an_svg_attribute_missing_its_closing_quote_falls_back_and_leaves_the_rest() -> None:
    compiled = _compile(BROKEN_QUOTE, Recording())
    assert _blocks(compiled) == [] and _codes(compiled) == ["script_invalid"]
    assert _flat(compiled) == "Before. Dot After."
    assert [component["component"] for component in compiled.ordered()] == ["LPRichText_Default"] * 3


PAIRED_QUOTE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><g data-x="</svg>"><rect/></g></svg>\n\nAfter.'
#: A paired value that runs across a blank line and holds `</svg>`.
PAIRED_MULTILINE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><g data-x="x\n\n</svg>"><rect/></g></svg>\n\nAfter.'
#: Markup from inside an svg that must never reach the reader: a quote or `/` before `>`, or a tag.
_ARTEFACT = re.compile(r"[\"'/]\s*>|</?[A-Za-z]")


def _assert_no_markup(compiled: Compiled, where: object = None) -> None:
    words = " ".join(str(span["text"]) for component in compiled.ordered()
                     for span in component.get("content", []) if isinstance(span, dict))
    assert not _ARTEFACT.search(words), (where, words)


@pytest.mark.parametrize("text", [PAIRED_QUOTE, PAIRED_MULTILINE, BROKEN_QUOTE])
def test_an_svg_with_an_odd_or_broken_quote_falls_back_alone(text: str) -> None:
    compiled = _compile(text, Recording())
    assert _blocks(compiled) == [] and _codes(compiled) == ["script_invalid"]
    assert _flat(compiled) == "Before. Dot After."
    _assert_no_markup(compiled)


@pytest.mark.parametrize("text", [
    BROKEN_QUOTE, PAIRED_QUOTE, PAIRED_MULTILINE, TRICKY_SVG + "\n\nAfter.",
    BROKEN_QUOTE + ' And "a quote" later.',
    'Before.\n\n<svg><title>Dot</title><circle cx="5/></svg>\n\nAfter, with "quotes" and <bold>tags</bold>.',
])
def test_while_streaming_an_svg_never_leaks_markup_and_ends_as_one_compile_does(text: str) -> None:
    checker = Recording()
    for cut in range(len(text) + 1):
        _assert_no_markup(compile_lpmdx(text[:cut], final=False, scripts=checker), cut)
    one_shot = compile_answer(text, surface_id="ans_1", catalog_id=CATALOG, format="lp-mdx", scripts=checker)
    _assert_no_markup(compile_lpmdx(text, final=True, scripts=checker))
    for step in (1, 7):
        stream = AnswerStream("ans_1", CATALOG, format="lp-mdx", scripts=checker, min_interval=0)
        components: dict[str, dict[str, Any]] = {}
        messages = [message for start in range(0, len(text), step) for message in stream.feed(text[start:start + step])]
        for message in [*messages, *stream.finish()]:
            for component in message.get("updateComponents", {}).get("components", []):
                components[component["id"]] = component
        final = {component["id"]: component for component in one_shot["messages"][0]["createSurface"]["components"]}
        assert {key: components[key] for key in final} == final
