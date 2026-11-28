from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from typing import Iterator, Mapping, Sequence
from unittest.mock import patch

import numpy as np
import pytest

from littlepress_foundation.catalog import icon_runtime_manifest
from littlepress_atlas.icon_matching import IconMatchRequest, match_icons
from littlepress_atlas.icon_matching.catalog import (
    catalog_gen_dir,
    load_icon_catalog,
    snapshot_from_payloads,
)
from littlepress_atlas.icon_matching.matcher import ContextualIconMatcher
from littlepress_atlas.icon_matching.models import (
    IconCatalogEntry,
    IconCatalogSnapshot,
    IconQuery,
)
from littlepress_atlas.icon_matching.query import build_icon_query, query_term_weights
from littlepress_atlas.icon_matching.semantic import (
    MODEL_PATH_ENV,
    LocalMiniLmVectorProvider,
    configured_model_path,
)


def _restaurant_request() -> IconMatchRequest:
    return IconMatchRequest(
        user_message="帮我找明晚两个人可以预订的安静餐厅",
        intent="选择一个可订时段并交给宿主继续",
        tool_name="restaurant.searchAvailability",
        tool_argument_keys=("party_size", "date-window", "seating.preference"),
        tool_result={
            "status": "available",
            "items": [{"id": "slot_secret_1830", "label": "18:30", "address": "private"}],
        },
        action_names=("reservation.slot.select",),
        action_labels=("选择时段",),
        preferred_recipe="result.list",
        locale="zh-CN",
    )


