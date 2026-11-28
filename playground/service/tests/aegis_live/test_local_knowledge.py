from __future__ import annotations

from fastapi.testclient import TestClient

from littlepress_playground.aegis_live.router import create_standalone_app as create_app
from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.local_knowledge import as_text, paragraphs, search

SETTINGS = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                    openai_realtime_model="m", gemini_live_model="m", voice_name_openai="v", voice_name_gemini="v")

DOC = """社区助老热线：每天 8:00 到 20:00，电话 6200-1234。

手机设置上门帮忙：每周三下午在社区活动中心，志愿者帮老人调字体、铃声和微信。

Pharmacy delivery: order before 3 pm for same-day delivery to Block 12."""


def test_search_finds_the_related_paragraph_in_either_language() -> None:
    assert len(paragraphs(DOC)) == 3
    found = search(DOC, "有没有人能上门帮我调手机铃声？")
    assert found and found[0].number == 2
    assert search(DOC, "When is pharmacy delivery?")[0].number == 3
    assert search(DOC, "") == []
    assert "paragraph 2" in as_text(found)


def test_knowledge_and_sources_endpoints() -> None:
    client = TestClient(create_app(settings=SETTINGS))
    session = client.post("/api/session", json={"profile": "default", "local": True}).json()["session"]
    assert client.post("/api/session/knowledge", json={"session": session, "text": DOC}).json()["paragraphs"] == 3
    assert client.get(f"/api/session/knowledge?session={session}").json()["text"] == DOC
    assert client.post("/api/session/sources", json={"session": session, "local": False, "web": False}).json() == {"session": session, "local": False, "web": False}
