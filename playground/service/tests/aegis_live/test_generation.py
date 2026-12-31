from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

if TYPE_CHECKING:
    from pathlib import Path

    from littlepress_playground.aegis_live.config import Settings

from littlepress_playground.aegis_live.generation import GenerationError, clean_inputs, describe_inputs, host_meta, parse_answer, runtime_pin

ANSWER = """```json
{"title": "Pendulum", "usage": ["Drag slider"], "inputs": {"angle": {"type": "number", "value": 30, "min": 5, "max": 80, "description": "Angle"},
 "mode": {"type": "string", "value": "slow", "options": ["slow", "fast"], "description": "Speed"},
 "bad name": {"type": "number", "value": 1}, "flag": {"type": "boolean", "value": "yes"}}}
```
```jsx
function App() { const { angle } = useHostState(); return <div>{angle}</div>; }
```"""


def test_parse_answer_reads_both_blocks() -> None:
    spec, source = parse_answer(ANSWER)
    assert spec["title"] == "Pendulum"
    assert source.startswith("function App()")


def test_runtime_pin_takes_only_a_whole_pin() -> None:
    pin = {"id": "aegis-quickjs-ui", "version": "2.3.0", "manifest_sha256": "a" * 64}
    assert runtime_pin({"runtime": {**pin, "other": True}}) == pin
    assert runtime_pin({}) is None
    assert runtime_pin({"runtime": {"id": "aegis-quickjs-ui", "version": "2.3.0"}}) is None
    assert runtime_pin({"runtime": "2.3.0"}) is None


def test_parse_answer_without_program_fails() -> None:
    with pytest.raises(GenerationError):
        parse_answer("```json\n{}\n```")


def test_clean_inputs_keeps_only_typed_named_values() -> None:
    spec, _ = parse_answer(ANSWER)
    inputs = clean_inputs(spec["inputs"])
    assert [item["name"] for item in inputs] == ["angle", "mode"]
    assert inputs[0] == {"name": "angle", "type": "number", "value": 30, "description": "Angle", "min": 5, "max": 80}
    assert inputs[1]["type"] == "enum" and inputs[1]["options"] == ["slow", "fast"]
    meta = host_meta(inputs)
    assert meta["inputs"] == {"angle": {"type": "number", "nullable": False}, "mode": {"type": "string", "nullable": False}}
    assert meta["state"] == {"revision": 0, "inputs": {"angle": 30, "mode": "slow"}}
    assert "5 to 80" in describe_inputs(inputs)


def test_parse_answer_tolerates_untagged_and_sloppy_json() -> None:
    text = """```
{"title": "T", // a comment
 "inputs": {"a": {"type": "number", "value": 1,},},}
```
```jsx
function App() { const { a } = useHostState(); return <div>{a}</div>; }
```"""
    spec, source = parse_answer(text)
    assert spec["title"] == "T"
    assert [item["name"] for item in clean_inputs(spec["inputs"])] == ["a"]
    assert source.startswith("function App()")


def test_lint_source_reads_sizes_pictures_and_steps() -> None:
    from littlepress_playground.aegis_live.generation import lint_source

    source = """function App() {
  return <div style={{ fontSize: 12 }}>
    <svg width="200"><text fontSize="10">x</text></svg>
    <svg role="img" aria-label="phone side"></svg>
    <canvas aria-hidden="true" />
    <p style={{ fontSize: '20px' }}>ok</p>
  </div>;
}"""
    inputs = [{"name": "step", "type": "number", "value": 1, "min": 1, "max": 7}]
    problems = lint_source(source, inputs, {"min_font_px": 18, "max_steps": 5})
    assert any("10px, 12px" in item and "18px" in item for item in problems)
    assert any(item.startswith("1 <svg>") for item in problems)
    assert any("at most 5" in item for item in problems)
    assert lint_source('<svg role="img" aria-label="ok"/><p style={{fontSize: 16}}/>', [], {}) == []


def test_lint_source_converts_rem_and_em() -> None:
    from littlepress_playground.aegis_live.generation import lint_source

    problems = lint_source("<span style={{ fontSize: '0.82rem' }}>⚠</span><b style={{fontSize: '1.2em'}}>ok</b>", [], {"min_font_px": 14})
    assert len(problems) == 1 and "12.3px" in problems[0]


def _fake_checker(tmp_path, monkeypatch, state: str):  # type: ignore[no-untyped-def]
    """A checker package whose build-state script answers `state`."""
    from littlepress_playground.aegis_live import generation

    scripts = tmp_path / "check/scripts"
    scripts.mkdir(parents=True)
    (scripts / "ui-check.mjs").write_text("", encoding="utf-8")
    (scripts / "build-state.mjs").write_text(f"console.log(JSON.stringify({{state: {state!r}}}));\n", encoding="utf-8")
    monkeypatch.setattr(generation, "DEFAULT_CHECKER", scripts / "ui-check.mjs")
    monkeypatch.setattr(generation, "CHECKER_PATH", scripts / "ui-check.mjs")
    monkeypatch.setattr(generation, "CHECKER_STATE", scripts / "build-state.mjs")
    monkeypatch.setattr(generation, "_checker_ready", False)
    return generation


def _check_with_broken_checker(tmp_path, monkeypatch, caplog, stderr: str, *, ours: bool = True, state: str = "fresh") -> dict:  # type: ignore[no-untyped-def,type-arg]
    """Run _check with a checker that prints `stderr` and exits 1; its build state reads `state`."""
    import asyncio
    import logging

    from littlepress_playground.aegis_live.config import Settings

    generation = _fake_checker(tmp_path, monkeypatch, state)
    broken = tmp_path / "check/scripts/ui-check.mjs"
    broken.write_text(f"process.stderr.write({stderr!r}); process.exit(1);\n", encoding="utf-8")
    if not ours:  # a VOICE_UI_CHECKER override rather than this repository's checker
        monkeypatch.setattr(generation, "DEFAULT_CHECKER", tmp_path / "ours.mjs")
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        return asyncio.run(generation.Generator(settings, guide="g")._check("function App(){return null}", []))


