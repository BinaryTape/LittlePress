"""`data-updates` refreshes a surface's values without a model call."""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_api.main import create_app

from test_partner_api_doc_example import _documented_request
from helpers import stored_runs


TOKEN = "lp_test_data_update_token_1"


def _client(repository: InMemoryGenerationRepository | None = None) -> TestClient:
    _documented_request()["render_target"]["catalog"]["id"]
    settings = Settings(
        token=TOKEN
    )
    return TestClient(create_app(settings, repository=repository))


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


def _generate(client: TestClient, key: str = "data-update-base") -> str:
    created = client.post(
        "/v1/widget-generations?engine=offline",
        json=_documented_request(),
        headers={**_auth(), "Idempotency-Key": key},
    )
    assert created.status_code == 200, created.text
    assert created.json()["status"] == "completed"
    run_id = created.json()["run_id"]
    assert isinstance(run_id, str)
    return run_id


def _fresh_data() -> dict[str, object]:
    data = dict(_documented_request()["data"])
    data["status"] = "resolved"
    return data


@pytest.mark.parametrize("price", [10**400, -(10**400)])
def test_quote_refresh_rejects_huge_integer_prices_without_changing_the_saved_artifact(
    price: int,
) -> None:
    request = _documented_request()
    request["question"] = "Show the quote and let me change quantity and discount."
    request["data"] = {
        "quote": {"unit_price_minor": 2900, "currency": "CNY"},
        "form": {"quantity": "10", "discount_bps": "10000"},
        "discount_options": [{"label": "Full price", "value": "10000"}],
    }
    request["actions"] = {"allowed": [], "required": []}
    request["render_target"]["capabilities"] = ["local-calculation-v1"]
    with _client() as client:
        created = client.post(
            "/v1/widget-generations?engine=offline",
            json=request,
            headers={**_auth(), "Idempotency-Key": "oversized-quote"},
        )
        assert created.status_code == 200, created.text
        assert created.json()["status"] == "completed", created.text
        run_id = created.json()["run_id"]
        original = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()[
            "artifact"
        ]
        data = {**request["data"], "quote": {"unit_price_minor": price, "currency": "CNY"}}
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": data}, headers=_auth()
        )
        assert response.status_code == 422, response.text
        error = response.json()["error"]
        assert error["details"][0]["path"] == "/quote/unit_price_minor"
        assert error["details"][0]["code"] == "calculation_type"
        assert (
            client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()["artifact"]
            == original
        )


def test_a_refresh_returns_one_data_message_for_the_same_surface() -> None:
    with _client() as client:
        run_id = _generate(client)
        original = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()
        surface_id = original["artifact"]["surface_id"]

        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["surface_id"] == surface_id
        assert body["run_id"] == run_id
        assert len(body["messages"]) == 1
        message = body["messages"][0]
        assert set(message) == {"version", "updateDataModel"}
        assert message["updateDataModel"]["surfaceId"] == surface_id
        assert "resolved" in json.dumps(message["updateDataModel"]["value"])
        assert body["revision"] > original["artifact"]["revision"]
        assert body["catalog"] == original["artifact"]["catalog"]


def test_repeated_refreshes_keep_increasing_the_revision() -> None:
    """A renderer uses the revision to ignore an update that arrived out of order."""
    with _client() as client:
        run_id = _generate(client)
        revisions = []
        for _ in range(3):
            response = client.post(
                f"/v1/widget-generations/{run_id}/data-updates",
                json={"data": _fresh_data()},
                headers=_auth(),
            )
            assert response.status_code == 200
            revisions.append(response.json()["revision"])
        assert revisions == sorted(set(revisions))


def test_refresh_revision_survives_a_store_restart() -> None:
    repository = InMemoryGenerationRepository()
    with _client(repository) as first:
        run_id = _generate(first, "restart-revision")
        original = first.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()
        base_revision = original["artifact"]["revision"]
        for expected in (base_revision + 1, base_revision + 2):
            response = first.post(
                f"/v1/widget-generations/{run_id}/data-updates",
                json={"data": _fresh_data()},
                headers=_auth(),
            )
            assert response.status_code == 200
            assert response.json()["revision"] == expected

    with _client(repository) as restarted:
        third = restarted.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        assert third.status_code == 200, third.text
        assert third.json()["revision"] == base_revision + 3


