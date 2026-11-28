"""Verify the compiler's shared host_values helpers and IDNA round-trip match host-values.json."""

from __future__ import annotations

import json
from pathlib import Path

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_generation.answer.artifact import compile_answer_artifact
from littlepress_generation.answer.host_values import (
    MAX_HTTPS_URL_LENGTH,
    MAX_STABLE_ID_LENGTH,
    ascii_https_url,
    display_text,
    has_duplicate_nfc_ids,
    https_url,
    stable_id,
)

FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "ui-foundation/surface"
    / "contracts"
    / "fixtures"
    / "renderer"
    / "host-values.json"
)


def test_compiler_host_values_reexport_conformance() -> None:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    compiler = data["compiler"]
    renderer = data["renderer"]

    for case in compiler["httpsUrlCases"]:
        max_len = case.get("maxLen", MAX_HTTPS_URL_LENGTH)
        got = https_url(case["value"], max_len=max_len)
        assert got == case["expected"], case["name"]

    for case in renderer["httpsUrlCases"]:
        max_len = case.get("maxLen", MAX_HTTPS_URL_LENGTH)
        got = ascii_https_url(case["value"], max_len=max_len)
        assert (got == case["value"]) if case["valid"] else (got is None), case["name"]

    for case in renderer["displayTextCases"]:
        got = display_text(case["value"], max_len=case["maxLen"])
        assert (got == case["value"]) if case["valid"] else (got is None), case["name"]

    for case in renderer["stableIdCases"]:
        max_len = case.get("maxLen", MAX_STABLE_ID_LENGTH)
        got = stable_id(case["value"], max_len=max_len)
        assert (got == case["value"]) if case["valid"] else (got is None), case["name"]

    for case in renderer["nfcDedupeCases"]:
        assert (not has_duplicate_nfc_ids(case["ids"])) is case["unique"], case["name"]


def test_compiler_normalizes_unicode_domain_urls_in_compiled_artifact() -> None:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    round_trip = data["compiler"]["roundTripCase"]
    request = AnswerCompileRequest.model_validate(round_trip["request"])
    artifact = compile_answer_artifact(request)
    create = artifact["messages"][0]["createSurface"]
    assert isinstance(create, dict)
    answer_data = create["dataModel"]["answer"]

    sources = answer_data["sources"]
    assert [
        {"id": item["id"], "url": item["url"], "faviconUrl": item.get("faviconUrl")}
        for item in sources
    ] == round_trip["expectedSourceUrls"]
    for item in sources:
        assert ascii_https_url(item["url"]) == item["url"]
        if "faviconUrl" in item:
            assert ascii_https_url(item["faviconUrl"]) == item["faviconUrl"]
    assert sources[0]["title"] == "Acme\u200bReport"

    entities = answer_data["entities"]
    for entity_id, expected in round_trip["expectedEntityUrls"].items():
        actual = entities[entity_id]
        assert actual["url"] == expected["url"]
        assert actual["imageUrl"] == expected["imageUrl"]
        assert ascii_https_url(actual["url"]) == actual["url"]
        assert ascii_https_url(actual["imageUrl"]) == actual["imageUrl"]
    assert entities["e1"]["name"] == "Acme\u200bCorp"