def test_a_crashed_checker_is_an_error_not_an_invalid_program(tmp_path, monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    result = _check_with_broken_checker(tmp_path, monkeypatch, caplog, "TypeError: boom in /x")
    assert result["status"] == "error" and "checker failed" in result["error"]
    # The log names the kind of error only: the checker's output can quote the program.
    assert "boom" not in result["error"] and "boom" not in caplog.text
    assert "TypeError" in caplog.text


def test_a_checker_missing_a_dependency_says_to_run_bootstrap(tmp_path, monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    result = _check_with_broken_checker(tmp_path, monkeypatch, caplog, "Error [ERR_MODULE_NOT_FOUND]: Cannot find module /x")
    assert result == {"status": "error", "error": "the checker is missing a dependency; run ./scripts/bootstrap.sh"}
    assert "Cannot find module" not in caplog.text
    assert "ERR_MODULE_NOT_FOUND" in caplog.text


def test_a_checker_whose_build_went_missing_says_so_and_is_probed_again(tmp_path, monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    from littlepress_playground.aegis_live import generation

    result = _check_with_broken_checker(tmp_path, monkeypatch, caplog, "Error [ERR_MODULE_NOT_FOUND]: x", state="missing")
    assert result["error"] == "the checker is not built; run ./scripts/bootstrap.sh"
    assert generation._checker_ready is False  # the next screen fails before paying for a model


def test_a_checker_that_cannot_start_is_an_error(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import Settings

    async def no_node(*args: object, **kwargs: object) -> None:
        raise FileNotFoundError("node")

    monkeypatch.setattr("asyncio.create_subprocess_exec", no_node)
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    result = asyncio.run(generation.Generator(settings, guide="g")._check("function App(){return null}", []))
    assert result["status"] == "error" and "Node 24" in result["error"]


def test_checker_problem_names_the_missing_setup(tmp_path, monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    import asyncio
    import logging

    generation = _fake_checker(tmp_path / "a", monkeypatch, "missing")
    assert asyncio.run(generation.checker_problem()) == "the checker is not built; run ./scripts/bootstrap.sh"
    assert generation._checker_ready is False  # building it later needs no restart

    generation = _fake_checker(tmp_path / "b", monkeypatch, "stale")
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        assert asyncio.run(generation.checker_problem()) is None
        assert asyncio.run(generation.checker_problem()) is None  # cached: probed and logged once
    assert caplog.text.count("older than its sources") == 1


@pytest.mark.parametrize(("state", "message"), [
    ("failed", "the checker's last build failed; run ./generation/aegis-check/scripts/build.sh to see why"),
    ("dependencies", "the checker is missing a dependency; run ./scripts/bootstrap.sh"),
])
def test_checker_problem_reports_a_failed_build_or_missing_dependency(tmp_path, monkeypatch, state: str, message: str) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    generation = _fake_checker(tmp_path, monkeypatch, state)
    assert asyncio.run(generation.checker_problem()) == message
    assert generation._checker_ready is False


def test_the_repositorys_checker_is_recognised_through_another_path(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    generation = _fake_checker(tmp_path, monkeypatch, "missing")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(generation, "CHECKER_PATH", generation.Path("check/scripts/../scripts/ui-check.mjs"))
    assert asyncio.run(generation.checker_problem()) == "the checker is not built; run ./scripts/bootstrap.sh"


def test_checker_problem_without_node(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    async def no_node(*args: object, **kwargs: object) -> None:
        raise FileNotFoundError("node")

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    monkeypatch.setattr("asyncio.create_subprocess_exec", no_node)
    assert asyncio.run(generation.checker_problem()) == generation.NODE_MISSING


def test_an_unknown_build_state_or_custom_checker_is_probed_once(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    (tmp_path / "check/scripts/build-state.mjs").write_text("process.stdout.write('not json')\n", encoding="utf-8")
    assert asyncio.run(generation.checker_problem()) is None
    assert generation._checker_ready is True  # not probed again for every screen

    generation = _fake_checker(tmp_path / "custom", monkeypatch, "missing")
    monkeypatch.setattr(generation, "CHECKER_PATH", tmp_path / "theirs.mjs")
    assert asyncio.run(generation.checker_problem()) is None  # VOICE_UI_CHECKER builds itself


def test_an_unbuilt_checker_fails_the_screen_before_any_model_is_called(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.session import Session, TurnContext

    generation = _fake_checker(tmp_path, monkeypatch, "missing")
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")

    async def paid(*args: object, **kwargs: object) -> None:
        raise AssertionError("a model was called")

    monkeypatch.setattr(generator, "_write", paid)
    session = Session(id="s")
    asyncio.run(generator._run(TurnContext(session=session, _start_ui=None), "job", "a timer", ""))  # type: ignore[arg-type]
    failed = [event for event in session._backlog if event.get("status") == "failed"]
    # The page shows the reason as a banner; the voice model is told as well.
    assert failed and failed[0]["reason"] == "the checker is not built; run ./scripts/bootstrap.sh"
    assert any(event.get("type") == "say" and "not built" in event["text"] for event in session._backlog)


def test_a_custom_checker_missing_a_module_gets_no_bootstrap_hint(tmp_path, monkeypatch, caplog) -> None:  # type: ignore[no-untyped-def]
    result = _check_with_broken_checker(tmp_path, monkeypatch, caplog, "Error [ERR_MODULE_NOT_FOUND]: Cannot find module /x", ours=False)
    assert result["error"] == "the checker is missing a dependency"


def test_a_checker_that_cannot_fork_is_not_blamed_on_node(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio
    import errno

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import Settings

    async def no_files(*args: object, **kwargs: object) -> None:
        raise OSError(errno.EMFILE, "Too many open files")

    monkeypatch.setattr("asyncio.create_subprocess_exec", no_files)
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    result = asyncio.run(generation.Generator(settings, guide="g")._check("function App(){return null}", []))
    assert result == {"status": "error", "error": "the checker could not start (EMFILE)"}


def test_a_checker_error_is_not_blamed_on_the_program(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.generation import Timing
    from littlepress_playground.aegis_live.profiles import Profile

    generator, prompts = _generator_with([{"status": "error", "error": "the checker did not finish within 60 s"}], monkeypatch)
    with pytest.raises(GenerationError, match="^the checker did not finish within 60 s$"):
        asyncio.run(generator._generate(Profile(id="d", name="d"), "j", "blink", "", Timing()))  # type: ignore[attr-defined]
    assert len(prompts) == 1  # no repair for a checker failure


def _generator_with(checks: list[dict], monkeypatch) -> tuple[object, list[str]]:  # type: ignore[no-untyped-def,type-arg]
    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import Settings

    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")
    prompts: list[str] = []

    async def write(prompt: str, profile: object = None, max_tokens: int = 0, parse: object = None, effort: object = None, scene_scripts: object = False) -> generation.Draft:
        prompts.append(prompt)
        return generation.Draft(spec={"inputs": {"step": {"type": "number", "value": 1}}}, source=f"function App(){{return {len(prompts)}}}",
                                model="m", model_ms=1, output_tokens=1)

    async def check(source: str, inputs: list, scene_scripts: bool = False) -> dict:  # type: ignore[type-arg]
        return {**checks.pop(0), "compiled": source}

    monkeypatch.setattr(generator, "_write", write)
    monkeypatch.setattr(generator, "_check", check)
    return generator, prompts


def test_a_program_with_style_is_rewritten_and_never_delivered(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.generation import Timing
    from littlepress_playground.aegis_live.profiles import Profile

    style = {"status": "ok", "unsupported": [{"what": "tag:style", "count": 1}]}
    clean = {"status": "ok", "unsupported": []}
    generator, prompts = _generator_with([style, clean], monkeypatch)
    artifact, _, _ = asyncio.run(generator._generate(Profile(id="d", name="d"), "j", "blink", "", Timing()))  # type: ignore[attr-defined]
    assert artifact.program == "function App(){return 2}"
    assert "<style> are not available" in prompts[1]

    # Still there after the rewrite: the generation fails rather than show CSS as text.
    generator, _ = _generator_with([style, style], monkeypatch)
    with pytest.raises(GenerationError, match="<style>"):
        asyncio.run(generator._generate(Profile(id="d", name="d"), "j", "blink", "", Timing()))  # type: ignore[attr-defined]

    # An invalid first program used the one rewrite; <style> in its fix still earns another.
    invalid = {"status": "invalid", "diagnostics": [{"message": "x"}]}
    generator, prompts = _generator_with([invalid, style, clean], monkeypatch)
    artifact, _, _ = asyncio.run(generator._generate(Profile(id="d", name="d"), "j", "blink", "", Timing()))  # type: ignore[attr-defined]
    assert artifact.program == "function App(){return 3}" and len(prompts) == 3


def test_other_unsupported_tags_are_rules_to_fix() -> None:
    from littlepress_playground.aegis_live.generation import shows_code, unsupported_problems

    check = {"unsupported": [{"what": "tag:dialog"}, {"what": "style:animation"}, {"what": "tag:iframe"}]}
    assert unsupported_problems(check) == ["<dialog>, <iframe> are not available and become empty containers: use the elements and components the guide lists."]
    assert not shows_code(check)


@pytest.mark.parametrize(("usage", "expected"), [(5, []), ("Drag the flag", ["Drag the flag"])])
def test_ready_program_tolerates_non_list_usage(usage: object, expected: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.generation import Generator
    from littlepress_playground.aegis_live.session import Artifact, Session, TurnContext

    import asyncio

    settings = Settings(None, None, None, None, "m", "m", "v", "v")
    generator = Generator(settings, guide="guide")
    async def generated(*_args: object, **_kwargs: object) -> tuple[Artifact, dict[str, object], list[dict[str, object]]]:
        return Artifact("job", "compiled", "digest", None), {"usage": usage}, []

    monkeypatch.setattr(generator, "_generate", generated)
    session = Session(id="s")
    asyncio.run(generator._run(TurnContext(session, generator.start), "job", "draw", ""))
    assert session._backlog[0]["status"] == "ready"
    assert session._backlog[0]["usage"] == expected


def test_the_full_prompt_puts_the_persons_language_first_but_keeps_their_explicit_wish(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    """What the model actually receives, system and user message, on the first write and on a
    repair: one rule (the person's language wins over the agent's wording), the language, and
    the person's own words so that "in English" or "keep 月 as written" can win over it."""
    import asyncio
    from collections.abc import Iterator

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import ChatModel, Settings
    from littlepress_playground.aegis_live.profiles import Profile
    from littlepress_playground.aegis_live.session import detect_language

    model = ChatModel(base_url="http://model.invalid", api_key="k", model="m")
    settings = Settings(primary=model, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="GUIDE")
    sent: list[tuple[str, str]] = []
    answer = '```json\n{"title": "t", "usage": [], "inputs": {"n": {"type": "number", "value": 1}}}\n```\n```jsx\nfunction App(){return null}\n```'

    async def call(chat: ChatModel, prompt: str, system: str, max_tokens: int = 0, parse: object = None, effort: object = None) -> generation.Draft:
        sent.append((system, prompt))
        spec, source = generation.parse_answer(answer)
        return generation.Draft(spec=spec, source=source, model="m", model_ms=1, output_tokens=1)

    checks: Iterator[dict[str, object]] = iter([])

    async def check(source: str, inputs: object, scene_scripts: bool = False) -> dict[str, object]:
        return next(checks)

    monkeypatch.setattr(generator, "_call", call)
    monkeypatch.setattr(generator, "_check", check)

    def prompts_for(agent_request: str, words: str) -> list[tuple[str, str]]:
        nonlocal checks
        sent.clear()
        checks = iter([{"status": "invalid", "diagnostics": [{"message": "x"}]}, {"status": "error", "error": "stop"}])
        try:
            asyncio.run(generator._generate(Profile(id="p", name="P"), "j", agent_request, "", generation.Timing(),
                                            language=detect_language(words), words=words))
        except generation.GenerationError:
            pass
        return list(sent)

    # An English speaker whose request the agent worded in Chinese: both writes say English.
    english = prompts_for("做一个太阳系 3D 模型", "Make a 3D model of the solar system")
    assert len(english) == 2  # the first write and the repair
    for system, prompt in english:
        assert "the person's language wins" in system and "use the language of the request" not in system.split("Language:")[0]
        assert prompt.split("\n\nYour last program")[0].endswith(
            "The person's language: English. Their own words: \"Make a 3D model of the solar system\"")
    # One Chinese character in an English sentence stays English, and the character is in their words.
    flashcard = prompts_for("Flashcard for 月", "Make an English flashcard for the character 月")
    assert flashcard[0][1].endswith("The person's language: English. Their own words: \"Make an English flashcard for the character 月\"")
    # A Chinese speaker asking for an English screen: language Chinese, and their wish is there to win.
    wish = prompts_for("An English vocabulary card", "用英文做一个单词卡")
    assert wish[0][1].endswith("The person's language: Chinese. Their own words: \"用英文做一个单词卡\"")
    assert "When the person's own words ask for something else, do that instead" in wish[0][0]
    # A long request whose wish comes last keeps it: nothing is cut before the end.
    long_words = "请帮我做一个学习汉字的卡片，" * 40 + "界面请用英语，标题保留月"
    assert len(long_words) > 500
    long = prompts_for("A character card", long_words)
    assert all(prompt.split("\n\nYour last program")[0].endswith(f"Their own words: \"{long_words}\"") for _, prompt in long)


def test_detect_language_needs_more_than_one_character() -> None:
    from littlepress_playground.aegis_live.session import detect_language

    assert detect_language("Make an English flashcard for the character 月") == "en"
    assert detect_language("帮我设置 iPhone 的静音模式") == "zh"
    assert detect_language("把摆长改成两米") == "zh"
    assert detect_language("Show me a pendulum") == "en"


def test_keep_values_carries_set_values_within_the_new_bounds() -> None:
    from littlepress_playground.aegis_live.generation import keep_values

    earlier: list[dict[str, Any]] = [
        {"name": "days", "type": "number", "value": 5},
        {"name": "unit", "type": "enum", "value": "f", "options": ["c", "f"]},
        {"name": "city", "type": "string", "value": "Hangzhou"},
        {"name": "speed", "type": "number", "value": 90},
    ]
    new: list[dict[str, Any]] = [
        {"name": "days", "type": "number", "value": 3, "min": 1, "max": 7},
        {"name": "unit", "type": "enum", "value": "c", "options": ["c", "k"]},  # "f" is no longer a choice
        {"name": "city", "type": "boolean", "value": True},  # same name, other type
        {"name": "speed", "type": "number", "value": 10, "max": 50},  # out of the new range
    ]
    assert [item["value"] for item in keep_values(new, earlier)] == [5, "c", True, 10]


def test_a_new_version_changes_the_program_on_screen_and_reports_its_steps(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.session import Artifact, Session, TurnContext

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")
    prompts: list[str] = []

    checked: list[str] = []

    async def write(prompt: str, profile: object = None, max_tokens: int = 0, parse: Any = None, effort: object = None, scene_scripts: object = False) -> object:
        assert max_tokens == generation.MAX_TOKENS_REVISION and parse is not None  # edits, not a whole program
        prompts.append(prompt)
        answer = ('```json\n{"title": "Weather", "usage": ["Tap °C/°F."], "changes": ["Added a 6-hour line", "", 3]}\n```\n'
                  "<<<<<<< SEARCH\n  return <p>v1</p>;\n=======\n  return <p>v2</p>;\n>>>>>>> REPLACE\n")
        spec, source = parse(answer)
        return generation.Draft(spec=spec, source=source, model="m", model_ms=5, output_tokens=1200)

    async def check(source: str, inputs: object, scene_scripts: bool = False) -> dict:  # type: ignore[type-arg]
        checked.append(source)
        return {"status": "ok", "compiled": "compiled v2", "diagnostics": []}

    async def ready() -> None:
        return None

    monkeypatch.setattr(generator, "_write", write)
    monkeypatch.setattr(generator, "_check", check)
    monkeypatch.setattr(generation, "checker_problem", lambda: ready())
    session = Session(id="s")
    first = Artifact(job_id="v1", program="compiled v1", sha256="x", host_meta=None,
                     spec={"title": "Weather", "inputs": {"days": {"type": "number", "value": 3, "min": 1, "max": 7}}},
                     source="function App() {\n    return <p>v1</p>;\n}")
    session.keep_program(first, [{"name": "days", "type": "number", "value": 3}])
    session.set_value("v1", "days", 5)

    async def run() -> None:
        ctx = TurnContext(session=session, _start_ui=generator.start)
        await generator.start(ctx, "Add a 6-hour line", "", base="v1")
        await asyncio.gather(*generator._tasks)

    asyncio.run(run())

    assert "return <p>v1</p>;" in prompts[0] and generation.EDIT_RULES in prompts[0]
    # Part of a line is not a match as written, so it matched line by line with the indentation
    # ignored; the inputs the edits' description left out are kept from version 1.
    assert checked == ["function App() {\n  return <p>v2</p>;\n}"]
    ui = [event for event in session._backlog if event.get("type") == "ui"]
    assert [event["status"] for event in ui] == ["started", "progress", "progress", "ready"]
    assert ui[0]["base"] == "v1" and ui[0]["version"] == 2
    assert [event["step"] for event in ui[1:3]] == ["revise", "check"]
    assert ui[2]["output_tokens"] == 1200
    assert ui[3]["version"] == 2 and ui[3]["base"] == "v1" and ui[3]["changes"] == ["Added a 6-hour line"]
    assert ui[3]["inputs"][0]["value"] == 5  # the value set on version 1
    latest = session.latest_program()
    assert latest is not None and latest.job_id == ui[3]["job_id"] and latest.version == 2


def test_an_answer_cut_off_at_the_token_limit_says_so(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import ChatModel, Settings

    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")

    class Cut:
        status_code = 200

        def json(self) -> dict:  # type: ignore[type-arg]
            return {"choices": [{"message": {"content": "```json\n{}\n```\n```jsx\nfunction App("}, "finish_reason": "length"}]}

    class Client:
        def __init__(self, **_: object) -> None: ...
        async def __aenter__(self) -> "Client": return self
        async def __aexit__(self, *_: object) -> None: ...
        async def post(self, *_: object, **__: object) -> Cut: return Cut()

    monkeypatch.setattr(generation.httpx, "AsyncClient", Client)  # type: ignore[attr-defined]
    model = ChatModel(base_url="http://model.test", api_key="", model="m")
    with pytest.raises(generation.GenerationError, match="cut off at the limit of 24000 tokens"):
        asyncio.run(generator._call(model, "p", "s", 24000))


def test_a_new_version_of_a_forgotten_program_is_refused() -> None:
    import asyncio

    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.generation import GenerationError, Generator
    from littlepress_playground.aegis_live.session import Session, TurnContext

    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = Generator(settings, guide="g")
    ctx = TurnContext(session=Session(id="s"), _start_ui=generator.start)
    with pytest.raises(GenerationError):
        asyncio.run(generator.start(ctx, "make it blue", "", base="gone"))


def test_apply_edits_needs_one_place_for_each_edit() -> None:
    from littlepress_playground.aegis_live.generation import GenerationError, apply_edits

    source = "a\n  b\nc\nb2\n"
    assert apply_edits(source, [("a\n", "a\nx\n"), ("x\n  b", "x\n  B")]) == "a\nx\n  B\nc\nb2\n"  # in order
    assert apply_edits(source, [("b\n  c", "C")]) == "a\nC\nb2\n"  # spaces around lines ignored
    assert apply_edits(source, [("c", "")]) == "a\n  b\n\nb2\n"
    assert apply_edits("total = 5;\nsubtotal = 5;\n", [("total = 5;", "total = 6;")]) == "total = 6;\nsubtotal = 5;\n"  # whole lines only
    for text, edit, why in (("a\nb\nb\n", "b", "matches 2 places"), (source, "z", "matches no place"), (source, "  ", "nothing to search for")):
        with pytest.raises(GenerationError, match=why):
            apply_edits(text, [(edit, "q")])


def test_edits_that_do_not_fit_get_the_program_written_whole(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.session import Artifact, Session, TurnContext

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")
    asked: list[str] = []

    async def write(prompt: str, profile: object = None, max_tokens: int = 0, parse: Any = None, effort: object = None, scene_scripts: object = False) -> object:
        if parse is not None:
            asked.append("edits")
            return parse("```json\n{}\n```\n<<<<<<< SEARCH\nnot in the program\n=======\nx\n>>>>>>> REPLACE")
        asked.append("whole")
        assert generation.REVISE_RULES in prompt
        spec = {"title": "T", "changes": ["Made it blue"], "inputs": {"n": {"type": "number", "value": 1}}}
        return generation.Draft(spec=spec, source="function App(){return <p>blue</p>}", model="m", model_ms=5, output_tokens=900)

    pin = {"id": "aegis-quickjs-ui", "version": "2.3.0", "manifest_sha256": "f" * 64}

    async def check(source: str, inputs: object, scene_scripts: bool = False) -> dict:  # type: ignore[type-arg]
        return {"status": "ok", "compiled": "c", "diagnostics": [], "runtime": {**pin, "extra": 1}}

    async def ready() -> None:
        return None

    monkeypatch.setattr(generator, "_write", write)
    monkeypatch.setattr(generator, "_check", check)
    monkeypatch.setattr(generation, "checker_problem", lambda: ready())
    session = Session(id="s")
    session.keep_program(Artifact(job_id="v1", program="p", sha256="x", host_meta=None, spec={"title": "T"}, source="function App(){}"), [])

    async def run() -> None:
        await generator.start(TurnContext(session=session, _start_ui=generator.start), "make it blue", "", base="v1")
        await asyncio.gather(*generator._tasks)

    asyncio.run(run())
    assert asked == ["edits", "whole"]
    ui = [event for event in session._backlog if event.get("type") == "ui"]
    assert [event.get("step") for event in ui if event["status"] == "progress"] == ["revise", "rewrite_whole", "check"]
    assert ui[-1]["status"] == "ready" and ui[-1]["changes"] == ["Made it blue"]
    assert any(step["step"] == "edits_failed" and "matches no place" in step["reason"] for step in ui[-1]["timing"])
    # The page is told which runtime the checker ran the new version on.
    assert session.artifacts[ui[-1]["job_id"]].runtime == pin


def _settings() -> "Settings":
    from littlepress_playground.aegis_live.config import Settings

    return Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")


def _base(source: str = "function App() {\n  const a = 1;\n  return <p>{a}</p>;\n}", inputs: dict | None = None):  # type: ignore[no-untyped-def,type-arg]
    from littlepress_playground.aegis_live.session import Artifact

    return Artifact(job_id="v1", program="p", sha256="x", host_meta=None, spec={"title": "T", "inputs": inputs or {}}, source=source)


def _edit(search: str, replace: str, spec: str = '{"changes": ["c"]}') -> str:
    return f"```json\n{spec}\n```\n<<<<<<< SEARCH\n{search}\n=======\n{replace}\n>>>>>>> REPLACE\n"


def test_edit_markers_are_whole_lines_and_malformed_or_empty_edits_fall_back() -> None:
    from littlepress_playground.aegis_live.generation import EditError, parse_edits

    # `// =======` inside the program is code, not the middle marker.
    base = _base("// ======= header\nconst a = 1;\n")
    _, source = parse_edits(_edit("// ======= header\nconst a = 1;", "// ======= header\nconst a = 3;"), base)
    assert source == "// ======= header\nconst a = 3;\n"
    # Windows line ends in the answer.
    _, source = parse_edits(_edit("const a = 1;", "const a = 2;").replace("\n", "\r\n"), base)
    assert source == "// ======= header\nconst a = 2;\n"
    bad = "<<<< SEARCH\nconst a = 1;\n====\nconst a = 9;\n>>>> REPLACE\n" + _edit("// ======= header", "// header")
    for answer, why in ((bad, "not written in the SEARCH/REPLACE form"), (_edit("const a = 1;", "const a = 1;"), "change nothing"),
                        (_edit("const a = 1;", "=======\nconst a = 2;"), "SEARCH/REPLACE form|marker")):
        with pytest.raises(EditError, match=why):
            parse_edits(answer, base)


def test_inputs_left_out_of_an_edit_are_kept_while_the_program_reads_them() -> None:
    from littlepress_playground.aegis_live.generation import parse_edits

    inputs = {"x": {"type": "number", "value": 1}, "y": {"type": "number", "value": 2}}
    base = _base("const { x, y } = useHostState();\nreturn x + y;", inputs)
    spec, _ = parse_edits(_edit("return x + y;", "const { z } = useHostState();\nreturn x + z;", '{"inputs": {"z": {"type": "number", "value": 3}}}'), base)
    assert sorted(spec["inputs"]) == ["x", "y", "z"]  # y is still named in the destructuring
    spec, _ = parse_edits(_edit("const { x, y } = useHostState();\nreturn x + y;", "const { x } = useHostState();\nreturn x;", '{"inputs": {"x": {"type": "number", "value": 1}}}'), base)
    assert sorted(spec["inputs"]) == ["x"]  # y is gone from the program


def test_only_edits_that_do_not_fit_get_the_program_written_whole(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.session import Session, TurnContext

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    generator = generation.Generator(_settings(), guide="g")
    calls: list[str] = []

    async def write(prompt: str, profile: object = None, max_tokens: int = 0, parse: Any = None, **_: object) -> object:
        calls.append("edits" if parse else "whole")
        raise generation.GenerationError("the answer was cut off at the limit of 32000 tokens")

    async def ready() -> None:
        return None

    monkeypatch.setattr(generator, "_write", write)
    monkeypatch.setattr(generation, "checker_problem", lambda: ready())
    session = Session(id="s")
    session.keep_program(_base(), [])

    async def run() -> None:
        await generator.start(TurnContext(session=session, _start_ui=generator.start), "make it blue", "", base="v1")
        await asyncio.gather(*generator._tasks)

    asyncio.run(run())
    assert calls == ["edits"]  # a cut-off answer is not retried as a whole program
    assert [e["status"] for e in session._backlog if e.get("type") == "ui"][-1] == "failed"


def test_a_new_version_waits_for_screens_in_progress_and_blocks_new_ones(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.session import Session, TurnContext

    generator = generation.Generator(_settings(), guide="g")
    release = asyncio.Event()

    async def slow_run(*_: object, **__: object) -> None:
        await release.wait()

    monkeypatch.setattr(generator, "_run", slow_run)
    session = Session(id="s")
    session.keep_program(_base(), [])
    ctx = TurnContext(session=session, _start_ui=generator.start)

    async def run() -> None:
        await generator.start(ctx, "a mortgage calculator", "")
        with pytest.raises(generation.GenerationError, match="still being built"):
            await generator.start(ctx, "make it blue", "", base="v1")  # would revise the old screen
        release.set()
        await asyncio.gather(*generator._tasks)
        release.clear()
        await generator.start(ctx, "make it blue", "", base="v1")
        for base in (None, "v1"):
            with pytest.raises(generation.GenerationError, match="being changed"):
                await generator.start(ctx, "another", "", base=base)
        release.set()
        await asyncio.gather(*generator._tasks)
        await generator.start(ctx, "now it can", "")
        release.set()
        await asyncio.gather(*generator._tasks)

    asyncio.run(run())


def test_the_screen_on_display_is_the_latest_asked_for_not_the_latest_to_finish() -> None:
    from dataclasses import replace

    from littlepress_playground.aegis_live.session import Session

    session = Session(id="s")
    asked_second, asked_first = replace(_base(), job_id="b", seq=2), replace(_base(), job_id="a", seq=1)
    session.keep_program(asked_second, [])
    session.keep_program(asked_first, [])  # finished last
    latest = session.latest_program()
    assert latest is not None and latest.job_id == "b"


def test_values_are_kept_only_in_the_inputs_type_and_range() -> None:
    from littlepress_playground.aegis_live.generation import keep_values
    from littlepress_playground.aegis_live.session import Session

    session = Session(id="s")
    session.keep_program(_base(), [{"name": "n", "type": "number", "value": 1, "max": 5}, {"name": "t", "type": "string", "value": "a"}])
    for name, value in (("n", "text"), ("n", float("inf")), ("n", 9), ("n", True), ("t", 3), ("t", "x" * 201)):
        session.set_value("v1", name, value)
    assert [item["value"] for item in session.inputs["v1"]] == [1, "a"]
    session.set_value("v1", "n", 4)
    assert session.inputs["v1"][0]["value"] == 4
    assert keep_values([{"name": "n", "type": "number", "value": 1}], [{"name": "n", "type": "number", "value": float("nan")}])[0]["value"] == 1


def test_a_value_set_while_a_version_is_built_reaches_it_and_a_changed_screen_fails_it(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio
    from dataclasses import replace

    from littlepress_playground.aegis_live.session import Session, TurnContext

    generation = _fake_checker(tmp_path, monkeypatch, "fresh")
    generator = generation.Generator(_settings(), guide="g")
    session = Session(id="s")
    session.keep_program(_base(), [{"name": "n", "type": "number", "value": 1}])
    newer: list[object] = []

    async def generate(profile: object, job_id: str, *_: object, **kwargs: object) -> tuple:  # type: ignore[type-arg]
        session.set_value("v1", "n", 7)  # set on the old version during the check
        if newer:
            session.keep_program(replace(_base(), job_id="other", seq=99), [])
        inputs = [{"name": "n", "type": "number", "value": 1, "description": ""}]
        return replace(_base(), job_id=job_id, host_meta=generation.host_meta(inputs)), {"title": "T", "changes": ["c"]}, inputs

    async def ready() -> None:
        return None

    monkeypatch.setattr(generator, "_generate", generate)
    monkeypatch.setattr(generation, "checker_problem", lambda: ready())
    ctx = TurnContext(session=session, _start_ui=generator.start)

    async def change(base: str) -> None:
        await generator.start(ctx, "change", "", base=base)
        await asyncio.gather(*generator._tasks)

    asyncio.run(change("v1"))
    done = [e for e in session._backlog if e.get("status") == "ready"][-1]
    assert done["inputs"][0]["value"] == 7
    assert session.artifacts[done["job_id"]].host_meta["state"]["inputs"]["n"] == 7  # type: ignore[index]

    newer.append(True)  # this time another screen becomes the one on display meanwhile
    asyncio.run(change(done["job_id"]))
    failed = [e for e in session._backlog if e.get("status") == "failed"][-1]
    assert "changed while this version was being built" in failed["reason"]


def test_the_thinking_chosen_for_a_session_is_sent_as_reasoning_effort(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import ChatModel, Settings

    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")
    bodies: list[dict] = []  # type: ignore[type-arg]

    class Answer:
        status_code = 200

        def json(self) -> dict:  # type: ignore[type-arg]
            return {"choices": [{"message": {"content": "```json\n{}\n```\n```jsx\nfunction App(){}\n```"}, "finish_reason": "stop"}]}

    class Client:
        def __init__(self, **_: object) -> None: ...
        async def __aenter__(self) -> "Client": return self
        async def __aexit__(self, *_: object) -> None: ...
        async def post(self, *_: object, json: dict, **__: object) -> Answer:  # type: ignore[type-arg]
            bodies.append(json)
            return Answer()

    monkeypatch.setattr(generation.httpx, "AsyncClient", Client)  # type: ignore[attr-defined]
    model = ChatModel(base_url="http://model.test", api_key="", model="m", extra_body={"reasoning_effort": "high"})
    asyncio.run(generator._call(model, "p", "s", 100, None, "none"))
    asyncio.run(generator._call(model, "p", "s", 100))
    assert [body["reasoning_effort"] for body in bodies] == ["none", "high"]  # the endpoint's own setting without a choice


def test_the_scene_guide_takes_the_place_of_the_3d_section() -> None:
    from littlepress_playground.aegis_live import generation

    guide = "# Guide\n\n## Drawing\n\nd\n\n## 3D\n\nold\n\n### Shapes\n\nold\n\n## Limits\n\nl\n"
    assert generation.with_section(guide, "## 3D\n\nnew\n\n### Kit\n\nk\n") == "# Guide\n\n## Drawing\n\nd\n\n## 3D\n\nnew\n\n### Kit\n\nk\n\n## Limits\n\nl\n"
    assert generation.with_section("a\n\n## 3D\n\nold\n", "## 3D\n\nnew\n") == "a\n\n## 3D\n\nnew\n"
    for section in ("## Sound\n\ns\n", "3D\n\nnew\n"):
        with pytest.raises(ValueError):
            generation.with_section(guide, section)
    # The real guides fit each other: everything but the 3D components stays.
    generator = generation.Generator(_settings())
    assert generator.system is not None and generator.scene_system is not None
    assert "<Scene3D" in generator.system and "createStage" not in generator.system
    assert "createStage" in generator.scene_system and "<Scene3D" not in generator.scene_system
    assert "\n## Talking to the app\n" in generator.scene_system and "\n## In this conversation\n" in generator.scene_system


def _session_with_a_scene_generator(monkeypatch, *, scene_guide: "Path | None" = None):  # type: ignore[no-untyped-def]
    """A generator whose model and checker are recorded, and a session with room for its events."""
    from dataclasses import replace

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import ChatModel
    from littlepress_playground.aegis_live.session import Session

    if scene_guide is not None:
        monkeypatch.setattr(generation, "SCENE_GUIDE_PATH", scene_guide)
    settings = replace(_settings(), primary=ChatModel(base_url="http://model.invalid", api_key="", model="m"))
    generator = generation.Generator(settings, guide="G\n\n## 3D\n\ncomponents\n")
    seen: dict[str, list[object]] = {"scenes": [], "rules": [], "checks": []}

    async def call(chat: object, prompt: str, system: str, *_: object) -> generation.Draft:
        seen["scenes"].append("createStage" in system)
        seen["rules"].append("drawn with three.js" in generator.scene_rule and generator.scene_rule in prompt)
        spec = {"title": "T", "changes": ["x"], "inputs": {"n": {"type": "number", "value": 1}}}
        return generation.Draft(spec=spec, source="function App(){}", model="m", model_ms=1, output_tokens=1)

    async def check(source: str, inputs: object, scene_scripts: bool = False) -> dict[str, object]:
        seen["checks"].append(scene_scripts)
        return {"status": "ok", "compiled": "c", "diagnostics": [], **({"sceneScripts": True} if scene_scripts else {})}

    monkeypatch.setattr(generator, "_call", call)
    monkeypatch.setattr(generator, "_check", check)
    return generator, Session(id="s"), seen


def test_a_screen_draws_with_threejs_only_when_the_page_asks_and_keeps_doing_so(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.session import TurnContext

    generator, session, seen = _session_with_a_scene_generator(monkeypatch)
    ctx = TurnContext(session=session, _start_ui=generator.start)

    async def build(base: str | None = None) -> str:
        job: str = await generator.start(ctx, "a pump station", "", base=base)
        await asyncio.gather(*list(generator._tasks))
        return job

    async def go() -> list[str]:
        plain = await build()
        session.scene_scripts = True
        scene = await build()
        session.scene_scripts = False  # turned off again: a change to the scene still knows three.js
        return [plain, scene, await build(base=scene)]

    jobs = asyncio.run(go())
    assert [session.artifacts[job].scene_scripts for job in jobs] == [False, True, True]
    # A change starts from a program that already shows how it draws.
    assert seen == {"scenes": [False, True, True], "rules": [False, True, False], "checks": [False, True, True]}


def test_a_change_to_a_screen_with_3d_components_keeps_their_guide(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio
    from dataclasses import replace

    from littlepress_playground.aegis_live.session import TurnContext

    generator, session, seen = _session_with_a_scene_generator(monkeypatch)
    ctx = TurnContext(session=session, _start_ui=generator.start)

    async def go(source: str) -> None:
        session.scene_scripts = False
        job = await generator.start(ctx, "a warehouse", "")
        await asyncio.gather(*list(generator._tasks))
        session.artifacts[job] = replace(session.artifacts[job], source=source)
        session.scene_scripts = True
        await generator.start(ctx, "make it blue", "", base=job)
        await asyncio.gather(*list(generator._tasks))

    asyncio.run(go("function App(){ return <Scene3D />; }"))
    assert seen["scenes"] == [False, False]
    asyncio.run(go("function App(){ return <Card />; }"))  # a flat screen may get a three.js scene
    assert seen["scenes"] == [False, False, False, True]


def test_a_server_without_the_scene_guide_says_so_instead_of_writing_another_kind_of_screen(monkeypatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live.session import TurnContext

    generator, session, seen = _session_with_a_scene_generator(monkeypatch, scene_guide=tmp_path / "missing.md")
    assert generator.system is not None  # other screens still work
    session.scene_scripts = True
    with pytest.raises(GenerationError, match="three.js scenes are not available"):
        asyncio.run(generator.start(TurnContext(session=session, _start_ui=generator.start), "a pump station", ""))
    assert seen["scenes"] == [] and generator._jobs == {}


def test_the_checker_is_told_when_scene_scripts_are_allowed(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    import asyncio

    from littlepress_playground.aegis_live import generation

    commands: list[tuple[str, ...]] = []

    async def spawn(*argv: str, **_: object) -> object:
        commands.append(argv)
        raise PermissionError

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    generator = generation.Generator(_settings(), guide="g")
    asyncio.run(generator._check("x", []))
    asyncio.run(generator._check("x", [], scene_scripts=True))
    assert ["--scene-scripts" in argv for argv in commands] == [False, True]


def test_edits_that_do_not_apply_are_told_apart_from_a_model_that_failed(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    """`_generate` writes the program whole after an EditError, so `_write` must hand it on as one."""
    import asyncio

    from littlepress_playground.aegis_live import generation

    generator, _, _ = _session_with_a_scene_generator(monkeypatch)
    calls: list[str] = []

    def answers(error: Exception):  # type: ignore[no-untyped-def]
        async def call(model: object, *_: object) -> generation.Draft:
            calls.append("call")
            raise error
        return call

    monkeypatch.setattr(generator, "_call", answers(generation.EditError("edit 1 matches no place in the program")))
    with pytest.raises(generation.EditError, match="matches no place"):
        asyncio.run(generator._write("p"))
    monkeypatch.setattr(generator, "_call", answers(GenerationError("the model service answered HTTP 500")))
    with pytest.raises(GenerationError, match="m: the model service answered HTTP 500"):
        asyncio.run(generator._write("p"))
    assert len(calls) == 2


SCENE_WARNING = {"severity": "warning", "phase": "scene", "code": "SCENE_PASS_THROUGH", "message": "Moving shapes pass through still shapes."}


def test_scene_problems_reads_only_scene_warnings(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    from littlepress_playground.aegis_live import generation

    check = {"diagnostics": [SCENE_WARNING, {"severity": "warning", "phase": "run", "code": "UNSUPPORTED", "message": "Unsupported tag: x."}, "noise"]}
    assert generation.scene_problems(check) == ["Moving shapes pass through still shapes."]
    monkeypatch.setattr(generation, "SCENE_FEEDBACK", False)
    assert generation.scene_problems(check) == []


def test_a_3d_request_drawn_without_scene3d_is_sent_back(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    from littlepress_playground.aegis_live import generation

    flat = "function App() { const ref = useRef(null); return <canvas ref={ref} width={720} height={560} />; }"
    scene = "function App() { return <Scene3D height={360}><Box /></Scene3D>; }"
    for request in ("做一个仓库的 3D 数字孪生", "A 3d model of the solar system", "画一个三维地形", "a three-dimensional chart"):
        assert len(generation.flat_scene_problems(request, flat)) == 1, request
        assert generation.flat_scene_problems(request, scene) == []
    for request in ("A 2D platform game", "Show 30d of sales", "A list of 3DS games", "3D 打印机的进度面板", "A 3D printing cost calculator",
                    "不要3D了，改成平面图", "Show the plan without a 3D view", "a non-3D chart"):
        assert generation.flat_scene_problems(request, flat) == [], request
    assert len(generation.flat_scene_problems("A 3D model of a 3D printer, no 2D plan", flat)) == 1
    monkeypatch.setattr(generation, "SCENE_FEEDBACK", False)
    assert generation.flat_scene_problems("做一个 3D 场景", flat) == []


NO_ANSWER = "(the model does not answer)"


def _polish(monkeypatch, *rewrites: str, draft: str = "", request: str = "a yard") -> tuple[Any, list[str], list[dict[str, Any]]]:  # type: ignore[no-untyped-def]
    """Generate once: a working `draft` (by default a 3D scene the checker warns about), then each of
    `rewrites` as a polish."""
    import asyncio

    from littlepress_playground.aegis_live import generation
    from littlepress_playground.aegis_live.config import Settings
    from littlepress_playground.aegis_live.profiles import DEFAULT_ID, load_profiles

    settings = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                        openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")
    generator = generation.Generator(settings, guide="g")
    spec = {"title": "Yard", "usage": ["Watch"], "inputs": {"speed": {"type": "number", "value": 1, "min": 0, "max": 3, "description": "Speed"}}}
    answers = [draft or "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Box /></Scene3D>; }", *rewrites]
    prompts: list[str] = []

    async def write(prompt: str, *args: object, **kwargs: object) -> Any:
        prompts.append(prompt)
        source = answers.pop(0)
        if source == NO_ANSWER:
            raise generation.GenerationError("m: timed out")
        return generation.Draft(spec=dict(spec), source=source, model="m", model_ms=1, output_tokens=1)

    async def check(source: str, inputs: object, scene_scripts: bool = False) -> dict[str, Any]:
        warned = "<Scene3D" in source and "clear" not in source
        return {"status": "ok", "compiled": f"compiled:{source}", "diagnostics": [SCENE_WARNING] if warned else [],
                "unsupported": [{"what": "tag:style", "count": 1}] if "<style>" in source else []}

    monkeypatch.setattr(generator, "_write", write)
    monkeypatch.setattr(generator, "_check", check)
    timing = generation.Timing()
    artifact, _spec, _inputs = asyncio.run(generator._generate(load_profiles()[DEFAULT_ID], "job", request, "", timing))
    return artifact, prompts, timing.steps


def test_scene_warnings_reach_the_polish_rewrite(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    mended = "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Box name=\"clear\" /></Scene3D>; }"
    artifact, prompts, steps = _polish(monkeypatch, mended)
    assert len(prompts) == 2 and "Moving shapes pass through still shapes." in prompts[1]
    assert "change nothing else" in prompts[1]
    assert artifact.source == mended


def test_a_polish_that_drops_the_3d_scene_is_discarded(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    flat = "function App() { const { speed } = useHostState(); return <div>clear</div>; }"
    artifact, prompts, steps = _polish(monkeypatch, flat)
    assert len(prompts) == 2
    assert "<Scene3D" in artifact.source  # the draft is kept
    assert any(step["step"] == "polish_dropped" for step in steps)


def test_a_polish_that_does_not_arrive_keeps_the_working_program(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    artifact, prompts, steps = _polish(monkeypatch, NO_ANSWER)
    assert len(prompts) == 2 and "<Box />" in artifact.source
    assert next(step for step in steps if step["step"] == "polish_failed")["reason"] == "m: timed out"
    # The same when the second round, for a scene the first rewrite built, gets no answer.
    flat = "function App() { const { speed } = useHostState(); return <canvas width={360} height={360} />; }"
    built = "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Box /></Scene3D>; }"
    artifact, prompts, _ = _polish(monkeypatch, built, NO_ANSWER, draft=flat, request="a 3D yard")
    assert len(prompts) == 3 and artifact.source == built


def test_a_polish_that_would_show_code_as_text_is_discarded(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    styled = "function App() { const { speed } = useHostState(); return <div><style>p{}</style><Scene3D name=\"clear\" /></div>; }"
    artifact, prompts, _ = _polish(monkeypatch, styled)
    assert len(prompts) == 2 and "<style>" not in artifact.source


def test_a_flat_drawing_made_3d_gets_its_new_scene_warnings_once(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    flat = "function App() { const { speed } = useHostState(); return <canvas width={360} height={360} />; }"
    warned = "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Box /></Scene3D>; }"
    mended = "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Box name=\"clear\" /></Scene3D>; }"
    artifact, prompts, steps = _polish(monkeypatch, warned, mended, draft=flat, request="a 3D yard")
    assert len(prompts) == 3
    assert "draws no `Scene3D`" in prompts[1] and "Moving shapes pass through still shapes." in prompts[2]
    assert artifact.source == mended
    assert [step["step"] for step in steps].count("scene_again") == 1


def test_scene_warnings_the_first_program_had_get_one_round(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    still = "function App() { const { speed } = useHostState(); return <Scene3D height={360}><Sphere /></Scene3D>; }"
    artifact, prompts, steps = _polish(monkeypatch, still)
    assert len(prompts) == 2 and artifact.source == still
    assert not any(step["step"] == "scene_again" for step in steps)
