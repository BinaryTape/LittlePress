from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.profiles import load_profiles, ui_addendum, voice_addendum

SETTINGS = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")


def write(folder: Path, text: str, knowledge: str | None = None) -> None:
    folder.mkdir(parents=True)
    (folder / "profile.toml").write_text(text, encoding="utf-8")
    if knowledge is not None:
        (folder / "knowledge.md").write_text(knowledge, encoding="utf-8")


def test_load_profiles_reads_folders_and_skips_broken_ones(tmp_path: Path) -> None:
    write(tmp_path / "elder", 'name = "Elder"\nlarge = true\nstarters = ["hi"]\n[user]\nphone = "iPhone 13"\n[data]\nbill = 12\n[voice]\ninstructions = "slow"\n[ui]\ninstructions = "big text"\n', "# steps")
    write(tmp_path / "broken", 'name = ')
    write(tmp_path / "Bad_Name", 'name = "x"\n')
    found = load_profiles(tmp_path)
    assert sorted(found) == ["default", "elder"]
    elder = found["elder"]
    assert elder.summary() == {"id": "elder", "name": "Elder", "description": "", "starters": ["hi"], "large": True, "has_local": False}
    assert elder.knowledge == "" and elder.data == {"bill": 12}  # a stray knowledge.md is ignored
    assert "phone: iPhone 13" in voice_addendum(elder) and "slow" in voice_addendum(elder)
    assert "big text" in ui_addendum(elder) and "phone: iPhone 13" in ui_addendum(elder)


def test_repository_profiles_load() -> None:
    found = load_profiles()
    assert {"default", "elder-iphone", "elder-huawei"} <= set(found)
    assert found["elder-iphone"].large and "step" in found["elder-iphone"].ui


def test_session_binds_a_profile() -> None:
    client = TestClient(create_app(settings=SETTINGS))
    listed = client.get("/api/profiles").json()
    assert listed["default"] == "default"
    assert any(item["id"] == "elder-iphone" for item in listed["profiles"])
    created = client.post("/api/session", json={"profile": "elder-iphone"}).json()
    assert created["profile"] == "elder-iphone"
    assert client.post("/api/session", json={"profile": "nope"}).status_code == 404
    assert client.post("/api/session").json()["profile"] == "default"


def test_search_switch() -> None:
    client = TestClient(create_app(settings=SETTINGS))
    created = client.post("/api/session", json={"profile": "default", "search": False}).json()
    assert created["search"] is False
    assert client.post("/api/session/search", json={"session": created["session"], "search": True}).json()["search"] is True
    assert client.post("/api/session").json()["search"] is True


def test_profiles_localize_for_zh_and_preserve_chinese_local_knowledge_search() -> None:
    from littlepress_playground.aegis_live.session import Session, TurnContext

    client = TestClient(create_app(settings=SETTINGS))
    en_profiles = {item["id"]: item for item in client.get("/api/profiles").json()["profiles"]}
    zh_profiles = {item["id"]: item for item in client.get("/api/profiles?lang=zh").json()["profiles"]}
    assert en_profiles["elder-iphone"]["name"] == "Phone help · iPhone 13 (older user)"
    assert "Wang" in en_profiles["elder-iphone"]["description"]
    assert "王阿姨" in zh_profiles["elder-iphone"]["description"]
    assert any("silent" in s for s in en_profiles["elder-iphone"]["starters"])
    assert any("静音" in s for s in zh_profiles["elder-iphone"]["starters"])

    # Default session (en) loads English knowledge; zh session loads Chinese knowledge.
    en_session = client.post("/api/session", json={"profile": "elder-iphone"}).json()["session"]
    zh_session = client.post("/api/session", json={"profile": "elder-iphone", "language": "zh"}).json()["session"]
    en_doc = client.get(f"/api/session/knowledge?session={en_session}").json()["text"]
    zh_doc = client.get(f"/api/session/knowledge?session={zh_session}").json()["text"]
    assert "Senior Support Hotline" in en_doc
    assert "社区助老热线" in zh_doc

    # Even on an English-default session, Chinese questions match the paired Chinese local document.
    profile = load_profiles()["elder-iphone"]
    async def _noop(*_args: object, **_kwargs: object) -> str:
        return "j1"

    en_ctx = TurnContext(session=Session(id="s-en", profile=profile, local_text=profile.default_local_text("en")), _start_ui=_noop)
    zh_result = en_ctx.search_local("社区助老热线是多少？")
    assert "6200-1234" in zh_result and "社区助老热线" in zh_result
    en_result = en_ctx.search_local("What is the senior support hotline?")
    assert "6200-1234" in en_result and "Senior Support Hotline" in en_result

    # Once the user replaces session knowledge manually, built-in fallback is no longer used.
    en_ctx.session.local_text = "Only custom note."
    en_ctx.session.local_customized = True
    assert "Nothing related" in en_ctx.search_local("社区助老热线是多少？")
