"""LP-MDX formulas: typeset into outlines by the RaTeX worker, or kept as their TeX source."""

from __future__ import annotations

from collections.abc import Iterator
import json
from pathlib import Path
import shutil
import sys
import textwrap
from typing import Any

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer import typeset as typeset_module
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.streaming import AnswerStream
from littlepress_generation.answer.typeset import (
    GLYPHS_PATH,
    REPO_TYPESET_DIR,
    WORKER_SCRIPT,
    MathTypesetter,
    Typeset,
)

CATALOG = "https://littlepress.ai/catalogs/base"
NODE = shutil.which("node")
INSTALLED = NODE is not None and (REPO_TYPESET_DIR / "node_modules/ratex-wasm").is_dir()
real_worker = pytest.mark.skipif(not INSTALLED, reason="Node or generation/typeset's packages are missing")

ANSWER = """Euler: $e^{i\\pi}+1=0$, and **bold $x_1$** too.

$$
x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}
$$

| Term | Value |
| --- | --- |
| $a^2$ | area |
"""


class Fake(MathTypesetter):
    """Answers from a table; records what it was asked."""

    def __init__(self, results: dict[str, Typeset] | None = None) -> None:
        super().__init__([])
        self.results = results or {}
        self.asked: list[tuple[str, bool]] = []

    def typeset(self, tex: str, display: bool) -> Typeset:
        self.asked.append((tex, display))
        return self.results.get(tex, _drawn(tex))


def _drawn(tex: str, glyphs: tuple[tuple[str, str], ...] | None = None) -> Typeset:
    glyphs = glyphs if glyphs is not None else (("Math-Italic.78", "f M 0 0 L 0.5 0 L 0.5 -0.4 Z"),)
    paths = "|".join(f"g {name} 0.1 0.8" for name, _ in glyphs) + "|f M 0 0.9 L 1 0.9 L 1 0.94 L 0 0.94 Z"
    return Typeset("ok", "", 1.25, 0.8, 0.2, paths, glyphs)


@pytest.fixture(scope="module")
def worker() -> Iterator[MathTypesetter]:
    assert NODE is not None
    # No CJK font: a CJK formula keeps its TeX, whatever the machine has installed.
    typesetter = MathTypesetter([NODE, str(REPO_TYPESET_DIR / WORKER_SCRIPT)], cwd=str(REPO_TYPESET_DIR),
                                env={"PATH": "", "LITTLEPRESS_MATH_CJK_FONT": "/nonexistent/font.otf"})
    yield typesetter
    typesetter.close()


def _lpmdx(text: str, typesetter: MathTypesetter, *, done: bool = True) -> dict[str, Any]:
    return compile_answer(text, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", typesetter=typesetter,
                          done=done)


def _create(bundle: dict[str, Any]) -> dict[str, Any]:
    create: dict[str, Any] = bundle["messages"][0]["createSurface"]
    return create


