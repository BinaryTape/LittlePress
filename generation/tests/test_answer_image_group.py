import json
from pathlib import Path

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation import compile_answer_artifact
from littlepress_generation.answer.streaming import compile_partial


FIXTURE = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures/renderer/answer-image-group.json"
PHOTOS = {"photos": ["https://media.example.test/first.jpg", "https://media.example.test/second.jpg"]}


def test_shared_image_group_fixture_matches_the_compiler() -> None:
    fixture = json.loads(FIXTURE.read_text())
    request = AnswerCompileRequest.model_validate(fixture["request"])
    assert compile_answer_artifact(request) == fixture["surface"]


@pytest.mark.parametrize("layout, group, preview", [
    ("grid", "LPGrid_Default", False),
    ("carousel", "LPPager_Default", True),
])
def test_groups_use_existing_image_components_and_apply_the_ratio(layout: str, group: str, preview: bool) -> None:
    source = (
        f'<image-group layout="{layout}" ratio="square">'
        '<image src="/photos/0" alt="First"/><image src="/photos/1" alt="Second" ratio="portrait"/>'
        '</image-group>'
    )
    result = compile_partial(source, final=True, format="lp-mdx", data=PHOTOS)
    assert result.diagnostics == []
    wrapper = result.components[result.top[0]]
    assert wrapper["component"] == group
    assert len(wrapper["children"]) == 2
    images = [result.components[child] for child in wrapper["children"]]
    assert [(image["component"], image["ratio"], image.get("preview", False)) for image in images] == [
        ("LPImage_Default", "square", preview), ("LPImage_Default", "portrait", preview)
    ]


def test_an_unresolved_pointer_falls_back_in_place_and_keeps_other_images() -> None:
    source = (
        '<image-group layout="carousel"><image src="/photos/18" alt="Unavailable"/>'
        '<image src="/photos/0" alt="Available" preview="false"/></image-group>'
    )
    result = compile_partial(source, final=True, format="lp-mdx", data=PHOTOS)
    assert [note["code"] for note in result.diagnostics] == ["image_source_not_allowed"]
    group = result.components[result.top[0]]
    missing, valid = [result.components[child] for child in group["children"]]
    assert missing["content"] == [{"text": "Unavailable"}]
    assert valid["component"] == "LPImage_Default" and "preview" not in valid
    assert list(result.data["answer"]["images"].values()) == PHOTOS["photos"][:1]


@pytest.mark.parametrize("children, diagnostic", [
    ("<text>Other block</text>", "misplaced_tag"),
    ('<image src="/photos/0" alt="Picture"/>' * 13, "too_large"),
])
def test_malformed_groups_preserve_surrounding_markdown(children: str, diagnostic: str) -> None:
    source = f"Before.\n\n<image-group>{children}</image-group>\n\nAfter."
    result = compile_partial(source, final=True, format="lp-mdx", data=PHOTOS)
    assert [note["code"] for note in result.diagnostics] == [diagnostic]
    blocks = [result.components[component]["content"][0]["text"] for component in result.top]
    assert blocks[0] == "Before." and blocks[-1] == "After."
    assert "answer" not in result.data