def test_a_refresh_costs_nothing_and_creates_no_run() -> None:
    with _client() as client:
        run_id = _generate(client)
        before = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()["usage"]
        for _ in range(2):
            client.post(
                f"/v1/widget-generations/{run_id}/data-updates",
                json={"data": _fresh_data()},
                headers=_auth(),
            )
        after = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()["usage"]
        assert after == before
        assert stored_runs(client) == 1


def test_dropping_a_field_the_surface_was_built_from_is_refused() -> None:
    """The documented example carries no data_schema, so the fallback gate is what runs."""
    with _client() as client:
        run_id = _generate(client)
        broken = _fresh_data()
        del broken["ticket_id"]
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": broken},
            headers=_auth(),
        )
        assert response.status_code == 422, response.text
        error = response.json()["error"]
        assert error["code"] == "validation"
        (detail,) = error["details"]
        assert detail["code"] == "missing_binding"
        assert "source path" in detail["message"]
        assert detail["path"] == "/ticket_id"

        accepted = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        original = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()
        assert accepted.json()["revision"] == original["artifact"]["revision"]


def test_a_nul_character_in_refreshed_data_is_refused_before_anything_changes() -> None:
    """The same rule as on create: \\u0000 is never accepted, and the refusal says where."""
    with _client() as client:
        run_id = _generate(client)
        original = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()
        holds_nul = _fresh_data()
        holds_nul["title"] = "Printer\x00 jam"
        refused = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": holds_nul},
            headers=_auth(),
        )
        assert refused.status_code == 422, refused.text
        (detail,) = refused.json()["error"]["details"]
        assert (detail["code"], detail["path"]) == ("invalid_value", "/data/title")
        assert "NUL" in detail["message"]
        assert "\x00" not in detail["path"] + detail["message"], "the refusal does not echo it"

        accepted = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        assert accepted.json()["revision"] == original["artifact"]["revision"] + 1


def test_a_refresh_rejects_a_changed_type_used_by_an_action() -> None:
    with _client() as client:
        run_id = _generate(client)
        data = _fresh_data()
        data["ticket_id"] = 42
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": data}, headers=_auth()
        )
        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["code"] == "invalid_action_payload"


def test_a_refresh_needs_a_finished_run_that_produced_a_surface() -> None:
    with _client() as client:
        missing = client.post(
            "/v1/widget-generations/run.nope/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        assert missing.status_code == 404

        unauthorised = client.post(
            "/v1/widget-generations/run.nope/data-updates", json={"data": _fresh_data()}
        )
        assert unauthorised.status_code == 401


def test_the_run_event_stream_still_ends_at_its_terminal_event() -> None:
    """Clients may treat a terminal event as the last one, so refreshes must not append."""
    with _client() as client:
        run_id = _generate(client)
        client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _fresh_data()},
            headers=_auth(),
        )
        events = client.get(f"/v1/widget-generations/{run_id}/events", headers=_auth()).text
        names = [
            line.removeprefix("event: ")
            for line in events.splitlines()
            if line.startswith("event: ")
        ]
        assert names[-1] in {"completed", "failed", "cancelled"}
        assert "updateDataModel" not in events


def _chart_request(share_count: int) -> dict[str, Any]:
    """The documented request, plus a block the card will draw as a chart."""
    request = _documented_request()
    data = _chart_data(request)
    data["shares"] = [
        {"label": f"ZZQX-{4471 + index}", "value": 10 + index} for index in range(share_count)
    ]
    return request


def _chart_data(request: dict[str, Any]) -> dict[str, Any]:
    data = request["data"]
    assert isinstance(data, dict)
    return data


def _generate_chart_card(client: TestClient, key: str) -> str:
    created = client.post(
        "/v1/widget-generations?engine=offline",
        json=_chart_request(5),
        headers={**_auth(), "Idempotency-Key": key},
    )
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["status"] == "completed", body
    drawn = {
        component["component"]
        for component in body["artifact"]["messages"][0]["createSurface"]["components"]
    }
    assert "InsightChart_PieChart" in drawn, drawn
    return str(body["run_id"])