def _components(bundle: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {component["id"]: component for component in _create(bundle)["components"]}


def _codes(bundle: dict[str, Any]) -> list[tuple[str, str]]:
    return [(item["code"], item["message"].rsplit("(", 1)[-1].rstrip(")")) for item in bundle["diagnostics"]]


@real_worker
def test_block_and_inline_formulas_are_drawn_from_one_glyph_dictionary(worker: MathTypesetter) -> None:
    bundle = _lpmdx(ANSWER, worker)
    components = _components(bundle)
    paragraph = components["b1"]["content"]
    assert [span["text"] for span in paragraph] == ["Euler: ", "$e^{i\\pi}+1=0$", ", and ", "bold ", "$x_1$", " too."]
    inline = paragraph[1]["math"]
    assert inline["tex"] == "e^{i\\pi}+1=0" and set(inline) == {"tex", "geometry"}
    assert paragraph[4]["marks"] == ["bold"] and paragraph[4]["math"]["tex"] == "x_1"
    block = components["b2"]
    assert block["tex"] == "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"
    geometry = block["geometry"]
    assert geometry["glyphs"] == {"path": GLYPHS_PATH}
    assert geometry["width"] > 4 and geometry["height"] > 0.9 and geometry["depth"] > 0.6
    cell = components["b3"]["rows"][0][0]["content"]
    assert cell[0]["math"]["tex"] == "a^2"
    glyphs = _create(bundle)["dataModel"]["answer"]["glyphs"]
    named: list[str] = []
    for paths in (inline["geometry"]["paths"], paragraph[4]["math"]["geometry"]["paths"], geometry["paths"],
                  cell[0]["math"]["geometry"]["paths"]):
        named += [element.split(" ")[1] for element in paths.split("|") if element.startswith("g ")]
    # Every glyph a formula names is in the dictionary once, and nothing else is.
    assert set(named) == set(glyphs) and len(named) > len(glyphs)
    assert all(outline.startswith("f M ") for outline in glyphs.values())
    assert bundle["diagnostics"] == []


def test_a_markdown_answer_never_typesets_and_shows_its_tex_as_before() -> None:
    fake = Fake()
    bundle = compile_answer(ANSWER, surface_id="ans", catalog_id=CATALOG, typesetter=fake)
    assert fake.asked == []
    components = _components(bundle)
    assert components["b1"]["content"] == [{"text": "Euler: $e^{i\\pi}+1=0$, and "},
                                           {"text": "bold $x_1$", "marks": ["bold"]}, {"text": " too."}]
    assert components["b2"] == {"id": "b2", "component": "LPMath_Default",
                                "tex": "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"}
    assert "answer" not in _create(bundle)["dataModel"] and "diagnostics" not in bundle


def test_dollar_amounts_stay_text_and_double_dollars_in_a_sentence_are_one_display_formula() -> None:
    fake = Fake()
    bundle = _lpmdx("It costs $5 and $10, or $ x $. Then $$\\sum x$$ ends.", fake)
    assert fake.asked == [("\\sum x", True)]
    assert [span["text"] for span in _components(bundle)["b1"]["content"]] == [
        "It costs $5 and $10, or $ x $. Then ", "$$\\sum x$$", " ends."]


def test_a_formula_that_is_not_drawn_keeps_its_source_joined_to_the_text_beside_it() -> None:
    fake = Fake({"\\frac{a": Typeset("invalid", "PARSE_ERROR")})
    bundle = _lpmdx("Bad $\\frac{a$ here, good $x$.\n\n$$\n\\frac{a\n$$", fake)
    components = _components(bundle)
    assert components["b1"]["content"][0] == {"text": "Bad $\\frac{a$ here, good "}
    assert components["b2"] == {"id": "b2", "component": "LPMath_Default", "tex": "\\frac{a"}
    assert _codes(bundle) == [("math_invalid", "PARSE_ERROR")] * 2
    assert [item["message"][:20] for item in bundle["diagnostics"]] == ["formula 1 (inline) i", "formula 3 (block) is"]
    # Each formula is asked once per compile, the same TeX once per display style.
    assert fake.asked == [("\\frac{a", False), ("x", False), ("\\frac{a", True)]


@real_worker
@pytest.mark.parametrize(("tex", "code", "detail"), [
    ("\\sqrt[3]{x+1}", "math_unsupported", "INDEXED_ROOT"),
    ("\\def\\x{\\x\\x}\\x", "math_invalid", "EXPANSION_LIMIT"),
    ("\\def\\a{aaaaaaaaaa}\\def\\b{\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a}\\def\\c{\\b\\b\\b\\b\\b\\b\\b\\b\\b\\b}\\c\\c", "math_limit", "ITEMS"),
    ("\\frac{" * 60 + "a" + "}{b}" * 60, "math_invalid", "RECURSION_LIMIT"),
    ("x+" * 600 + "x", "math_limit", "TEX_LENGTH"),
    ("\\text{面积}=\\pi r^2", "math_unavailable", "NO_CJK_FONT"),
])
def test_refused_formulas_keep_their_tex_with_a_coded_diagnostic(worker: MathTypesetter, tex: str, code: str,
                                                                 detail: str) -> None:
    bundle = _lpmdx(f"$$\n{tex}\n$$", worker)
    assert _components(bundle)["b1"] == {"id": "b1", "component": "LPMath_Default", "tex": tex}
    assert _codes(bundle) == [(code, detail)]
    # The diagnostic names the formula by its place, never by its TeX.
    assert tex[:6] not in bundle["diagnostics"][0]["message"]


def test_answer_limits_count_formulas_and_bytes_in_document_order(monkeypatch: pytest.MonkeyPatch) -> None:
    text = "$a$ $b$ $c$ $d$"
    monkeypatch.setattr(typeset_module, "MAX_ANSWER_FORMULAS", 3)
    bundle = _lpmdx(text, Fake())
    content = _components(bundle)["b1"]["content"]
    assert ["math" in span for span in content] == [True, False, True, False, True, False]
    assert content[-1] == {"text": " $d$"}
    assert _codes(bundle) == [("math_limit", "ANSWER_FORMULAS")]

    monkeypatch.setattr(typeset_module, "MAX_ANSWER_FORMULAS", 200)
    one = len(_drawn("a").paths) + sum(len(name) + len(outline) for name, outline in _drawn("a").glyphs)
    # Room for the first formula and for the second's paths (its glyph is already shipped), not a third.
    monkeypatch.setattr(typeset_module, "MAX_ANSWER_GEOMETRY_BYTES", one + len(_drawn("a").paths))
    bundle = _lpmdx(text, Fake())
    assert [span["text"] for span in _components(bundle)["b1"]["content"]] == ["$a$", " ", "$b$", " $c$ $d$"]
    assert _codes(bundle) == [("math_limit", "ANSWER_BYTES")] * 2


def test_cjk_outlines_have_their_own_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    def cjk(*names: str) -> Typeset:
        return _drawn("", tuple((f"CJK-Regular.{name}", "f M 0 0 L 1 0 L 1 -0.8 Z") for name in names))
    monkeypatch.setattr(typeset_module, "MAX_ANSWER_CJK_BYTES", 2 * len("f M 0 0 L 1 0 L 1 -0.8 Z"))
    fake = Fake({"\\text{面}": cjk("9762"), "\\text{面积}": cjk("9762", "79ef"), "\\text{速度}": cjk("901f", "5ea6")})
    bundle = _lpmdx("$\\text{面}$ $\\text{面积}$ $\\text{速度}$", fake)
    assert ["math" in span for span in _components(bundle)["b1"]["content"]] == [True, False, True, False]
    assert list(_create(bundle)["dataModel"]["answer"]["glyphs"]) == ["CJK-Regular.9762", "CJK-Regular.79ef"]
    assert _codes(bundle) == [("math_limit", "CJK_BYTES")]


@real_worker
@pytest.mark.parametrize("step", [1, 5, 17])
def test_a_streamed_answer_typesets_closed_formulas_once_and_ends_as_one_compile(worker: MathTypesetter,
                                                                                  step: int) -> None:
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", typesetter=worker)
    state: dict[str, Any] = {"components": {}, "data": {}}
    seen_open = False
    for start in range(0, len(ANSWER), step):
        messages = stream.feed(ANSWER[start:start + step])
        _fold(messages, state)
        for component in state["components"].values():
            for span in component.get("content", []):
                # A formula is drawn only from its closing delimiter on, never half written.
                if "math" in span:
                    assert span["text"].endswith("$") and span["math"]["tex"] in ANSWER
                seen_open = seen_open or (span["text"].count("$") % 2 == 1)
    _fold(stream.finish(), state)
    assert seen_open
    one_shot = _create(_lpmdx(ANSWER, worker))
    assert {component["id"]: component for component in one_shot["components"]} == state["components"]
    assert state["data"] == one_shot["dataModel"]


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
                target.pop(last, None)
            else:
                target[last] = message["updateDataModel"]["value"]


def test_streaming_snapshots_typeset_each_formula_once() -> None:
    fake = Fake()
    counting = MathTypesetter([])
    asked: list[tuple[str, bool]] = []

    def ask(tex: str, display: bool) -> Typeset:
        asked.append((tex, display))
        return fake.typeset(tex, display)

    counting._ask = ask  # type: ignore[method-assign]
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx", typesetter=counting)
    for character in ANSWER:
        stream.feed(character)
    stream.finish()
    assert sorted(set(asked)) == sorted(asked)
    assert len(asked) == 4


@real_worker
def test_the_artifact_carries_the_dictionary_so_history_replays_without_the_worker(worker: MathTypesetter) -> None:
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "r1", "surface_id": "ans", "revision": 3, "answer": ANSWER,
        "done": True, "locale": "en", "format": "lp-mdx"})
    artifact = compile_answer_artifact(request, typesetter=worker)
    stored = json.loads(json.dumps(artifact))
    replayed = SurfaceArtifact.model_validate(stored).model_dump(mode="json", exclude_none=True)
    assert replayed == artifact
    create = replayed["messages"][0]["createSurface"]
    glyphs = create["dataModel"]["answer"]["glyphs"]
    formulas = [c["geometry"] for c in create["components"] if "geometry" in c]
    formulas += [span["math"]["geometry"] for c in create["components"] for span in c.get("content", []) if "math" in span]
    assert len(formulas) == 3
    for geometry in formulas:
        for element in geometry["paths"].split("|"):
            assert element.startswith("f ") or element.split(" ")[1] in glyphs


