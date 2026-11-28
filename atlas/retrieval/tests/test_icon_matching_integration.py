from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

import pytest

from littlepress_atlas.icon_matching import (
    IconMatchRequest,
    match_icons,
    prewarm_icon_subsystem,
)
from littlepress_atlas.icon_matching.catalog import load_icon_catalog
from littlepress_atlas.icon_matching.matcher import ContextualIconMatcher
from littlepress_atlas.icon_matching.semantic import LocalMiniLmVectorProvider


pytestmark = pytest.mark.integration


def _model_path() -> Path:
    configured = os.environ.get("LITTLEPRESS_ICON_MODEL_PATH")
    if not configured:
        pytest.skip(
            "LITTLEPRESS_ICON_MODEL_PATH is required for the real semantic integration test"
        )
    path = Path(configured).expanduser().resolve()
    if not path.is_dir():
        pytest.fail(f"LITTLEPRESS_ICON_MODEL_PATH is not a directory: {path}")
    return path


@pytest.fixture(scope="module")
def matcher() -> ContextualIconMatcher:
    snapshot = load_icon_catalog("web")
    return ContextualIconMatcher(
        snapshot,
        LocalMiniLmVectorProvider(_model_path()),
        cache_size=0,
    )


def _requests() -> list[tuple[IconMatchRequest, set[str]]]:
    return [
        (
            IconMatchRequest(
                user_message="帮我找明晚两个人可以预订的安静餐厅",
                tool_name="restaurant.searchAvailability",
                tool_argument_keys=("party_size", "date_window", "seating_preference"),
                tool_result={"status": "available", "items": [{"label": "18:30"}]},
                action_names=("reservation.slot.select",),
                locale="zh-CN",
            ),
            {"calendar-clock", "chef-hat"},
        ),
        (
            IconMatchRequest(
                user_message="Is flight SQ318 boarding on time?",
                tool_name="flight.status.lookup",
                tool_result={"status": "boarding", "gate": "B7"},
                action_names=("flight.open_pass",),
            ),
            {"plane-takeoff"},
        ),
        (
            IconMatchRequest(
                user_message="帮我找附近可以接种流感疫苗的诊所",
                tool_name="health.clinic.search",
                tool_result={"category": "vaccination", "status": "available"},
                locale="zh-CN",
            ),
            {"syringe"},
        ),
        (
            IconMatchRequest(
                user_message="我的包裹现在在哪里",
                tool_name="shipment.track",
                tool_result={"status": "out_for_delivery", "current_hub_id": "opaque"},
                locale="zh-CN",
            ),
            {"package", "truck"},
        ),
    ]


def test_public_module_boundary_prewarms_and_matches_without_network() -> None:
    _model_path()
    status = prewarm_icon_subsystem()
    result = match_icons(_requests()[0][0])

    assert status.icon_count == 1_778
    assert status.core_count == 60
    assert status.vector_status == "available"
    assert result.vector_status == "available"
    assert {"calendar-clock", "chef-hat"} <= {candidate.name for candidate in result.contextual}


def test_real_local_minilm_retrieves_governed_multilingual_candidates(
    matcher: ContextualIconMatcher,
) -> None:
    provider = matcher.vector_provider
    assert isinstance(provider, LocalMiniLmVectorProvider)
    encoder, matrix = provider._encoder, provider._matrix
    assert encoder is not None
    assert matrix is not None
    with patch.object(provider, "_encode", wraps=provider._encode) as encode:
        for request, expected in _requests():
            encode.reset_mock()
            result = matcher.match(request)
            encode.assert_called_once()
            assert provider._encoder is encoder
            assert provider._matrix is matrix
            names = {candidate.name for candidate in result.contextual}
            assert expected <= names
            assert result.vector_status == "available"
            assert result.vector_provider == "fastembed-local"
            assert len(result.retrieved_names) <= 20
            assert len(result.contextual) <= 10
            assert names.isdisjoint(result.core)


def test_real_local_minilm_rejects_observed_polysemy_and_editor_noise(
    matcher: ContextualIconMatcher,
) -> None:
    cases = [
        (
            IconMatchRequest(
                intent="Keep an incident's impact and mitigation visible under pressure.",
                action_names=("incident.open",),
                action_labels=("Open incident room",),
            ),
            {"siren"},
            {"bed-double", "heading-1"},
        ),
        (
            IconMatchRequest(
                intent="Expose scope and impact before a trusted high risk approval.",
                action_names=("deployment.open_approval",),
                action_labels=("Open trusted approval",),
                preferred_recipe="decision.approval",
            ),
            {"scale"},
            {"signal-high", "wifi-high"},
        ),
        (
            IconMatchRequest(
                intent="Explain a selection limit and hand editing to the host.",
                action_names=("preferences.edit",),
                preferred_recipe="input.form_handoff",
            ),
            set(),
            {"hand-grab", "heading-1", "heading-3", "heading-4", "heading-5"},
        ),
    ]

    for request, expected, prohibited in cases:
        names = {candidate.name for candidate in matcher.match(request).contextual}
        assert expected <= names
        assert names.isdisjoint(prohibited)
