"""The iOS SDK tests also run on a Simulator (scripts/ci/apple.sh), and a Simulator test cannot
read the checkout when it sits in a macOS-protected folder such as ~/Desktop: the read fails
with "Operation not permitted". CI checkouts are never there, so CI stays green while the local
gate fails. The tests read the copies in their bundle's Fixtures folder instead; a test that
still reads the checkout through `#filePath` must skip itself on the Simulator.

`file: StaticString = #filePath` only tells XCTest where to report a failed assertion and reads
nothing, so it is not a read of the checkout.

Read as text: no Swift toolchain is needed to keep this rule.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
TESTS = REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests"
ASSERTION_LOCATION = re.compile(r"StaticString\s*=\s*#filePath")


def reads_the_checkout(text: str) -> bool:
    return "#filePath" in ASSERTION_LOCATION.sub("", text)


def test_ios_sdk_tests_read_the_checkout_only_off_the_simulator() -> None:
    sources = sorted(TESTS.rglob("*.swift"))
    assert sources
    offenders = [
        path.relative_to(REPO_ROOT).as_posix()
        for path in sources
        if reads_the_checkout(text := path.read_text(encoding="utf-8"))
        and "targetEnvironment(simulator)" not in text
    ]
    assert offenders == []


def test_an_assertion_location_is_not_a_read_of_the_checkout() -> None:
    assert not reads_the_checkout("func check(file: StaticString = #filePath, line: UInt = #line) {}")
    assert reads_the_checkout("let here = URL(fileURLWithPath: #filePath)")
    assert reads_the_checkout(
        "func check(file: StaticString = #filePath) {}\nlet here = URL(fileURLWithPath: #filePath)"
    )
