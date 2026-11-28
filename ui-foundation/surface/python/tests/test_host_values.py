"""Cross-platform conformance tests for shared Host-value validators."""

from __future__ import annotations

import json
from pathlib import Path

from littlepress_foundation.contracts import AnswerCompileRequest
from littlepress_foundation.contracts.host_values import (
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
    / "contracts"
    / "fixtures"
    / "renderer"
    / "host-values.json"
)


def test_host_values_shared_fixture() -> None:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    compiler = data["compiler"]
    renderer = data["renderer"]

    for case in compiler["httpsUrlCases"]:
        max_len = case.get("maxLen", MAX_HTTPS_URL_LENGTH)
        result = https_url(case["value"], max_len=max_len)
        assert result == case["expected"], case["name"]
        if result is not None:
            # Every compiler-normalized URL must pass the ASCII-only renderer gate.
            assert ascii_https_url(result, max_len=max_len) == result, case["name"]

    for case in renderer["httpsUrlCases"]:
        max_len = case.get("maxLen", MAX_HTTPS_URL_LENGTH)
        result = ascii_https_url(case["value"], max_len=max_len)
        if case["valid"]:
            assert result == case["value"], case["name"]
        else:
            assert result is None, case["name"]

    for case in renderer["displayTextCases"]:
        result = display_text(case["value"], max_len=case["maxLen"])
        if case["valid"]:
            assert result == case["value"], case["name"]
        else:
            assert result is None, case["name"]

    for case in renderer["stableIdCases"]:
        max_len = case.get("maxLen", MAX_STABLE_ID_LENGTH)
        result = stable_id(case["value"], max_len=max_len)
        if case["valid"]:
            assert result == case["value"], case["name"]
        else:
            assert result is None, case["name"]

    for case in renderer["nfcDedupeCases"]:
        assert (not has_duplicate_nfc_ids(case["ids"])) is case["unique"], case["name"]

    # Pre-compile AnswerCompileRequest accepts the Unicode-domain round-trip request.
    parsed = AnswerCompileRequest.model_validate(compiler["roundTripCase"]["request"])
    assert parsed.sources is not None and len(parsed.sources) == 3
    assert parsed.entities is not None and len(parsed.entities) == 1
