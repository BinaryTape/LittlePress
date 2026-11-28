"""POST /v1/answers/compile: the Host's Markdown answer in, a whole-answer surface out."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
from pathlib import Path
import shutil
import sys
import threading
from typing import Any, cast

import httpx

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from littlepress_api.answer import routes as route
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation import authoring_guide, compile_answer_artifact

TOKEN = "lp_test_answers_token_0001"


def _app() -> FastAPI:
    settings = Settings(token=TOKEN)
    return create_app(settings)


def _client() -> TestClient:
    return TestClient(_app())


def _body(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 2,
        "answer": "## Three repayment options\n\nLoan **$800,000**, see [repayment rules](https://example.com/rules).", "done": True,
        "locale": "en",
    }
    body.update(changes)
    return body


AUTH = {"Authorization": f"Bearer {TOKEN}"}


def test_compiling_needs_a_credential() -> None:
    with _client() as client:
        assert client.post("/v1/answers/compile", json=_body()).status_code == 401


def test_the_authoring_guide_is_the_compilers_own_and_needs_a_credential() -> None:
    with _client() as client:
        assert client.get("/v1/answers/authoring-guide").status_code == 401
        first = client.get("/v1/answers/authoring-guide", headers=AUTH)
        again = client.get("/v1/answers/authoring-guide", headers=AUTH)
    assert first.status_code == 200, first.text
    body = first.json()
    assert set(body) == {"format", "guide", "sha256"} and body["format"] == "lp-mdx"
    assert body["guide"] == authoring_guide() and again.json() == body
    assert body["sha256"] == hashlib.sha256(body["guide"].encode("utf-8")).hexdigest()


def test_a_finished_answer_comes_back_as_a_surface_artifact() -> None:
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(), headers=AUTH)
    assert response.status_code == 200, response.text
    artifact = response.json()
    assert artifact["surface_id"] == "ans_1" and artifact["revision"] == 2
    assert artifact["run_id"].startswith("compile.")
    create = artifact["messages"][0]["createSurface"]
    assert create["dataModel"]["runtimeState"]["answerState"] == "done"
    kinds = {component["component"] for component in create["components"]}
    assert {"LPRichText_Default", "LPStack_Default"} <= kinds


def test_the_same_request_compiles_to_the_same_artifact() -> None:
    with _client() as client:
        first = client.post("/v1/answers/compile", json=_body(), headers=AUTH).json()
        second = client.post("/v1/answers/compile", json=_body(), headers=AUTH).json()
    assert first == second


def test_contract_and_budget_refusals_name_their_reason() -> None:
    with _client() as client:
        extra = client.post("/v1/answers/compile", json=_body(extra=1), headers=AUTH)
        too_long = client.post("/v1/answers/compile", json=_body(answer="字" * 70_000), headers=AUTH)
    assert extra.status_code == 422
    assert too_long.status_code == 422
    assert too_long.json()["error"]["details"][0]["code"] == "answer_size"


def test_a_widget_that_fails_the_catalog_is_refused_as_input_not_a_fault() -> None:
    root = Path(__file__).resolve().parents[3]
    widget = json.loads((root / "ui-foundation/surface/contracts/fixtures/renderer/action-payload.json").read_text())["bundle"]
    base = json.loads((root / "ui-foundation/surface/contracts/catalog/base-catalog.json").read_text())
    wire = {c["name"]: c["wire_name"] for c in base["components"]}
    components = widget["messages"][0]["createSurface"]["components"]
    for component in components:
        component["component"] = wire.get(component["component"], component["component"])
    with _client() as client:
        valid = client.post("/v1/answers/compile", json=_body(widget=widget), headers=AUTH)
        del next(c for c in components if c["component"] == "LPButton_Default")["label"]
        broken = client.post("/v1/answers/compile", json=_body(widget=widget), headers=AUTH)
    assert valid.status_code == 200
    assert broken.status_code == 422
    detail = broken.json()["error"]["details"][0]
    assert detail["code"] == "invalid_widget"
    assert detail["path"].startswith("/widget/messages/0/createSurface/components/")
    assert "missing required 'label'" in detail["message"]
    assert broken.json()["error"]["retryable"] is False


def test_an_invalid_widget_is_described_without_its_own_values() -> None:
    root = Path(__file__).resolve().parents[3]
    widget = json.loads((root / "ui-foundation/surface/contracts/fixtures/renderer/action-payload.json").read_text())["bundle"]
    base = json.loads((root / "ui-foundation/surface/contracts/catalog/base-catalog.json").read_text())
    wire = {c["name"]: c["wire_name"] for c in base["components"]}
    created = widget["messages"][0]["createSurface"]
    for component in created["components"]:
        component["component"] = wire.get(component["component"], component["component"])
    marker = "private-customer-note-481"
    # Customer data first, where a schema message that quotes the whole object would show it.
    widget["messages"][0]["createSurface"] = {
        "dataModel": {"data": {"note": marker, **created.get("dataModel", {}).get("data", {})}},
        **{key: value for key, value in created.items() if key != "dataModel"},
    }
    del next(c for c in created["components"] if c["component"] == "LPButton_Default")["label"]
    with _client() as client:
        broken = client.post("/v1/answers/compile", json=_body(widget=widget), headers=AUTH)
    assert broken.status_code == 422
    assert marker not in broken.text


def test_compiling_does_not_hold_the_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """While one answer compiles, another request on the same process still runs."""
    body = {
        "contract_version": "1.0", "request_id": "loop_1", "surface_id": "loop_answer",
        "revision": 1, "answer": "A short answer.", "done": True, "locale": "en-US",
    }
    artifact = compile_answer_artifact(AnswerCompileRequest.model_validate(body))
    app = _app()

    async def scenario() -> None:
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        other_done = threading.Event()
        progressed: list[bool] = []

        def slow_compile(_request: AnswerCompileRequest) -> dict[str, object]:
            loop.call_soon_threadsafe(started.set)
            # A bounded wait for the other request, not a timing threshold.
            progressed.append(other_done.wait(timeout=1.0))
            return artifact

        monkeypatch.setattr(route, "compile_answer_artifact", slow_compile)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=cast(Any, app)), base_url="http://loop.test") as client:
            async def other() -> None:
                await started.wait()
                assert (await client.get("/health")).status_code == 200
                other_done.set()

            compiled, _ = await asyncio.gather(
                client.post("/v1/answers/compile", json=body, headers=AUTH), other()
            )
        assert compiled.status_code == 200
        assert progressed == [True]

    asyncio.run(scenario())


ACTION = {
    "name": "confirm_order", "risk": "low", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["id"],
                       "properties": {"id": {"type": "string"}}},
}
LPMDX = """Pick a plan.

