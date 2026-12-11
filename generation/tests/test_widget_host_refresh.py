"""A data refresh keeps a Host node's props inside its declared schema."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest

from littlepress_contracts.contracts import ArtifactSource, GenerateRequest
from littlepress_generation.widget.data_updates import DataUpdateRejected, compile_data_update
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request

from test_widget_host_components import GOOD, HOST, _compile, _generate_request, _lpml


def _refresh(data: Any, request: GenerateRequest | None = None) -> Any:
    generate = _generate_request()
    widget = widget_request_from_generate_request(generate)
    bundle = _compile(_lpml(HOST.format(attributes=GOOD)), widget)
    messages = bundle["messages"]
    return compile_data_update(
        request or generate,
        data,
        projection_plan=bundle["_projection_plan"],
        surface_messages=messages,
        surface_id=messages[0]["createSurface"]["surfaceId"],
        run_id="run.refresh",
        update_id="update.1",
        revision=1,
        source=ArtifactSource(id="test", version="1"),
        catalog_id="https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        catalog_version="1.0.0",
    )


def _sku(**changes: Any) -> dict[str, Any]:
    data: dict[str, Any] = deepcopy(_generate_request().data)
    data["sku"].update(changes)
    return data


def test_a_refresh_within_the_schema_is_accepted() -> None:
    assert _refresh(_sku(price=99.0, joined=4)).messages


@pytest.mark.parametrize(
    ("changes", "source"),
    [
        ({"price": -5}, "/sku/price"),
        ({"joined": {"x": 1}}, "/sku/joined"),
        ({"title": "x" * 81}, "/sku/title"),
    ],
)
def test_a_refresh_outside_the_schema_is_refused_at_its_source(
    changes: dict[str, Any], source: str
) -> None:
    with pytest.raises(DataUpdateRejected) as caught:
        _refresh(_sku(**changes))

    assert (caught.value.code, caught.value.path) == ("invalid_component_props", source)


def test_a_refresh_with_changed_declarations_asks_for_a_new_generation() -> None:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    payload["render_target"]["host_components"][0]["props_schema"]["properties"]["title"][
        "maxLength"
    ] = 10
    changed = GenerateRequest.model_validate(payload)

    with pytest.raises(DataUpdateRejected) as caught:
        _refresh(_sku(), changed)

    assert caught.value.code == "regenerate_required"
