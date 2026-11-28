"""Regressions for compiler inputs that used to crash or diverge from TypeScript.

Every case here was either an uncaught exception escaping the typed compile
errors, or a value that Python accepted and the TypeScript implementation did
not (or the reverse).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_generation.lpml import AuthoringParseError, WidgetLpmlFrontend
from littlepress_generation.lpml import AuthoringCompileError
from littlepress_generation.lpml.pointers import MISSING, resolve_json_pointer
from littlepress_foundation.contracts import GenerateRequest
from lpml_test_helpers import compile_authoring_document


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
FIXTURES = FOUNDATION_ROOT / "contracts/fixtures/valid"


def _prepared_request(data: dict[str, Any]) -> GenerateRequest:
    payload = json.loads(
        (FIXTURES / "generate-request-prepared-data.json").read_text(encoding="utf-8")
    )
    payload["data"] = data
    payload["answer"] = "Existing analysis for literal component tests."
    return GenerateRequest.model_validate(payload)


def _compile(source: str, request: GenerateRequest) -> dict[str, Any]:
    document = WidgetLpmlFrontend().parse(source)
    return compile_authoring_document(document, request).model_dump(mode="json")


def _surface(body: str) -> str:
    return f'<ui-surface recipe="result.summary" state="success"><ui-column>{body}</ui-column></ui-surface>'


@pytest.mark.parametrize(
    "token",
    ["١", "１", "١٢", "²", "01", "-1", "1.0", " 1", "1 "],
)
def test_array_indices_accept_ascii_decimals_only(token: str) -> None:
    # `str.isdigit()` accepted Unicode digits, so a pointer could address a
    # different element than TypeScript, and U+00B2 crashed `int()` outright.
    assert resolve_json_pointer({"items": ["a", "b", "c"]}, f"/items/{token}") is MISSING


def test_array_indices_still_resolve_normally() -> None:
    document = {"items": ["a", "b", "c"]}
    assert resolve_json_pointer(document, "/items/0") == "a"
    assert resolve_json_pointer(document, "/items/2") == "c"
    assert resolve_json_pointer(document, "/items/3") is MISSING


@pytest.mark.parametrize(
    "token",
    [
        "nan",
        "NaN",
        "Infinity",
        "-Infinity",
        "1e400",
        "1_000",
        "١٢٣",
        "0x10",
        "0b101",
        "12.50",
        "72%",
        "USD 100",
    ],
)
def test_kpi_literals_require_a_data_binding(token: str) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_surface(f'<ui-stat value="{token}" label="Revenue" />'), _prepared_request({}))
    assert caught.value.code == "unbound_kpi_value"


@pytest.mark.parametrize("token", ["", "   ", "nan", "Infinity", "0x10"])
def test_progress_rejects_values_that_are_not_json_numbers(token: str) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(
            _surface(f'<ui-progress value="{token}" total="10" label="Export" />'),
            _prepared_request({}),
        )
    assert caught.value.code == "invalid_prop"


def test_lone_surrogate_is_a_parse_error_not_an_encoding_crash() -> None:
    # Model output can contain lone surrogates; encode() raised UnicodeEncodeError,
    # which the Lite generator's catch list does not cover.
    with pytest.raises(AuthoringParseError) as caught:
        WidgetLpmlFrontend().parse(_surface('<ui-text value="a\ud800b" />'))
    assert caught.value.code == "malformed_authoring"


@pytest.mark.parametrize("url", ["https://[bad", "data:text/plain,not-an-image", "not-a-url"])
def test_unsafe_image_urls_are_rejected_not_raised(url: str) -> None:
    # An image source is always a binding, so the URL arrives from request data.
    # urlparse raises ValueError on "https://[bad", which used to escape
    # compile_authoring_document as an untyped error.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(
            _surface('<ui-image source="{$/photo}" alt="Broken" />'),
            _prepared_request({"photo": url}),
        )
    assert caught.value.code == "unsafe_resource"


def test_safe_image_url_still_compiles() -> None:
    ir = _compile(
        _surface('<ui-image source="{$/photo}" alt="Fine" />'),
        _prepared_request({"photo": "https://example.com/a.png"}),
    )
    image = next(item for item in ir["components"] if item["component"] == "lp.image")
    assert image["source"] == {"path": "/data/v0"}


def test_action_binding_to_a_bad_pointer_index_is_a_typed_error() -> None:
    # validate_action_payloads resolved pointers without a guard, so "/items/²"
    # escaped compile_authoring_document as a bare ValueError.
    payload = json.loads(
        (FIXTURES / "generate-request-tool-result.json").read_text(encoding="utf-8")
    )
    action = payload["actions"]["allowed"][0]
    action["payload_bindings"] = {"item_id": {"source": "item", "path": "/²"}}
    request = GenerateRequest.model_validate(payload)
    source = _surface(
        '<ui-result-list source="{$/items}" id-path="id" title-path="title"'
        ' action="reservation.slot.select" />'
    )

    with pytest.raises(AuthoringCompileError) as caught:
        _compile(source, request)
    assert caught.value.code == "missing_action_binding"


def _tool_result_request(risk: str) -> GenerateRequest:
    payload = json.loads(
        (FIXTURES / "generate-request-tool-result.json").read_text(encoding="utf-8")
    )
    action = payload["actions"]["allowed"][0]
    action["risk"] = risk
    # A standalone button cannot carry an item binding, so bind from request data.
    action["payload_bindings"] = {"item_id": {"source": "data", "path": "/title"}}
    return GenerateRequest.model_validate(payload)


def test_risk_never_changes_a_buttons_colour() -> None:
    # The compiler used to repaint every high-risk button `danger`; opening a host
    # confirmation is not destructive, so the author's intent stays.
    request = _tool_result_request("high")
    name = request.actions.allowed[0].name
    compiled = _compile(_surface(f'<ui-button label="Go" action="{name}" />'), request)
    button = next(c for c in compiled["components"] if c["component"] == "lp.button")
    assert button["intent"] == "ink"


@pytest.mark.parametrize("risk", ["low", "medium", "high"])
def test_danger_is_the_authors_choice_at_any_risk(risk: str) -> None:
    # `danger` is meant for destructive actions, but whether one is destructive is the
    # author's call: the compiler no longer checks it against the capability's risk.
    request = _tool_result_request(risk)
    name = request.actions.allowed[0].name
    compiled = _compile(
        _surface(f'<ui-button label="Cancel" action="{name}" intent="danger" />'), request
    )
    button = next(c for c in compiled["components"] if c["component"] == "lp.button")
    assert button["intent"] == "danger"


def test_a_bare_pointer_reads_as_a_binding_only_when_the_data_has_it() -> None:
    # A model sometimes drops the braces, as in source="$/steps". A pointer that resolves
    # is read as the binding it names; any other value stays the literal text it is.
    request = _prepared_request({"title": "Ready", "items": [{"id": "a", "title": "First"}]})
    compiled = _compile(
        _surface(
            '<ui-text value="$/title" /><ui-caption value="$/month" />'
            '<ui-result-list source="$/items" />'
        ),
        request,
    )
    texts = [c["text"] for c in compiled["components"] if c["component"] == "lp.text"]
    assert texts == [{"path": "/data/v0"}, "$/month"]
    rows = next(c for c in compiled["components"] if isinstance(c.get("children"), dict))
    assert rows["children"]["path"] == "/data/v1"

    # Where only a binding fits, the pointer is read as one even when the path does not exist,
    # so the refusal names the missing path rather than the missing braces.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_surface('<ui-result-list source="$/missing" />'), request)
    assert caught.value.code == "missing_binding"

    # An attribute that never takes a binding keeps its literal text, even when it resolves.
    tabs = _compile(
        _surface('<ui-tabs><ui-tab label="$/title"><ui-text value="x" /></ui-tab></ui-tabs>'),
        request,
    )
    assert next(c for c in tabs["components"] if c["component"] == "lp.tabs")["labels"] == [
        "$/title"
    ]


def _components(compiled: dict[str, Any], name: str) -> list[dict[str, Any]]:
    return [component for component in compiled["components"] if component["component"] == name]


def test_a_chip_and_an_icon_tone_can_bind_a_data_field() -> None:
    # A bound tone lets a data refresh recolour a status. The compiled IR still passes the base
    # catalog, whose chip and icon tone take one binding as well as a listed value.
    request = _prepared_request({"status": "On time", "status_tone": "positive"})
    compiled = _compile(
        _surface(
            '<ui-chip label="{$/status}" tone="{$/status_tone}" />'
            '<ui-icon name="plane" tone="{$/status_tone}" decorative="true" />'
        ),
        request,
    )
    [chip] = _components(compiled, "lp.chip")
    [icon] = _components(compiled, "lp.icon")
    assert chip["tone"] == {"path": "/data/v1"}
    assert icon["tone"] == {"path": "/data/v1"}
    assert "leadingIcon" not in chip


def test_a_bound_tone_needs_its_field_but_not_a_listed_value() -> None:
    # A missing field fails like any binding. A value the renderers do not know, such as
    # neutral, is drawn in the plain colour, so it never fails the card and is never read.
    body = _surface('<ui-chip label="Late" tone="{$/status_tone}" />')
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(body, _prepared_request({}))
    assert caught.value.code == "missing_binding"
    assert caught.value.path == "/status_tone"
    assert str(caught.value) == "The selected binding path does not exist in request.data."

    [chip] = _components(_compile(body, _prepared_request({"status_tone": "neutral"})), "lp.chip")
    assert chip["tone"] == {"path": "/data/v0"}


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ('<ui-chip label="Late" tone="tone-{$/status_tone}" />', "mixed_binding"),
        (
            '<ui-icon name="plane" tone="{$/status_tone}-soft" decorative="true" />',
            "invalid_binding",
        ),
    ],
)
def test_a_tone_that_is_half_a_binding_is_refused(body: str, code: str) -> None:
    # The same refusals a half binding gets in any other attribute.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_surface(body), _prepared_request({"status_tone": "warning"}))
    assert caught.value.code == code


@pytest.mark.parametrize(
    "body",
    [
        '<ui-card tone="{$/tone}"><ui-text value="Plan" /></ui-card>',
        '<ui-kicker value="Plan" tone="{$/tone}" />',
    ],
)
def test_only_a_chip_or_an_icon_tone_takes_a_binding(body: str) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_surface(body), _prepared_request({"tone": "accent"}))
    assert caught.value.code == "invalid_prop"
    assert "takes no binding" in str(caught.value)


def test_a_chip_carries_only_the_icon_its_author_wrote() -> None:
    # Each renderer draws the default icon of the tone it resolves, so a written-out tone
    # compiles without one, the same as a bound tone, and an icon the author wrote stays.
    compiled = _compile(
        _surface(
            '<ui-chip label="Paid" tone="positive" />'
            '<ui-chip label="Due" tone="warning" icon="clock" />'
        ),
        _prepared_request({}),
    )
    assert [chip.get("leadingIcon") for chip in _components(compiled, "lp.chip")] == [None, "clock"]


def test_a_bare_tone_pointer_reads_as_a_binding_when_the_field_exists() -> None:
    request = _prepared_request({"status_tone": "warning"})
    compiled = _compile(_surface('<ui-chip label="Late" tone="$/status_tone" />'), request)
    [chip] = _components(compiled, "lp.chip")
    assert chip["tone"] == {"path": "/data/v0"}

    # A pointer the data does not have stays the text it is, which is not a tone.
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_surface('<ui-chip label="Late" tone="$/missing" />'), request)
    assert caught.value.code == "invalid_prop"


def test_a_neutral_or_plain_tone_reads_as_default() -> None:
    # A written-out neutral or plain is read as the plain colour, not refused, on every
    # component that takes a tone; a chip without a tone is default too.
    compiled = _compile(
        _surface(
            '<ui-kicker value="Booking" tone="plain" />'
            '<ui-chip label="Not booked" tone="Neutral" />'
            '<ui-chip label="Unset" />'
            '<ui-icon name="plane" tone="neutral" decorative="true" />'
            '<ui-card tone="plain"><ui-text value="Two seats left" /></ui-card>'
        ),
        _prepared_request({}),
    )
    tones = [
        (component["component"], component["tone"])
        for component in compiled["components"]
        if "tone" in component
    ]
    assert tones == [
        ("lp.kicker", "default"),
        ("lp.chip", "default"),
        ("lp.chip", "default"),
        ("lp.icon", "default"),
        ("lp.card", "default"),
    ]


def test_a_report_check_sees_neutral_and_plain_tones_read() -> None:
    from littlepress_generation.lpml import read_lpml_slips

    source = '<ui-surface><ui-kicker value="Q2" tone="plain" /><ui-chip label="x" tone="positive" /></ui-surface>'
    read = read_lpml_slips(source, {})
    assert 'tone="default"' in read
    assert 'tone="positive"' in read
