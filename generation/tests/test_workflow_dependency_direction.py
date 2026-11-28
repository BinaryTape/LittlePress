"""Report and Answer are built on the Widget compiler; the Widget workflow depends on neither.

What two workflows both need goes in a shared module (``core/question_material.py``),
so the dependency keeps one direction and a workflow can be read without the others.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

import littlepress_generation

PACKAGE_ROOT = Path(littlepress_generation.__file__).resolve().parent

#: The modules of each workflow, and the import prefixes it may not reach.
FORBIDDEN: dict[str, tuple[str, ...]] = {
    "widget": (
        "littlepress_generation.report",
        "littlepress_generation.answer",
    ),
    "answer": (
        "littlepress_generation.report",
    ),
}


def _imported_modules(path: Path) -> set[str]:
    """Every module a file imports, with relative imports resolved to their full name."""
    package = ".".join(path.relative_to(PACKAGE_ROOT.parent).with_suffix("").parts[:-1])
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = package.split(".")
            if node.level:
                base = base[: len(base) - (node.level - 1)]
                module = ".".join(base + ([node.module] if node.module else []))
            else:
                module = node.module or ""
            found.add(module)
            found.update(f"{module}.{alias.name}" for alias in node.names)
    return found


def _reaches(module: str, prefix: str) -> bool:
    return module == prefix or module.startswith(prefix + ".")


@pytest.mark.parametrize("workflow", sorted(FORBIDDEN))
def test_a_workflow_does_not_import_the_ones_built_on_it(workflow: str) -> None:
    offenders = [
        f"{path.relative_to(PACKAGE_ROOT)} imports {module}"
        for path in sorted((PACKAGE_ROOT / workflow).rglob("*.py"))
        for module in sorted(_imported_modules(path))
        for prefix in FORBIDDEN[workflow]
        if _reaches(module, prefix)
    ]
    assert offenders == []


def test_relative_imports_are_resolved_before_they_are_checked() -> None:
    """The check would pass vacuously if ``from ..report import x`` were read as-is."""
    sample = PACKAGE_ROOT / "widget" / "knowledge.py"
    assert "littlepress_generation.core.question_material" in _imported_modules(sample)
