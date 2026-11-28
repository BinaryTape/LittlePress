import json
from pathlib import Path

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer.mdx import LPMDX_COMPONENTS
from littlepress_generation.answer.streaming import compile_partial


FIXTURE = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/renderer/answer-video.json"


def test_video_fixture_matches_compiler_output() -> None:
    fixture = json.loads(FIXTURE.read_text())
    request = AnswerCompileRequest.model_validate(fixture["request"])
    assert compile_answer_artifact(request) == fixture["surface"]


def test_video_uses_host_values_and_normalizes_https_urls_without_mutating_host_data() -> None:
    clip = {"id": "clip.1", "title": "Train ride", "poster": "https://bücher.example/poster.png",
            "url": "https://bücher.example/video"}
    data = {"clip": clip, "unused": "not referenced"}
    result = compile_partial('<video data="/data/clip"/>', format="lp-mdx", final=True, data=data)
    frame = result.components[result.top[0]]
    assert frame["component"] == "LPMediaFrame_Default"
    assert frame["component"] in LPMDX_COMPONENTS
    assert frame["tapAction"]["event"]["context"]["id"] == {"path": "/data/clip/id"}
    assert result.data["data"] == {"clip": {**clip, "poster": "https://xn--bcher-kva.example/poster.png",
                                           "url": "https://xn--bcher-kva.example/video"}}
    assert data["clip"] is clip
    assert clip["poster"] == "https://bücher.example/poster.png"
    assert clip["url"] == "https://bücher.example/video"


def test_video_with_invalid_required_metadata_does_not_drop_surrounding_text() -> None:
    source = 'Before.\n\n<video data="/data/clip"/>\n\nAfter.'
    for clip in ({"id": "", "title": "Train ride"}, {"id": "clip.1", "title": "\u200b"}):
        result = compile_partial(source, final=True, format="lp-mdx", data={"clip": clip})
        assert [node["component"] for node in result.components.values()] == ["LPRichText_Default"] * 2
        assert result.diagnostics[0]["code"] == "invalid_video_data"


def test_video_retains_title_and_play_event_with_no_valid_optional_urls() -> None:
    clip = {"id": "clip.1", "title": "Train ride", "poster": "not-an-image",
            "url": "javascript:void%280%29"}
    result = compile_partial('<video data="/data/clip"/>', format="lp-mdx", final=True, data={"clip": clip})
    frame = result.components[result.top[0]]
    assert frame["title"] == {"path": "/data/clip/title"}
    assert frame["tapAction"]["event"]["name"] == "playVideo"
    assert [note["code"] for note in result.diagnostics] == ["invalid_video_data"] * 2
    assert result.data["data"]["clip"] == {"id": "clip.1", "title": "Train ride"}


@pytest.mark.parametrize("optional_urls", [{}, {"poster": None, "url": None}])
def test_video_allows_absent_optional_urls(optional_urls: dict[str, None]) -> None:
    clip = {"id": "clip.1", "title": "Train ride", **optional_urls}
    result = compile_partial('<video data="/data/clip"/>', format="lp-mdx", final=True, data={"clip": clip})
    frame = result.components[result.top[0]]
    assert frame["component"] == "LPMediaFrame_Default"
    assert frame["tapAction"]["event"]["name"] == "playVideo"
    assert result.diagnostics == []
