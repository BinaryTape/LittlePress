from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from zipfile import ZipFile

import pytest


@pytest.fixture(scope="module")
def boundary() -> ModuleType:
    script = Path(__file__).resolve().parents[1] / "check-contract-wheel-boundary.py"
    spec = importlib.util.spec_from_file_location("contract_wheel_boundary", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    "entry",
    [
        "littlepress_foundation/contracts/specs/guide.json",
        "littlepress_foundation/README.md",
        "littlepress_ui_foundation-0.0.4.dist-info/METADATA",
    ],
)
def test_private_lpml_guidance_cannot_hide_in_package_text(
    boundary: ModuleType, tmp_path: Path, entry: str
) -> None:
    wheel = tmp_path / "leaked-guide.whl"
    with ZipFile(wheel, "w") as archive:
        archive.writestr(entry, '{"guide":"<ui-surface>private grammar</ui-surface>"}')
    with pytest.raises(SystemExit, match="compiler implementation text"):
        boundary.check(wheel, boundary.FORBIDDEN_FOUNDATION_PATHS)


def test_public_intermediate_types_remain_allowed(
    boundary: ModuleType, tmp_path: Path
) -> None:
    wheel = tmp_path / "public-types.whl"
    with ZipFile(wheel, "w") as archive:
        archive.writestr(
            "littlepress_foundation/contracts/specs/schema.json",
            '{"types":["AuthoringDocument","SurfaceIR"],"component":"lp.text"}',
        )
    boundary.check(wheel, boundary.FORBIDDEN_FOUNDATION_PATHS)