<card padding="md">
  <title>Plan A</title>
  <text>From <bold>$5</bold> a month.</text>
  <badge color="success">Popular</badge>
  <button action="confirm_order" payload='{"id": "A"}'>Choose A</button>
</card>

<image src="https://example.com/a.png" alt="Plan A chart"/>
"""


def _components(response: httpx.Response) -> dict[str, dict[str, Any]]:
    create = response.json()["messages"][0]["createSurface"]
    return {component["id"]: component for component in create["components"]}


def test_without_a_format_the_answer_is_markdown_and_tags_stay_literal() -> None:
    answer = "<card>\n<text>Hi</text>\n</card>"
    with _client() as client:
        default = client.post("/v1/answers/compile", json=_body(answer=answer), headers=AUTH)
        explicit = client.post("/v1/answers/compile", json=_body(answer=answer, format="markdown"), headers=AUTH)
    assert default.status_code == 200 and default.json() == explicit.json()
    assert default.json()["authoring"]["id"] == "littlepress.answer-markdown"
    assert "diagnostics" not in default.json()
    text = "".join(span["text"] for span in _components(default)["b1"]["content"])
    assert text == "<card> <text>Hi</text> </card>"


def test_an_lp_mdx_answer_draws_its_tags_and_its_declared_button() -> None:
    body = _body(answer=LPMDX, format="lp-mdx", actions=[ACTION], data={"plan": {"chart": "https://example.com/a.png"}})
    with _client() as client:
        done = client.post("/v1/answers/compile", json=body, headers=AUTH)
        streaming = client.post("/v1/answers/compile", json={**body, "done": False, "revision": 1}, headers=AUTH)
    assert done.status_code == 200, done.text
    assert done.json()["authoring"]["id"] == "littlepress.answer-lp-mdx"
    assert "diagnostics" not in done.json()
    components = _components(done)
    assert [components[child]["component"] for child in components["b2"]["children"]] == [
        "LPRichText_Default", "LPRichText_Default", "LPChip_Default", "LPButton_Default"]
    button = components["b2.u1"]
    assert button["tapAction"]["event"]["name"] == "confirm_order"
    assert button["tapAction"]["event"]["context"]["id"] == "A"
    assert components["b3"]["source"] == {"path": "/answer/images/b3"}
    assert done.json()["messages"][0]["createSurface"]["dataModel"]["answer"] == {
        "images": {"b3": "https://example.com/a.png"}}
    # While the answer streams the button is already there, and answerState says "streaming":
    # every renderer ignores taps until it says "done".
    assert _components(streaming)["b2.u1"] == button
    assert streaming.json()["messages"][0]["createSurface"]["dataModel"]["runtimeState"] == {
        "answerState": "streaming"}


def test_lp_mdx_fallbacks_come_back_as_diagnostics_not_errors() -> None:
    answer = ("<button action=\"refund\">Refund</button>\n\n"
              "<button action=\"confirm_order\" payload='{\"id\": 7}'>Go</button>\n\n"
              "<marquee>Old tag</marquee>\n\n<card>\n<text>Open")
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx", actions=[ACTION]),
                               headers=AUTH)
    assert response.status_code == 200, response.text
    codes = [diagnostic["code"] for diagnostic in response.json()["diagnostics"]]
    assert codes == ["undeclared_action", "invalid_payload", "unknown_tag", "unclosed_tag", "unclosed_tag"]
    words = ["".join(span["text"] for span in c["content"]) for c in _components(response).values() if "content" in c]
    assert words == ["Refund", "Go", "Old tag", "Open"]


def test_action_declarations_are_checked_with_the_request() -> None:
    open_schema = {**ACTION, "payload_schema": {"type": "object", "properties": {}}}
    with _client() as client:
        duplicate = client.post("/v1/answers/compile", json=_body(format="lp-mdx", actions=[ACTION, ACTION]),
                                headers=AUTH)
        not_closed = client.post("/v1/answers/compile", json=_body(format="lp-mdx", actions=[open_schema]),
                                 headers=AUTH)
        unknown_format = client.post("/v1/answers/compile", json=_body(format="mdx"), headers=AUTH)
        not_an_object = client.post("/v1/answers/compile", json=_body(format="lp-mdx", data=[1]), headers=AUTH)
    for response in (duplicate, not_closed, unknown_format, not_an_object):
        assert response.status_code == 422


def test_lp_mdx_images_accept_literal_urls_and_data_pointers() -> None:
    with _client() as client:
        literal = client.post("/v1/answers/compile", json=_body(
            answer='<image src="http://example.com/a.png" alt="Plan chart"/>', format="lp-mdx"), headers=AUTH)
        bound = client.post("/v1/answers/compile", json=_body(
            answer='<image src="/rows/0/img" alt="Plan chart"/>', format="lp-mdx",
            data={"rows": [{"img": "http://example.com/a.png"}]}), headers=AUTH)
        missing = client.post("/v1/answers/compile", json=_body(
            answer='<image src="/rows/0/img" alt="Plan chart"/>', format="lp-mdx"), headers=AUTH)
    for response in (literal, bound):
        assert response.status_code == 200
        assert _components(response)["b1"]["component"] == "LPImage_Default"
        assert response.json()["messages"][0]["createSurface"]["dataModel"]["answer"]["images"] == {
            "b1": "http://example.com/a.png",
        }
    assert missing.status_code == 200
    assert [d["code"] for d in missing.json()["diagnostics"]] == ["image_source_not_allowed"]
    assert _components(missing)["b1"]["content"] == [{"text": "Plan chart"}]
    assert "answer" not in missing.json()["messages"][0]["createSurface"]["dataModel"]


def test_a_self_closing_tag_that_falls_back_keeps_its_label() -> None:
    answer = ('Before.\n\n<button action="missing" label="Choose a plan"/>\n\n'
              '<badge color="violet" label="Suggested"/>\n\n<badge color="violet" variant="hidden value"/>\n\nAfter.')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx", actions=[ACTION]),
                               headers=AUTH)
    assert response.status_code == 200, response.text
    words = ["".join(span["text"] for span in c["content"]) for c in _components(response).values() if "content" in c]
    assert words == ["Before.", "Choose a plan", "Suggested", "After."]
    assert [d["code"] for d in response.json()["diagnostics"]] == [
        "undeclared_action", "invalid_attribute", "invalid_attribute"]
    assert "hidden value" not in response.text
    # Each diagnostic names the attribute and rule, never the value the answer wrote.
    diagnostics = json.dumps(response.json()["diagnostics"])
    assert "(action)" in diagnostics and "missing" not in diagnostics and "violet" not in diagnostics
    assert "Choose a plan" not in diagnostics and "Suggested" not in diagnostics


BOOK = {
    "name": "book_table", "risk": "medium", "loading_behavior": "container", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["guests"],
                       "properties": {"guests": {"type": "integer"}, "time": {"type": "string"}}},
}
CONTROLS = """<checkbox bind="/data/todo/milk">Buy milk</checkbox>

