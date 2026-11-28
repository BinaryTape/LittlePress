"""Read a saved v1 plan directly; never regenerate it with the code under test."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import ArtifactSource, GenerateRequest
from littlepress_generation import DataUpdateRejected, compile_data_update


FIXTURE = Path(__file__).parent / "fixtures/refresh/baseline-v1-structured.json"


def refresh(payload: dict[str, Any], data: Any) -> Any:
    return compile_data_update(
        GenerateRequest.model_validate(payload["request"]),
        data,
        projection_plan=payload["projection_plan"],
        surface_messages=payload["surface_messages"],
        surface_id=payload["surface_id"],
        run_id=payload["run_id"],
        update_id="update.frozen.structured",
        revision=1,
        source=ArtifactSource.model_validate(payload["source"]),
        catalog_id=payload["catalog"]["id"],
        catalog_version=payload["catalog"]["version"],
    )


def test_frozen_v1_retains_list_id_mapping_chart_series_and_action_values() -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    original = deepcopy(payload)
    updated = refresh(payload, payload["replacement_data"])
    value = updated.messages[0]["updateDataModel"]["value"]
    assert value == payload["expected_data"] == {
        "v0": [
            {"id": "b", "title": "Beta updated"},
            {"id": "a", "title": "Alpha updated"},
            {"id": "c", "title": "Gamma"},
        ],
        "v1": [{"label": "Tue", "revenue": 25}, {"label": "Wed", "revenue": 30}],
        "v2": 3,
    }
    assert len(updated.messages) == 1
    assert set(updated.messages[0]) == {"version", "updateDataModel"}
    assert payload == original, "Refreshing must not rewrite the saved plan or component tree"


@pytest.mark.parametrize(
    ("case", "code", "path"),
    [
        ("duplicate-id", "invalid_item_id", "/2/result/items/1/id"),
        ("blank-id", "invalid_item_id", "/2/result/items/1/id"),
        ("chart-value", "invalid_binding_type", "/0/result/rows/1/revenue"),
        ("action-count", "invalid_action_payload", "/actions/sales.save/payload/count"),
    ],
)
def test_frozen_v1_rejects_invalid_data_at_the_original_logical_path(
    case: str, code: str, path: str
) -> None:
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    original = deepcopy(payload)
    changed = deepcopy(payload["replacement_data"])
    if case == "duplicate-id":
        changed[2]["result"]["items"][1]["id"] = "b"
    elif case == "blank-id":
        changed[2]["result"]["items"][1]["id"] = " "
    elif case == "chart-value":
        changed[0]["result"]["rows"][1]["revenue"] = "PRIVATE_BAD_VALUE"
    else:
        changed[1]["result"]["count"] = 0
    with pytest.raises(DataUpdateRejected) as caught:
        refresh(payload, changed)
    assert (caught.value.code, caught.value.path) == (code, path)
    assert "PRIVATE_BAD_VALUE" not in str(caught.value)
    assert payload == original
