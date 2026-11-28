"""Duplicated legal texts must stay byte-identical to their canonical copy."""

from __future__ import annotations

from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]

# canonical file -> committed copies shipped by individual packages
COPIES = {
    # Every package that ships on its own carries the project's Apache-2.0 LICENSE.
    "LICENSE": [
        "ui-foundation/surface/LICENSE",
        "ui-foundation/surface/python/LICENSE",
        "ui-foundation/surface/typescript/packages/renderer-web/LICENSE",
        "integrations/LICENSE",
        "integrations/python/LICENSE",
        "server/infra/onprem/bundle/LICENSE",
    ],
    "ui-foundation/surface/licenses/CONTRACTS-NOTICE": ["ui-foundation/surface/python/NOTICE"],
    "ui-foundation/surface/licenses/APACHE-2.0.txt": ["ui-foundation/surface/python/licenses/APACHE-2.0.txt"],
    "integrations/NOTICE": ["integrations/python/NOTICE"],
    # Upstream lucide-react LICENSE, kept wherever Lucide icon geometry ships.
    "ui-foundation/surface/typescript/packages/renderer-web/licenses/LUCIDE-LICENSE.txt": [
        "atlas/catalog/assets/LUCIDE-LICENSE.txt",
        "ui-foundation/android/sdk-renderer-compose/LUCIDE-LICENSE.txt",
        "ui-foundation/ios/LittlePressSDK/LUCIDE-LICENSE.txt",
    ],
}


@pytest.mark.parametrize(
    ("canonical", "copy"),
    [(canonical, copy) for canonical, copies in COPIES.items() for copy in copies],
)
def test_legal_copy_matches_its_canonical_file(canonical: str, copy: str) -> None:
    assert (REPO / copy).read_bytes() == (REPO / canonical).read_bytes(), (
        f"{copy} differs from {canonical}; update both together."
    )
