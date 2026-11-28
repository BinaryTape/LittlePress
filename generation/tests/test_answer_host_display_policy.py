"""Shared compiler cases for the media and links a Host can handle."""

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation.json_pointer import resolve_pointer
from littlepress_generation import compile_answer_artifact

_FIXTURE = Path(__file__).parent / "fixtures/answer/host-display-policy.json"
_CASES = json.loads(_FIXTURE.read_text(encoding="utf-8"))["cases"]


def _link_spans(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, list):
        return [span for item in value for span in _link_spans(item)]
    if isinstance(value, dict):
        if "text" in value and isinstance(value["text"], str):
            return [value]
        return [span for item in value.values() for span in _link_spans(item)]
    return []


def _compile_artifact(answer: str, format: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0",
        "request_id": "req_host_display",
        "surface_id": "host_display",
        "revision": 1,
        "answer": answer,
        "data": data or {},
        "done": True,
        "locale": "en-US",
        "format": format,
    })
    return compile_answer_artifact(request)


@pytest.mark.parametrize(
    ("case", "format"),
    [pytest.param(case, name, id=f"{case['name']}-{name}") for case in _CASES for name in case["formats"]],
)
def test_compiles_images_and_link_actions(case: dict[str, Any], format: str) -> None:
    artifact = _compile_artifact(case["answer"], format, case.get("data"))
    surface = artifact["messages"][0]["createSurface"]
    components = surface["components"]
    images = {}
    for component in components:
        if component["component"] == "LPImage_Default":
            source = component["source"]
            images[component["alt"]] = (
                resolve_pointer(surface["dataModel"], source["path"]) if isinstance(source, dict) else source
            )
    assert images == case["images"]
    spans = _link_spans(components)
    links = {
        span["text"]: span["action"]["functionCall"]["args"]["url"]
        for span in spans if "action" in span
    }
    assert links == case["links"]
    plain_text = "".join(span["text"] for span in spans if "action" not in span)
    for text in case["plainText"]:
        assert text in plain_text
    assert [item["code"] for item in artifact.get("diagnostics", [])] == case["diagnostics"]


@pytest.mark.parametrize("format", ["markdown", "lp-mdx"])
@pytest.mark.parametrize("markup", ["See ![Raster image]({url}) here.", "| Maps |\n| --- |\n| ![Raster image]({url}) |"])
def test_large_inline_raster_image_preserves_its_link(format: str, markup: str) -> None:
    fixture = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/answer-sources-entities.json"
    cases = json.loads(fixture.read_text(encoding="utf-8"))["cases"]
    case = next(case for case in cases if case["name"] == "accepts a raster image data URL over 2048 characters")
    url = case["patch"]["entities"][0]["image_url"]
    assert len(url) > 2048
    artifact = _compile_artifact(markup.format(url=url), format)
    components = artifact["messages"][0]["createSurface"]["components"]
    image_label = next(span for span in _link_spans(components) if span["text"] == "Raster image")
    assert image_label["action"]["functionCall"]["args"] == {"url": url}