<button toggle="/data/more">More</button>

<box visible="/data/more" padding="sm" background="muted">
  <text color="muted">Hidden until toggled.</text>
</box>

<form action="book_table">
  <slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>
  <select bind="/data/time" name="time" label="Time"><option value="18">18:00</option><option value="20">20:00</option></select>
  <button submit>Book</button>
</form>

<pie-chart data="/data/split" xAxis="name" series="share" title="Split"/>
"""
CONTROL_DATA = {"todo": {"milk": False}, "more": False, "guests": 2,
                "split": [{"name": "A", "share": 3}, {"name": "B", "share": 1}], "unused": {"secret": "kept out"}}


def test_lp_mdx_controls_bind_to_data_and_are_held_by_the_answer_state_while_streaming() -> None:
    body = _body(answer=CONTROLS, format="lp-mdx", actions=[BOOK], data=CONTROL_DATA)
    with _client() as client:
        done = client.post("/v1/answers/compile", json=body, headers=AUTH)
        streaming = client.post("/v1/answers/compile", json={**body, "done": False, "revision": 1}, headers=AUTH)
    assert done.status_code == 200, done.text
    assert streaming.status_code == 200, streaming.text
    assert "diagnostics" not in done.json()
    components = _components(done)
    assert [components[block]["component"] for block in ("b1", "b2", "b3", "b4", "b5")] == [
        "LPCheckbox_Default", "LPButton_Default", "LPStack_Default", "LPForm_Default", "InsightChart_PieChart"]
    assert components["b2"]["tapAction"] == {"functionCall": {"call": "toggleLocalFlag", "args": {"path": "/data/more"}}}
    assert components["b3"]["visible"] == {"path": "/data/more"}
    assert components["b4"]["submitLabel"] == "Book"
    context = components["b4"]["submitAction"]["event"]["context"]
    assert context["guests"] == {"path": "/data/guests"} and context["time"] == {"path": "/data/time"}
    model = done.json()["messages"][0]["createSurface"]["dataModel"]
    assert model["data"] == {"todo": {"milk": False}, "more": False, "guests": 2, "time": "",
                             "split": CONTROL_DATA["split"]}
    assert model["answer"] == {"options": {"b4.o1": [{"value": "18", "label": "18:00"},
                                                     {"value": "20", "label": "20:00"}]}}
    assert "kept out" not in done.text
    inert = ("LPCheckbox_Default", "LPSlider_Default", "LPSelect_Default", "LPForm_Default")
    assert all(c["disabled"] is False for c in components.values() if c["component"] in inert)
    # Sent as written while streaming too: the renderers hold controls while the answer streams.
    assert all(c["disabled"] is False for c in _components(streaming).values() if c["component"] in inert)
    assert streaming.json()["messages"][0]["createSurface"]["dataModel"]["runtimeState"] == {"answerState": "streaming"}


def test_lp_mdx_local_actions_reject_paths_outside_data_or_not_declared() -> None:
    answer = ('<button toggle="/runtimeState/answerState">A</button>\n\n<button toggle="/data/ghost">B</button>\n\n'
              '<button href="javascript:void%280%29">C</button>\n\n<card toggle="/data/more">\n<text>D</text>\n</card>\n\n'
              '<chart data="/data/ghost" title="E"/>\n\n<button href="tel:+12025550123">Call</button>')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx", data={"more": False}),
                               headers=AUTH)
    assert response.status_code == 200, response.text
    assert [d["code"] for d in response.json()["diagnostics"]] == [
        "invalid_path", "undeclared_path", "unsafe_link", "tap_not_allowed", "undeclared_path"]
    words = ["".join(span["text"] for span in c["content"]) for c in _components(response).values() if "content" in c]
    assert words == ["A", "B", "C", "D", "E"]
    call = next(c for c in _components(response).values() if c.get("label") == "Call")
    assert call["tapAction"]["functionCall"] == {"call": "openUrl", "args": {"url": "tel:+12025550123"}}
    diagnostics = json.dumps(response.json()["diagnostics"])
    assert "answerState" not in diagnostics and "ghost" not in diagnostics and "void" not in diagnostics
    assert "data" not in response.json()["messages"][0]["createSurface"]["dataModel"]


def test_lp_mdx_overlapping_binds_fall_back_and_a_disabled_submit_disables_the_form() -> None:
    answer = ('<input bind="/data/contact" label="Contact"/>\n\n<input bind="/data/contact/name" label="Name"/>\n\n'
              '<input bind="/data/code/x" label="Code"/>\n\n'
              '<form action="book_table">\n<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>\n'
              '<button submit disabled>Book</button>\n</form>')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", actions=[BOOK], data={"guests": 2, "code": "SECRET-1"}), headers=AUTH)
    assert response.status_code == 200, response.text
    assert [d["code"] for d in response.json()["diagnostics"]] == ["conflicting_path", "conflicting_path"]
    components = _components(response)
    assert components["b1"]["component"] == "LPInputField_Default"
    assert components["b2"]["content"] == [{"text": "Name"}] and components["b3"]["content"] == [{"text": "Code"}]
    assert components["b4"]["component"] == "LPForm_Default" and components["b4"]["disabled"] is True
    model = response.json()["messages"][0]["createSurface"]["dataModel"]["data"]
    assert model == {"contact": "", "guests": 2}
    assert "SECRET-1" not in response.text


def test_lp_mdx_a_hidden_submit_button_takes_its_form_and_fallen_back_fields_release_their_paths() -> None:
    answer = ('<form action="book_table" submitLabel="Book via form">\n'
              '<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>\n'
              '<button submit visible="false" disabled>Book</button>\n</form>\n\n'
              '<input bind="/data/contact" unknownAttr="x" label="Contact"/>\n\n'
              '<form action="undeclared">\n<input bind="/data/other" name="other" label="Other"/>\n'
              '<button submit>Go</button>\n</form>\n\n'
              '<input bind="/data/contact/name" label="Name"/>\n\n<input bind="/data/other/name" label="Other name"/>')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", actions=[BOOK], data={"guests": 2}), headers=AUTH)
        streaming = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", actions=[BOOK], data={"guests": 2}, done=False, revision=1), headers=AUTH)
    assert response.status_code == 200, response.text
    components = list(_components(response).values())
    assert not any(c["component"] == "LPForm_Default" for c in components), "no clickable form is left"
    fields = [c["valuePath"] for c in components if c["component"] == "LPInputField_Default"]
    assert fields == ["/data/contact/name", "/data/other/name"]
    codes = [d["code"] for d in response.json()["diagnostics"]]
    assert "conflicting_path" not in codes and codes.count("invalid_attribute") == 3
    model = response.json()["messages"][0]["createSurface"]["dataModel"]["data"]
    assert model == {"contact": {"name": ""}, "other": {"name": ""}}
    assert streaming.status_code == 200
    assert [c["valuePath"] for c in _components(streaming).values() if c["component"] == "LPInputField_Default"] == [
        "/data/contact/name", "/data/other/name"]


def test_lp_mdx_a_control_drawn_after_another_falls_back_declares_its_path_for_actions() -> None:
    answer = ('<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>\n\n'
              '<input bind="/data/ui" unknownAttr="x" label="UI"/>\n\n'
              '<checkbox bind="/data/ui/show" label="Show"/>\n\n'
              '<button set="/data/guest" value="Ada">Prefill</button>')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx", data={}), headers=AUTH)
    assert response.status_code == 200, response.text
    assert [d["code"] for d in response.json()["diagnostics"]] == ["invalid_attribute"]
    components = _components(response)
    assert components["b1"]["component"] == "LPInputField_Default"
    assert components["b4"]["tapAction"] == {"functionCall": {"call": "setValue",
                                                              "args": {"path": "/data/guest", "value": "Ada"}}}
    assert response.json()["messages"][0]["createSurface"]["dataModel"]["data"] == {"ui": {"show": False}, "guest": ""}


def test_lp_mdx_a_submit_button_missing_its_closing_tag_takes_the_form_along() -> None:
    form = ('<form action="book_table" submitLabel="Book via form">\n'
            '<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>\n')
    with _client() as client:
        misnested = client.post("/v1/answers/compile", json=_body(
            answer=form + '<button submit disabled>Book\n</form>', format="lp-mdx", actions=[BOOK],
            data={"guests": 2}), headers=AUTH)
        streaming = client.post("/v1/answers/compile", json=_body(
            answer=form + '<button submit disabled>Book\n</form>', format="lp-mdx", actions=[BOOK],
            data={"guests": 2}, done=False, revision=1), headers=AUTH)
        truncated = client.post("/v1/answers/compile", json=_body(
            answer=form + '<button submit disa', format="lp-mdx", actions=[BOOK], data={"guests": 2}), headers=AUTH)
    for response in (misnested, streaming, truncated):
        assert response.status_code == 200, response.text
        assert not any(c["component"] in ("LPForm_Default", "LPButton_Default") for c in _components(response).values())
    assert sorted(d["code"] for d in misnested.json()["diagnostics"]) == ["invalid_attribute", "misnested_tag"]
    assert sorted(d["code"] for d in truncated.json()["diagnostics"]) == ["truncated_tag", "unclosed_tag"]


def test_lp_mdx_an_invalid_control_changes_nothing_but_its_own_text() -> None:
    guest = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>'
    rest = ['<input bind="/data/guest/name" label="Name"/>', '<checkbox bind="/data/ui/show" label="Show"/>']
    with _client() as client:
        invalid = client.post("/v1/answers/compile", json=_body(answer="\n\n".join(
            [guest, '<input bind="/data/ui" unknownAttr="x" label="UI"/>', *rest]), format="lp-mdx", data={}), headers=AUTH)
        as_text = client.post("/v1/answers/compile", json=_body(answer="\n\n".join(
            [guest, "UI", *rest]), format="lp-mdx", data={}), headers=AUTH)
    assert invalid.status_code == as_text.status_code == 200
    first = invalid.json()["messages"][0]["createSurface"]
    second = as_text.json()["messages"][0]["createSurface"]
    assert first["components"] == second["components"] and first["dataModel"] == second["dataModel"]
    assert _components(invalid)["b1"]["component"] == "LPInputField_Default"
    assert first["dataModel"]["data"] == {"ui": {"show": False}, "guest": ""}


BOOK_GUEST = {
    "name": "book", "risk": "low", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["guest"],
                       "properties": {"guest": {"type": "string"}, "other": {"type": "string"}}},
}


@pytest.mark.parametrize("form", [
    # No submit button and no submitLabel.
    '<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n</form>',
    # A submitLabel, but the required field is missing.
    '<form action="book" submitLabel="Go">\n<input bind="/data/ui" name="other" label="UI"/>\n</form>',
])
def test_lp_mdx_a_form_that_falls_back_on_its_own_reserves_no_path(form: str) -> None:
    guest = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>'
    rest = ['<input bind="/data/guest/name" label="Name"/>', '<checkbox bind="/data/ui/show" label="Show"/>']
    with _client() as client:
        with_form = client.post("/v1/answers/compile", json=_body(answer="\n\n".join([guest, form, *rest]),
                                format="lp-mdx", actions=[BOOK_GUEST], data={}), headers=AUTH)
        as_text = client.post("/v1/answers/compile", json=_body(answer="\n\n".join([guest, "UI", *rest]),
                              format="lp-mdx", actions=[BOOK_GUEST], data={}), headers=AUTH)
    assert with_form.status_code == as_text.status_code == 200
    first = with_form.json()["messages"][0]["createSurface"]
    second = as_text.json()["messages"][0]["createSurface"]
    assert first["components"] == second["components"] and first["dataModel"] == second["dataModel"]
    assert _components(with_form)["b1"]["component"] == "LPInputField_Default"
    assert first["dataModel"]["data"] == {"ui": {"show": False}, "guest": ""}


def test_lp_mdx_a_withdrawn_form_leaves_nothing_behind_when_its_ids_are_reused() -> None:
    first = '<form action="book">\n<input name="unrelated" bind="/data/old" placeholder="Old"/>\n</form>'
    rest = ('<form action="book">\n<input name="guest" bind="/data/guest" label="Guest"/>\n<button submit>Book</button>\n</form>'
            '\n\n<button set="/data/old" value="Ada">Prefill</button>')
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=f"{first}\n\n{rest}", format="lp-mdx",
                               actions=[BOOK_GUEST], data={}), headers=AUTH)
        without = client.post("/v1/answers/compile", json=_body(answer=rest, format="lp-mdx",
                              actions=[BOOK_GUEST], data={}), headers=AUTH)
    assert response.status_code == without.status_code == 200
    create = response.json()["messages"][0]["createSurface"]
    assert create["components"] == without.json()["messages"][0]["createSurface"]["components"]
    assert create["dataModel"]["data"] == {"guest": ""}
    assert not any(c["component"] == "LPButton_Default" for c in create["components"])
    assert "undeclared_path" in [d["code"] for d in response.json()["diagnostics"]]


#: Stands in for `node generation/aegis-check/scripts/ui-check.mjs`: same arguments, output and exit codes.
#: A program containing INVALID is refused; any other passes.
_FAKE_CHECKER = '''
import json, sys
args = sys.argv[1:]
source = open(args[0], encoding="utf-8").read()
base = {"target": {"runtimeId": "aegis-quickjs-ui", "runtimeVersion": "2.0.0"}, "unsupported": []}
if "INVALID" in source:
    print(json.dumps({**base, "status": "invalid", "diagnostics": [{"severity": "error", "code": "PARSE_ERROR", "message": source}]}))
    sys.exit(1)
open(args[args.index("--out") + 1], "w", encoding="utf-8").write(";program(" + json.dumps(source) + ");")
print(json.dumps({**base, "status": "ok", "diagnostics": [],
                  "runtime": {"id": "aegis-quickjs-ui", "version": "2.0.0", "manifest_sha256": "%s"}}))
''' % ("b" * 64)

_SCRIPT_ANSWER = """A counter:

<script-block fallback="A button that counts taps." maxHeight="240">
function App() { const [n, setN] = useState(0); return <Button onClick={() => setN(n + 1)}>{n}</Button>; }
</script-block>

<svg viewBox="0 0 4 4"><title>A dot</title><circle cx="2" cy="2" r="1"/></svg>

<script-block fallback="A broken chart.">INVALID secret_source_42</script-block>
"""


def _fake_checker(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Point the API at a checker directory whose ui-check.mjs is the fake above, run by Python."""

    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts/ui-check.mjs").write_text(_FAKE_CHECKER, encoding="utf-8")
    monkeypatch.setenv("LITTLEPRESS_AEGIS_CHECK_DIR", str(tmp_path))
    monkeypatch.setenv("LITTLEPRESS_NODE", sys.executable)


def _aegis_blocks(artifact: dict[str, Any]) -> list[dict[str, Any]]:
    components = artifact["messages"][0]["createSurface"]["components"]
    return [component for component in components if component["component"] == "LPAegisBlock_Default"]


def test_lp_mdx_script_blocks_come_back_as_aegis_blocks_with_their_programs(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_checker(tmp_path, monkeypatch)
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=_SCRIPT_ANSWER, format="lp-mdx"), headers=AUTH)
    assert response.status_code == 200, response.text
    artifact = response.json()
    blocks = _aegis_blocks(artifact)
    assert [block["fallback"]["text"] for block in blocks] == ["A button that counts taps.", "A dot"]
    assert blocks[0]["maxHeight"] == 240 and blocks[0]["artifact"]["runtime"]["manifest_sha256"] == "b" * 64
    sources = [block["artifact"]["source"] for block in blocks]
    assert [{key: script[key] for key in sources[0]} for script in artifact["scripts"]] == sources
    for script in artifact["scripts"]:
        program = base64.b64decode(script["content_base64"])
        assert hashlib.sha256(program).hexdigest() == script["sha256"] and len(program) == script["size_bytes"]
    # The refused block is its fallback text, noted without its source or the checker's words.
    assert [diagnostic["code"] for diagnostic in artifact["diagnostics"]] == ["script_invalid"]
    assert "A broken chart." in json.dumps(artifact["messages"])
    assert "secret_source_42" not in json.dumps({key: artifact[key] for key in ("messages", "diagnostics")})