FAKE_WORKER = textwrap.dedent("""
    import json, sys, time
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        if request["tex"] == "crash":
            sys.exit(3)
        if request["tex"] == "hang":
            time.sleep(30)
        print(json.dumps({"id": request["id"], "status": "ok", "width": 1, "height": 0.7, "depth": 0.1,
                          "paths": "f M 0 0 L 1 0 L 1 0.7 Z", "glyphs": {}}), flush=True)
""")


def _scripted(tmp_path: Path, **options: Any) -> MathTypesetter:
    script = tmp_path / "worker.py"
    script.write_text(FAKE_WORKER, encoding="utf-8")
    return MathTypesetter([sys.executable, str(script)], **options)


def test_a_worker_that_crashes_is_started_again_and_a_formula_that_kills_it_keeps_its_tex(tmp_path: Path) -> None:
    typesetter = _scripted(tmp_path)
    try:
        assert typesetter.typeset("x", False).status == "ok"
        assert typesetter.starts == 1
        # It dies on this formula, is restarted and asked again, dies again: the formula stays TeX.
        assert typesetter.typeset("crash", False) == Typeset("invalid", "CRASHED")
        assert typesetter.starts == 2
        # The verdict is cached; the next formula starts a fresh worker.
        assert typesetter.typeset("crash", False) == Typeset("invalid", "CRASHED")
        assert typesetter.typeset("y", True).status == "ok"
        assert typesetter.starts == 3
        bundle = _lpmdx("$crash$ and $z$", typesetter)
        assert [("math" in span) for span in _components(bundle)["b1"]["content"]] == [False, True]
        assert _codes(bundle) == [("math_invalid", "CRASHED")]
    finally:
        typesetter.close()