def test_generated_catalog_is_consistent_and_renderer_filtered() -> None:
    snapshot = load_icon_catalog("web")

    assert snapshot.catalog_version == "atlas-icons-v2"
    assert snapshot.lucide_version == "1.33.0"
    assert len(snapshot.core) == 60
    assert len(snapshot.entries) == 1_778
    assert len({entry.name for entry in snapshot.entries}) == 1_778
    assert snapshot.vector_status == "available"
    assert snapshot.vector_provider == "fastembed-local"
    assert snapshot.vector_model == ("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
    assert snapshot.vector_dimensions == 384
    assert all(entry.description and entry.search_text for entry in snapshot.entries)


def test_checked_in_semantic_index_covers_every_catalog_entry() -> None:
    directory = catalog_gen_dir()
    manifest = json.loads((directory / "icon-semantic-index.json").read_text())
    vectors = directory / "icon-semantic-vectors.npy"

    assert manifest["iconCatalogVersion"] == "atlas-icons-v2"
    assert manifest["manifestHash"] == load_icon_catalog("web").manifest_hash
    assert manifest["rowCount"] == 1_778
    assert manifest["dimensions"] == 384
    assert manifest["vectors"]["bytes"] == vectors.stat().st_size
    assert manifest["vectors"]["sha256"] == sha256(vectors.read_bytes()).hexdigest()


def test_model_path_is_explicit_and_never_derived_from_source_layout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv(MODEL_PATH_ENV, raising=False)
    assert configured_model_path() is None

    model = tmp_path / "model"
    model.mkdir()
    monkeypatch.setenv(MODEL_PATH_ENV, str(model))
    assert configured_model_path() == model.resolve()


def test_catalog_rejects_an_illegal_or_unhashed_name() -> None:
    directory = catalog_gen_dir()
    runtime = icon_runtime_manifest()
    authoring = json.loads((directory / "icon-authoring-index.json").read_text())
    broken_runtime = deepcopy(runtime)
    broken_authoring = deepcopy(authoring)
    broken_runtime["icons"][0]["name"] = "bad icon name"
    broken_authoring["entries"][0]["name"] = "bad icon name"
    identity = {
        "iconCatalogVersion": broken_runtime["iconCatalogVersion"],
        "lucide": broken_runtime["lucide"],
        "icons": broken_runtime["icons"],
    }
    manifest_hash = sha256(
        json.dumps(identity, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    broken_runtime["manifestHash"] = manifest_hash
    broken_authoring["manifestHash"] = manifest_hash

    with pytest.raises(ValueError, match="String should match pattern"):
        snapshot_from_payloads(broken_runtime, broken_authoring)


def test_query_splits_tool_names_and_excludes_sensitive_values() -> None:
    request = _restaurant_request().model_copy(
        update={
            "user_message": (
                "Reserve near 123 Orchard Road for alex@example.com, +65 9123 4567; "
                "api_key=test-do-not-index-value"
            ),
            "tool_name": "restaurant.searchAvailability",
        }
    )
    query = build_icon_query(request)
    values = {term.value for term in query.terms}

    assert {"restaurant", "availability", "party", "size", "seating", "preference"} <= values
    assert "alex" not in values
    assert "orchard" not in values
    assert "9123" not in query.normalized_text
    assert "do-not-index" not in query.normalized_text
    assert "slot_secret_1830" not in query.normalized_text


@pytest.mark.parametrize(
    ("icon_request", "expected"),
    [
        (_restaurant_request(), {"calendar-clock", "chef-hat"}),
        (
            IconMatchRequest(
                user_message="Is my flight boarding on time?",
                tool_name="flight.status.lookup",
                tool_result={"status": "boarding", "gate": "B7"},
                action_names=("flight.open_pass",),
            ),
            {"plane-takeoff", "ticket"},
        ),
        (
            IconMatchRequest(
                user_message="帮我找附近可以接种流感疫苗的诊所",
                tool_name="health.clinic.search",
                tool_result={"category": "vaccination", "status": "available"},
                locale="zh-CN",
            ),
            {"syringe", "hospital"},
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
    ],
)
def test_multilingual_rule_and_lexical_fallback_recall(
    icon_request: IconMatchRequest,
    expected: set[str],
) -> None:
    result = match_icons(icon_request)
    names = {candidate.name for candidate in result.contextual}

    assert expected <= names
    assert names.isdisjoint(result.core)
    assert len(names) <= 10


def test_low_confidence_can_return_no_contextual_icons_and_order_is_stable() -> None:
    request = IconMatchRequest(user_message="quasar morphology without a known product domain")
    first = match_icons(request)
    second = match_icons(request)

    assert first.contextual == ()
    assert first.contextual == second.contextual


def test_ambiguous_phrase_fragments_do_not_create_unrelated_contextual_icons() -> None:
    result = match_icons(IconMatchRequest(user_message="Show the current time"))
    names = {candidate.name for candidate in result.contextual}

    assert "chart-spline" not in names
    assert "locate-fixed" not in names


def test_result_query_keeps_business_labels_but_drops_ui_shape_and_field_labels() -> None:
    query = build_icon_query(
        IconMatchRequest(
            intent="Find a suitable provider",
            tool_result={
                "title": "Clinic results",
                "metric_caption": "Four columns",
                "items": [{"label": "Vaccination clinic"}],
                "fields": [{"label": "Work email", "type": "email"}],
                "status": "available",
            },
        )
    )
    values = {term.value for term in query.terms}

    assert {"vaccination", "clinic"} <= values
    assert (
        not {
            "title",
            "metric",
            "caption",
            "columns",
            "work",
            "email",
            "type",
        }
        & values
    )


def test_ambiguous_action_label_does_not_turn_incident_room_into_hotel_room() -> None:
    result = ContextualIconMatcher(load_icon_catalog("web")).match(
        IconMatchRequest(
            intent="Show incident impact and mitigation",
            action_names=("incident.open",),
            action_labels=("Open incident room",),
        )
    )
    names = {candidate.name for candidate in result.contextual}

    assert "siren" in names
    assert "bed-double" not in names


def test_local_vector_provider_encodes_semantic_phrase_instead_of_sorted_terms() -> None:
    class RecordingEncoder:
        texts: list[str] = []

        def embed(self, texts: list[str], **_: object) -> Iterator[np.ndarray]:
            self.texts.extend(texts)
            yield np.ones(384, dtype=np.float32)

    snapshot = load_icon_catalog("web")
    entry = next(item for item in snapshot.entries if item.name == "coffee")
    query = build_icon_query(
        IconMatchRequest(
            intent="Keep incident mitigation visible",
            action_labels=("Open incident room",),
        )
    )
    provider = LocalMiniLmVectorProvider(Path("."))
    encoder = RecordingEncoder()
    provider._encoder = encoder
    provider._matrix = np.ones((1, 384), dtype=np.float32)
    provider._name_to_row = {entry.name: 0}

    provider.scores(query, [entry])

    assert query.semantic_text != query.normalized_text
    assert encoder.texts == [query.semantic_text]


class _AvailableVectorProvider:
    name = "test-local-semantic"
    model = "fixture-vector-v1"

    def warmup(self, snapshot: IconCatalogSnapshot) -> None:
        assert snapshot.entries

    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        assert query.normalized_text
        assert entries
        return {"coffee": 0.96}


class _FailingVectorProvider(_AvailableVectorProvider):
    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        raise RuntimeError("fixture encoder unavailable")


class _WeakVectorProvider(_AvailableVectorProvider):
    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        return {"qr-code": 0.59}


def test_real_vector_provider_seam_can_add_recall_without_owning_selection() -> None:
    result = ContextualIconMatcher(
        load_icon_catalog("web"),
        _AvailableVectorProvider(),
    ).match(IconMatchRequest(user_message="A semantically related but lexically novel request"))

    assert result.vector_status == "available"
    assert result.vector_provider == "test-local-semantic"
    assert result.vector_model == "fixture-vector-v1"
    assert "coffee" in {candidate.name for candidate in result.contextual}


def test_vector_failure_falls_back_to_rule_and_lexical() -> None:
    result = ContextualIconMatcher(
        load_icon_catalog("web"),
        _FailingVectorProvider(),
    ).match(_restaurant_request())

    assert result.vector_status == "failed"
    assert result.strategy.endswith(":vector-fallback")
    assert "calendar-clock" in {candidate.name for candidate in result.contextual}


def test_vector_only_noise_requires_high_confidence() -> None:
    result = ContextualIconMatcher(
        load_icon_catalog("web"),
        _WeakVectorProvider(),
    ).match(IconMatchRequest(user_message="quasar morphology"))

    assert result.contextual == ()


class _FamilyVectorProvider(_AvailableVectorProvider):
    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        return {
            "ticket-plus": 0.99,
            "ticket-percent": 0.98,
            "tickets": 0.97,
            "ticket": 0.80,
            "app-window": 1.0,
            "funnel": 1.0,
            "heading-1": 1.0,
            "table-cells-split": 1.0,
            "arrows-up-from-line": 1.0,
        }


def test_policy_dedupes_variants_and_excludes_core_aliases_and_component_icons() -> None:
    result = ContextualIconMatcher(
        load_icon_catalog("web"),
        _FamilyVectorProvider(),
    ).match(IconMatchRequest(user_message="Reservation ticket options"))
    names = [candidate.name for candidate in result.contextual]

    assert "ticket" in names
    assert not {"ticket-plus", "ticket-percent", "tickets"} & set(names)
    assert "funnel" not in result.retrieved_names
    assert "app-window" not in result.retrieved_names
    assert "heading-1" not in result.retrieved_names
    assert "table-cells-split" not in result.retrieved_names
    assert "arrows-up-from-line" not in result.retrieved_names
    assert len(result.retrieved_names) <= 20


class _ClockFamilyVectorProvider(_AvailableVectorProvider):
    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        return {
            "calendar-clock": 0.99,
            "clipboard-clock": 0.98,
            "alarm-clock": 0.97,
            "folder-clock": 0.96,
        }


def test_policy_caps_cross_cutting_clock_variants() -> None:
    result = ContextualIconMatcher(
        load_icon_catalog("web"),
        _ClockFamilyVectorProvider(),
    ).match(IconMatchRequest(user_message="Choose an appointment time"))
    clock_names = [candidate.name for candidate in result.contextual if "clock" in candidate.name]

    assert "calendar-clock" in clock_names
    assert len(clock_names) <= 2


def test_lexical_matcher_scores_each_indexed_candidate_once() -> None:
    matcher = ContextualIconMatcher(load_icon_catalog("web"), cache_size=0)
    request = IconMatchRequest(user_message="flight boarding gate", tool_name="flight.status")
    terms = query_term_weights(build_icon_query(request))
    indexed = {name for term in terms for name in matcher._term_index.get(term, ())}
    assert 0 < len(indexed) < len(matcher._entries)

    with patch.object(matcher, "_lexical_score", wraps=matcher._lexical_score) as score:
        result = matcher.match(request)

    assert "plane-takeoff" in {candidate.name for candidate in result.contextual}
    scored = [call.args[0].entry.name for call in score.call_args_list]
    assert set(scored) == indexed
    assert len(scored) == len(indexed)