def test_a_refresh_that_overflows_a_component_is_refused_with_422() -> None:
    """Generate once on Monday, refresh every morning: Tuesday must not widen the pie.

    Until 2026-09-21 the gate was the request's data schema alone, which says a field is
    an array but not how many rows the component on the card can draw.
    """
    with _client() as client:
        run_id = _generate_chart_card(client, "data-update-chart")
        overflowing = _chart_data(_chart_request(9))

        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": overflowing},
            headers=_auth(),
        )

        assert response.status_code == 422, response.text
        (detail,) = response.json()["error"]["details"]
        assert detail["code"] == "data_update_rejected"
        assert detail["path"] == "/shares"
        assert detail["message"] == (
            "InsightChart_PieChart.items has 9 items; the catalog data shape allows 2 to 6. "
            'Keep the top 5 rows and group the rest into one "Other" row.'
        )
        # §6.4: a refusal never echoes the caller's data.
        assert "ZZQX" not in response.text


def test_a_refusal_does_not_burn_a_revision() -> None:
    with _client() as client:
        run_id = _generate_chart_card(client, "data-update-chart-revision")
        before = client.get(f"/v1/widget-generations/{run_id}", headers=_auth()).json()

        refused = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _chart_data(_chart_request(9))},
            headers=_auth(),
        )
        assert refused.status_code == 422

        accepted = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": _chart_data(_chart_request(6))},
            headers=_auth(),
        )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["revision"] == before["artifact"]["revision"] + 1


def test_a_refresh_over_1_mib_is_refused_before_projection() -> None:
    """The same 64 KB as a generation's data (partner API section 9)."""
    with _client() as client:
        run_id = _generate(client)
        data = _fresh_data()
        data["transcript"] = "y" * (1024 * 1024)
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": data}, headers=_auth()
        )
    assert response.status_code == 422, response.text
    (detail,) = response.json()["error"]["details"]
    assert (detail["code"], detail["path"]) == ("invalid_value", "")
    assert "1 MiB" in detail["message"]


def test_a_refresh_past_removed_native_size_limits_is_accepted() -> None:
    """Native decoders accept long unused text and arrays within the 64 KB data budget."""
    with _client() as client:
        run_id = _generate(client)
        data = _fresh_data()
        data["history"] = list(range(513))
        data["notes"] = "z" * 16_385
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": data}, headers=_auth()
        )
    assert response.status_code == 200, response.text


def test_a_refresh_with_excessive_nesting_is_refused() -> None:
    with _client() as client:
        run_id = _generate(client)
        data = _fresh_data()
        data["deep"] = json.loads("[" * 200 + "]" * 200)
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates", json={"data": data}, headers=_auth()
        )
    assert response.status_code == 422, response.text
    (detail,) = response.json()["error"]["details"]
    assert (detail["code"], detail["path"]) == ("data_too_deep", "/data/deep" + "/0" * 198)


def test_a_server_bug_during_refresh_is_a_non_retryable_internal_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Resending meets the same bug, and generating again would too: 500 internal, not retryable."""
    from littlepress_generation.widget import data_updates

    def crash(*args: Any, **kwargs: Any) -> None:
        raise KeyError(json.dumps(args[0]))  # The submitted data, as a careless message would.

    data = {**_fresh_data(), "owner": "ZZQX-canary-owner"}
    with _client() as client:
        run_id = _generate(client, "data-update-server-bug")
        monkeypatch.setattr(data_updates, "refresh_widget_data", crash)
        with caplog.at_level("ERROR"):
            response = client.post(
                f"/v1/widget-generations/{run_id}/data-updates",
                json={"data": data},
                headers=_auth(),
            )
    assert response.status_code == 500, response.text
    error = response.json()["error"]
    assert (error["code"], error["retryable"], error["details"]) == ("internal", False, [])
    assert "ZZQX" not in response.text and "Retry-After" not in response.headers
    # The server log keeps the run, the exception types and the frames; never the request.
    assert (
        run_id in caplog.text and "builtins.KeyError" in caplog.text and "in crash" in caplog.text
    )
    assert "ZZQX" not in caplog.text