def test_lp_mdx_a_script_block_still_being_written_is_not_checked_or_shown(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_checker(tmp_path, monkeypatch)
    cut = _SCRIPT_ANSWER.index("</script-block>")
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(answer=_SCRIPT_ANSWER[:cut], format="lp-mdx", done=False),
                               headers=AUTH)
    artifact = response.json()
    assert response.status_code == 200 and _aegis_blocks(artifact) == [] and "scripts" not in artifact
    assert "function App" not in json.dumps(artifact)


def test_lp_mdx_without_a_checker_every_block_shows_its_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_AEGIS_CHECK_DIR", str(tmp_path))
    with _client() as client:
        artifact = client.post("/v1/answers/compile", json=_body(answer=_SCRIPT_ANSWER, format="lp-mdx"), headers=AUTH).json()
    assert _aegis_blocks(artifact) == [] and "scripts" not in artifact
    assert [diagnostic["code"] for diagnostic in artifact["diagnostics"]] == ["script_unavailable"] * 3


def test_a_markdown_answer_with_a_script_block_shows_it_as_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_checker(tmp_path, monkeypatch)
    with _client() as client:
        artifact = client.post("/v1/answers/compile", json=_body(answer=_SCRIPT_ANSWER), headers=AUTH).json()
    assert _aegis_blocks(artifact) == [] and "scripts" not in artifact and "diagnostics" not in artifact