def test_a_worker_that_does_not_answer_in_time_is_stopped(tmp_path: Path) -> None:
    typesetter = _scripted(tmp_path, timeout=0.3)
    try:
        assert typesetter.typeset("hang", False) == Typeset("timeout", "TIMEOUT")
        assert typesetter.typeset("x", False).status == "ok"
        assert typesetter.starts == 2
    finally:
        typesetter.close()


def test_missing_node_or_worker_keeps_every_formula_as_tex_and_never_raises(tmp_path: Path,
                                                                           monkeypatch: pytest.MonkeyPatch) -> None:
    missing_node = MathTypesetter([str(tmp_path / "no-node"), "worker.mjs"])
    bundle = _lpmdx(ANSWER, missing_node)
    assert {code for code, _ in _codes(bundle)} == {"math_unavailable"}
    assert _components(bundle)["b2"] == {"id": "b2", "component": "LPMath_Default",
                                         "tex": "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"}
    # A failed start is not retried for every formula.
    assert missing_node.starts == 0 and missing_node._failed_at is not None

    broken = _scripted(tmp_path)
    broken.command = [sys.executable, "-c", "import sys; sys.exit(1)"]
    assert broken.typeset("x", False) == Typeset("unavailable", "NOT_STARTED")

    monkeypatch.setenv(typeset_module.TYPESET_DIR_VARIABLE, str(tmp_path / "elsewhere"))
    default = typeset_module.default_typesetter()
    assert default.typeset("x", False) == Typeset("unavailable", "NOT_INSTALLED")
    bundle = compile_answer("$x$", surface_id="ans", catalog_id=CATALOG, format="lp-mdx")
    assert _components(bundle)["b1"]["content"] == [{"text": "$x$"}]
    assert _codes(bundle) == [("math_unavailable", "NOT_INSTALLED")]


