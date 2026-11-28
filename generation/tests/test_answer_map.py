"""Compiler and authoring-guide tests for LP-MDX ``<map>`` (LPMap_Default)."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest

from littlepress_generation.answer.guide import authoring_guide
from littlepress_generation.answer.mdx import MAP, MAX_MAP_PLACES, compile_lpmdx


def _place(
    place_id: str = "p1",
    name: str = "Kyoto Station",
    lat: Any = 34.9858,
    lng: Any = 135.7588,
    **extra: Any,
) -> dict[str, Any]:
    return {"id": place_id, "name": name, "lat": lat, "lng": lng, **extra}


def _maps(compiled: Any) -> list[dict[str, Any]]:
    return [c for c in compiled.components.values() if c["component"] == MAP]


def test_map_compiles_valid_places_with_day_order_and_https_url() -> None:
    places = [
        _place(
            "p1",
            "Kyoto Station",
            34.9858,
            135.7588,
            address="Shimogyo Ward, Kyoto",
            day=1,
            order=1,
            url="https://example.com/kyoto-station",
        ),
        _place("p2", "Fushimi Inari", 34.9671, 135.7727, day=1, order=2),
        _place("p3", "Arashiyama", 35.0168, 135.6713, day="Day 2"),
    ]
    text = (
        "Here is your itinerary.\n\n"
        '<map data="/data/places" title="Kyoto stops" caption="Two-day walk"/>\n'
    )
    compiled = compile_lpmdx(text, final=True, data={"places": places, "unused": [1, 2, 3]})
    assert compiled.diagnostics == []
    maps = _maps(compiled)
    assert len(maps) == 1
    comp = maps[0]
    assert comp["places"] == {"path": "/data/places"}
    assert comp["title"] == "Kyoto stops"
    assert comp["caption"] == "Two-day walk"
    assert comp["connectRoute"] is True
    assert compiled.data == {"data": {"places": places}}
    # Never synthesizes URLs for places without one.
    assert "url" not in compiled.data["data"]["places"][1]
    assert "unused" not in compiled.data["data"]


def test_map_without_order_omits_connect_route() -> None:
    places = [_place("p1", "Cafe", 35.0, 135.7)]
    compiled = compile_lpmdx('<map data="/data/places"/>', final=True, data={"places": places})
    assert compiled.diagnostics == []
    maps = _maps(compiled)
    assert len(maps) == 1
    assert "connectRoute" not in maps[0]


def test_map_degrades_on_empty_list() -> None:
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Empty"/>', final=True, data={"places": []}
    )
    assert _maps(compiled) == []
    assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"]
    assert compiled.data == {}


def test_map_degrades_over_place_limit() -> None:
    places = [_place(f"p{i}", f"Stop {i}", 35.0, 135.0) for i in range(MAX_MAP_PLACES + 1)]
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Too many"/>', final=True, data={"places": places}
    )
    assert _maps(compiled) == []
    assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"]
    assert compiled.data == {}


def test_map_allows_exact_place_limit() -> None:
    places = [_place(f"p{i}", f"Stop {i}", 35.0, 135.0) for i in range(MAX_MAP_PLACES)]
    compiled = compile_lpmdx('<map data="/data/places"/>', final=True, data={"places": places})
    assert compiled.diagnostics == []
    assert len(_maps(compiled)) == 1


def test_map_degrades_on_duplicate_id() -> None:
    places = [
        _place("same-id", "First", 35.0, 135.7),
        _place("same-id", "Second", 35.1, 135.8),
    ]
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Dupes"/>', final=True, data={"places": places}
    )
    assert _maps(compiled) == []
    assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"]


@pytest.mark.parametrize(
    ("lat", "lng"),
    [
        (-90.0001, 0.0),
        (90.0001, 0.0),
        (0.0, -180.0001),
        (0.0, 180.0001),
        (math.nan, 135.0),
        (math.inf, 135.0),
        (-math.inf, 135.0),
        (35.0, math.nan),
        (True, 135.0),
        (35.0, False),
        ("35.0", 135.0),
    ],
)
def test_map_degrades_on_invalid_coordinates(lat: Any, lng: Any) -> None:
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Bad coords"/>',
        final=True,
        data={"places": [_place("p1", "Spot", lat, lng)]},
    )
    assert _maps(compiled) == []
    assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"]


@pytest.mark.parametrize(
    "bad_url",
    [
        "javascript:alert(1)",
        "https://user:pass@example.com/place",
        "https://example.com:abc/place",
        "https://example.com:65536/place",
        "https:///missing-host",
        "https://example.com/has space",
        "",
    ],
)
def test_map_keeps_place_with_an_invalid_optional_url(bad_url: str) -> None:
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Bad url"/>',
        final=True,
        data={"places": [_place("p1", "Spot", 35.0, 135.7, url=bad_url)]},
    )
    assert len(_maps(compiled)) == 1
    assert compiled.diagnostics == []
    assert compiled.data["data"]["places"] == [_place("p1", "Spot", 35.0, 135.7)]


def test_map_degrades_on_undeclared_path_or_unknown_place_field() -> None:
    undeclared = compile_lpmdx('<map data="/data/missing"/>', final=True, data={})
    assert _maps(undeclared) == []
    assert [d["code"] for d in undeclared.diagnostics] == ["undeclared_path"]

    extra_field = compile_lpmdx(
        '<map data="/data/places"/>',
        final=True,
        data={"places": [_place("p1", "Spot", 35.0, 135.7, extra="nope")]},
    )
    assert _maps(extra_field) == []
    assert [d["code"] for d in extra_field.diagnostics] == ["invalid_map_data"]


def test_map_streaming_waits_for_closing_tag() -> None:
    places = [_place("p1", "Kyoto Station", 34.9858, 135.7588)]
    partial = compile_lpmdx(
        'Intro text.\n\n<map data="/data/places" title="Kyoto',
        final=False,
        data={"places": places},
    )
    assert _maps(partial) == []
    done = compile_lpmdx(
        'Intro text.\n\n<map data="/data/places" title="Kyoto"/>',
        final=True,
        data={"places": places},
    )
    assert len(_maps(done)) == 1
    assert done.diagnostics == []


def test_authoring_guide_includes_map_tag() -> None:
    guide = authoring_guide()
    assert "- map:" in guide
    assert 'data="/data/places"' in guide


def test_map_degrades_on_huge_json_integer_coordinates() -> None:
    huge = 10**401
    for lat, lng in ((huge, 135.0), (-huge, 135.0), (35.0, huge), (35.0, -huge)):
        compiled = compile_lpmdx(
            'Before.\n\n<map data="/data/places" title="Huge"/>\n\nAfter.',
            final=True,
            data={"places": [_place("p1", "Spot", lat, lng)]},
        )
        assert _maps(compiled) == []
        assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"]


def test_map_shared_fixture_validation_cases() -> None:
    fixture_path = (
        Path(__file__).resolve().parents[2]
        / "ui-foundation/surface/contracts/fixtures/renderer/map-widget.json"
    )
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    for case in fixture["validationCases"]:
        compiled = compile_lpmdx(
            '<map data="/data/places" title="Case"/>',
            final=True,
            data={"places": case["places"]},
        )
        if case["compilerValid"]:
            assert compiled.diagnostics == [], case["name"]
            assert len(_maps(compiled)) == 1, case["name"]
        else:
            assert _maps(compiled) == [], case["name"]
            assert [d["code"] for d in compiled.diagnostics] == ["invalid_map_data"], case["name"]


def test_map_normalizes_unicode_domain_urls_and_rejects_invisible_names() -> None:
    raw_places = [
        _place("p1", "Acme\u200bCafe", 48.1351, 11.5820, url="https://münchen.de/路径?q=café#节"),
        _place("p2", "Fullwidth Stop", 35.6762, 139.6503, url="https://\uff45xample.test/stop"),
    ]
    compiled = compile_lpmdx(
        '<map data="/data/places" title="Intl"/>',
        final=True,
        data={"places": raw_places},
    )
    assert compiled.diagnostics == []
    assert len(_maps(compiled)) == 1
    out_places = compiled.data["data"]["places"]
    assert out_places[0]["url"] == "https://xn--mnchen-3ya.de/路径?q=café#节"
    assert out_places[1]["url"] == "https://example.test/stop"
    # Input data is never mutated in place.
    assert raw_places[0]["url"] == "https://münchen.de/路径?q=café#节"

    invisible = compile_lpmdx(
        '<map data="/data/places" title="Invisible"/>',
        final=True,
        data={"places": [_place("p1", "\u200b\u200d\ufeff", 35.0, 135.0)]},
    )
    assert _maps(invisible) == []
    assert [d["code"] for d in invisible.diagnostics] == ["invalid_map_data"]