_CHECK_DIR = Path(__file__).resolve().parents[3] / "generation/aegis-check"


@pytest.mark.skipif(shutil.which("node") is None or not (_CHECK_DIR / "dist/aegis-ui/index.js").is_file(),
                    reason="Node or the built Aegis checker (generation/aegis-check/dist) is missing")
def test_lp_mdx_script_blocks_are_checked_by_the_real_checker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_AEGIS_CHECK_DIR", str(_CHECK_DIR))
    answer = _SCRIPT_ANSWER.replace("INVALID secret_source_42", "function App() { return <div>{ }")
    with _client() as client:
        artifact = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx"), headers=AUTH).json()
    assert [block["fallback"]["text"] for block in _aegis_blocks(artifact)] == ["A button that counts taps.", "A dot"]
    assert len(artifact["scripts"]) == 2
    assert all(b"__lpMount" in base64.b64decode(script["content_base64"]) for script in artifact["scripts"])
    assert [diagnostic["code"] for diagnostic in artifact["diagnostics"]] == ["script_invalid"]


@pytest.mark.parametrize("inner", ['<circle cx="5 cy="5"/>', '<g data-x="</svg>"><rect/></g>',
                                   '<g data-x="x\n\n</svg>"><rect/></g>'])
def test_lp_mdx_an_svg_with_a_broken_or_odd_quote_falls_back_alone(
        inner: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_checker(tmp_path, monkeypatch)
    answer = f'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title>{inner}</svg>\n\nAfter.'
    with _client() as client:
        artifact = client.post("/v1/answers/compile", json=_body(answer=answer, format="lp-mdx"), headers=AUTH).json()
    components = artifact["messages"][0]["createSurface"]["components"]
    words = [span["text"] for component in components for span in component.get("content", [])]
    assert words == ["Before.", "Dot", "After."]
    assert _aegis_blocks(artifact) == [] and "scripts" not in artifact
    assert [diagnostic["code"] for diagnostic in artifact["diagnostics"]] == ["script_invalid"]


def test_lp_mdx_a_download_draws_only_for_a_path_the_host_exports() -> None:
    answer = ('<download data="/data/sales/rows" format="csv" filename="../sales.csv" label="Download CSV" '
              'columns="month,revenue"/>')
    data = {"sales": {"rows": [{"month": "Jan", "revenue": 120}], "note": "internal"}}
    with _client() as client:
        allowed = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", data=data, exports=["/data/sales/rows"]), headers=AUTH)
        readable_only = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", data=data), headers=AUTH)
        bad_export = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", data=data, exports=["/sales"]), headers=AUTH)
    assert allowed.status_code == 200, allowed.text
    [download] = [c for c in _components(allowed).values() if c["component"] == "LPDownload_Default"]
    assert download == {"id": download["id"], "component": "LPDownload_Default", "data": {"path": "/data/sales/rows"},
                        "format": "csv", "filename": "sales.csv", "label": "Download CSV",
                        "columns": ["month", "revenue"]}
    assert "diagnostics" not in allowed.json()
    assert readable_only.status_code == 200
    assert "LPDownload_Default" not in {c["component"] for c in _components(readable_only).values()}
    assert [d["code"] for d in readable_only.json()["diagnostics"]] == ["export_not_allowed"]
    # Diagnostics carry the code and the attribute, never what the data holds.
    assert "Jan" not in json.dumps(readable_only.json()["diagnostics"])
    assert bad_export.status_code == 422


def test_lp_mdx_a_download_of_keys_in_two_unicode_forms_is_refused() -> None:
    # "café" written with U+00E9 and with e + U+0301: two JSON keys Swift's Dictionary takes for one.
    rows = [{"count": 2, "café": "precomposed", "café": "decomposed"}]
    answer = '<download data="/data/sales" format="json" label="Download example" columns="count"/>'
    with _client() as client:
        response = client.post("/v1/answers/compile", json=_body(
            answer=answer, format="lp-mdx", data={"sales": rows}, exports=["/data/sales"]), headers=AUTH)
    assert response.status_code == 200, response.text
    assert "LPDownload_Default" not in {c["component"] for c in _components(response).values()}
    create = response.json()["messages"][0]["createSurface"]
    assert "sales" not in create["dataModel"].get("data", {})
    [diagnostic] = response.json()["diagnostics"]
    assert diagnostic["code"] == "invalid_download_data" and "(unicode-keys)" in diagnostic["message"]
    assert "precomposed" not in diagnostic["message"] and "caf" not in diagnostic["message"]