def test_a_malformed_answer_from_the_worker_is_not_drawn(tmp_path: Path) -> None:
    script = tmp_path / "bad.py"
    script.write_text(textwrap.dedent("""
        import json, sys
        print(json.dumps({"ready": True}), flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            print(json.dumps({"id": request["id"], "status": "ok", "width": 1, "height": 1, "depth": 0,
                              "paths": "<script>", "glyphs": {}}), flush=True)
    """), encoding="utf-8")
    typesetter = MathTypesetter([sys.executable, str(script)])
    try:
        assert typesetter.typeset("x", False) == Typeset("unavailable", "BAD_ANSWER")
    finally:
        typesetter.close()


@real_worker
def test_a_braced_fraction_is_drawn_while_the_label_and_fallback_keep_the_tex_as_written(worker: MathTypesetter) -> None:
    bundle = _lpmdx("Half: $a\\frac12$.\n\n$$\nx=\\frac{1}{2}\n$$", worker)
    components = _components(bundle)
    inline = components["b1"]["content"][1]
    assert inline["text"] == "$a\\frac12$" and inline["math"]["tex"] == "a\\frac12"
    assert components["b2"]["tex"] == "x=\\frac{1}{2}"
    # The geometry is that of the braced fraction, which the worker typesets instead.
    braced = worker.typeset("a{\\frac12}", False)
    assert inline["math"]["geometry"]["paths"] == braced.paths


@real_worker
def test_verbatim_tex_is_drawn_as_written(worker: MathTypesetter) -> None:
    bundle = _lpmdx("Write $\\verb|\\frac12|$ for a half.", worker)
    formula = _components(bundle)["b1"]["content"][1]["math"]
    assert formula["tex"] == "\\verb|\\frac12|"
    assert ".7b " not in formula["geometry"]["paths"] and ".7d " not in formula["geometry"]["paths"]


@pytest.mark.parametrize("length", [1500, 2500, 4500])
def test_a_formula_over_the_length_limit_keeps_its_source_and_says_so(length: int) -> None:
    fake = Fake()
    tex = ("x+" * length)[:length - 1] + "y"
    bundle = _lpmdx(f"Inline ${tex}$ ends.\n\n$$\n{tex}\n$$\n\nAfter.", fake)
    components = _components(bundle)
    # The worker is never asked; the source is kept as Markdown would keep it.
    assert fake.asked == []
    assert "".join(span["text"] for span in components["b1"]["content"]) == f"Inline ${tex}$ ends."
    assert all("math" not in span and len(span["text"]) <= 4000 for span in components["b1"]["content"])
    block = components["b2"]
    if length <= 2000:
        assert block == {"id": "b2", "component": "LPMath_Default", "tex": tex}
    else:
        assert block["component"] == "LPCodeBlock_Default" and block["code"] == tex + "\n"
    assert _codes(bundle) == [("math_limit", "TEX_LENGTH")] * 2
    assert [item["message"][:19] for item in bundle["diagnostics"]] == ["formula 1 (inline) ", "formula 2 (block) i"]


def test_a_long_formula_in_a_markdown_answer_stays_as_before() -> None:
    tex = "x+" * 1500
    bundle = compile_answer(f"$$\n{tex}\n$$", surface_id="ans", catalog_id=CATALOG, typesetter=Fake())
    assert _components(bundle)["b1"]["component"] == "LPCodeBlock_Default" and "diagnostics" not in bundle
