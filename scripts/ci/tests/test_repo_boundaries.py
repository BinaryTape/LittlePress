from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path
from types import ModuleType

import pytest


REAL_REPO_ROOT = Path(__file__).resolve().parents[3]
REAL_MANIFEST = REAL_REPO_ROOT / "docs/architecture/module-boundaries.toml"
MODULE_MANIFEST = REAL_MANIFEST.read_text(encoding="utf-8")


@pytest.fixture
def boundaries(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    script = Path(__file__).resolve().parents[1] / "check-repo-boundaries.py"
    spec = importlib.util.spec_from_file_location("repo_boundaries", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    # Under a folder named like an ignored one, as on a Linux runner (/tmp/pytest-of-...) or in a
    # worktree under /tmp: the check must still see every file inside the checkout.
    root = tmp_path / "tmp" / "checkout"
    manifest = root / "docs/architecture/module-boundaries.toml"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(MODULE_MANIFEST, encoding="utf-8")
    for config in module.tomllib.loads(MODULE_MANIFEST)["modules"].values():
        (root / config["root"]).mkdir(parents=True, exist_ok=True)
        for owned_root in config.get("owned_roots", []):
            (root / owned_root).mkdir(parents=True, exist_ok=True)
        for typescript_root in config["typescript_roots"]:
            workspace = root / typescript_root
            workspace.mkdir(parents=True, exist_ok=True)
            (workspace / "package.json").write_text("{}\n", encoding="utf-8")
            (workspace / "pnpm-lock.yaml").write_text("{}\n", encoding="utf-8")
            (workspace / "pnpm-workspace.yaml").write_text("{}\n", encoding="utf-8")
        # A member package lives outside its workspace, which lists it by relative path.
        for member_root in config.get("typescript_member_roots", []):
            (root / member_root).mkdir(parents=True, exist_ok=True)
            workspace = root / config["typescript_roots"][0]
            entry = os.path.relpath(root / member_root, workspace)
            (workspace / "pnpm-workspace.yaml").write_text(
                f'packages:\n  - "packages/*"\n  - "{entry}"\n', encoding="utf-8"
            )
        for python_root in config["python_roots"]:
            (root / python_root).mkdir(parents=True, exist_ok=True)
        for javascript_root in config["javascript_roots"]:
            (root / javascript_root).mkdir(parents=True, exist_ok=True)

    for config in module.tomllib.loads(MODULE_MANIFEST).get("applications", {}).values():
        (root / config["root"]).mkdir(parents=True, exist_ok=True)
        for composition_file in config.get("composition_files", []):
            path = root / composition_file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("// composition root\n", encoding="utf-8")

    workflow = root / ".github/workflows/checks.yml"
    workflow.parent.mkdir(parents=True)
    workflow.write_text(
        "run: ./scripts/ci/core.sh\nrun: ./scripts/ci/android.sh\nrun: ./scripts/ci/apple.sh\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(module, "REPO_ROOT", root)
    monkeypatch.setattr(module, "BOUNDARY_MANIFEST", manifest)
    monkeypatch.setattr(module, "FOUNDATION_ROOT", root / "ui-foundation/surface")
    monkeypatch.setattr(module, "LEGACY_SHARED_ROOT", root / "shared")
    return module


def test_flat_checkout_uses_its_own_workflow(boundaries: ModuleType) -> None:
    assert boundaries.collect_failures() == []
    workflow = boundaries.REPO_ROOT / ".github/workflows/checks.yml"
    workflow.unlink()
    assert boundaries.collect_failures()


def test_atlas_check_installs_lab_dependencies_before_catalog_verification() -> None:
    # scripts/ci/check.sh delegates to scripts/ci/core.sh for this part of the gate; the
    # foundation-before-atlas ordering now lives there.
    core_check = (REAL_REPO_ROOT / "scripts/ci/core.sh").read_text(encoding="utf-8")
    atlas_check = (REAL_REPO_ROOT / "atlas/scripts/check.sh").read_text(encoding="utf-8")
    foundation_check = (REAL_REPO_ROOT / "ui-foundation/surface/scripts/check.sh").read_text(
        encoding="utf-8"
    )

    foundation_module = '"$REPO_ROOT/ui-foundation/surface/scripts/check.sh"'
    atlas_module = '"$REPO_ROOT/atlas/scripts/check.sh"'
    assert core_check.index(foundation_module) < core_check.index(atlas_module)
    assert 'atlas/scripts/export-catalog.sh' not in core_check
    assert "corepack pnpm test" in foundation_check
    workspace = REAL_REPO_ROOT / "ui-foundation/surface/typescript"
    package_scripts = json.loads((workspace / "package.json").read_text())["scripts"]
    assert package_scripts["test"] == "corepack pnpm --recursive test"
    for package in ("contracts", "renderer-web"):
        scripts = json.loads((workspace / "packages" / package / "package.json").read_text())["scripts"]
        assert "corepack pnpm run build" in scripts["test"]
    install = 'corepack pnpm --dir "$MODULE_ROOT/catalog/lab" install --frozen-lockfile'
    verify = '"$MODULE_ROOT/scripts/export-catalog.sh" --verify'
    assert atlas_check.index(install) < atlas_check.index(verify)


def test_harness_source_is_allowed_only_inside_its_declared_root(boundaries: ModuleType) -> None:
    adapter = boundaries.REPO_ROOT / "integrations/typescript/sample"
    adapter.mkdir(parents=True)
    (adapter / "adapter.ts").write_text("export {};\n", encoding="utf-8")
    assert boundaries.collect_failures() == []
    stray = boundaries.REPO_ROOT / "services/adapter.ts"
    stray.parent.mkdir()
    stray.write_text("export {};\n", encoding="utf-8")
    assert any("outside the TypeScript roots" in failure for failure in boundaries.collect_failures())


def test_another_checkout_inside_this_one_is_not_checked(boundaries: ModuleType) -> None:
    worktree = boundaries.REPO_ROOT / ".worktrees/other"
    for name in ("package.json", "pyproject.toml", "services/adapter.ts", "generation/src/leak.py"):
        (worktree / name).parent.mkdir(parents=True, exist_ok=True)
        (worktree / name).write_text("{}\n", encoding="utf-8")
    # Git marks a worktree with a `.git` file. Without one, this is a stray folder like any other.
    assert any(".worktrees/other/" in failure for failure in boundaries.collect_failures())
    (worktree / ".git").write_text("gitdir: ../../.git/worktrees/other\n", encoding="utf-8")
    assert boundaries.collect_failures() == []


def test_dependencies_and_builds_are_not_checked(boundaries: ModuleType) -> None:
    for folder in ("node_modules", "build", ".venv"):
        installed = boundaries.REPO_ROOT / "services" / folder / "library/index.js"
        installed.parent.mkdir(parents=True)
        installed.write_text("export {};\n", encoding="utf-8")
    assert boundaries.collect_failures() == []


def test_a_workspace_member_outside_its_workspace_is_allowed_when_listed(
    boundaries: ModuleType,
) -> None:
    member = boundaries.REPO_ROOT / "ui-foundation/aegis/runtime"
    (member / "package.json").write_text("{}\n", encoding="utf-8")
    (member / "src").mkdir()
    (member / "src/index.ts").write_text("export {};\n", encoding="utf-8")
    assert boundaries.collect_failures() == []
    assert boundaries.owner_for(member / "src/index.ts", boundaries.load_modules()) == "ui-foundation"

    workspace_file = boundaries.REPO_ROOT / "ui-foundation/surface/typescript/pnpm-workspace.yaml"
    workspace_file.write_text('packages:\n  - "packages/*"\n', encoding="utf-8")
    assert any(
        "ui-foundation/aegis/runtime is a TypeScript member root" in failure
        for failure in boundaries.collect_failures()
    )


def test_a_package_next_to_a_member_root_is_still_rejected(boundaries: ModuleType) -> None:
    stray = boundaries.REPO_ROOT / "ui-foundation/aegis/spec/package.json"
    stray.write_text("{}\n", encoding="utf-8")
    assert any("outside the TypeScript roots" in failure for failure in boundaries.collect_failures())


def test_a_nested_owned_root_is_named_by_its_full_path(boundaries: ModuleType) -> None:
    nested = "relocated/aegis-check"
    (boundaries.REPO_ROOT / nested).mkdir(parents=True)
    boundaries.BOUNDARY_MANIFEST.write_text(
        MODULE_MANIFEST.replace('root = "generation"', f'root = "generation"\nowned_roots = ["{nested}"]'),
        encoding="utf-8",
    )
    source = boundaries.REPO_ROOT / "playground/service/src/leak.py"
    source.parent.mkdir(parents=True)
    source.write_text(f'path = "../../../{nested}/dist"\n', encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(f"names sibling source root {nested!r}" in failure for failure in failures)
    # A directory of the consumer's own that merely shares the last name is not a sibling root.
    source.write_text('path = "../aegis-check/dist"\n', encoding="utf-8")
    assert boundaries.collect_failures() == []


def test_root_node_workspace_remains_disallowed(boundaries: ModuleType) -> None:
    (boundaries.REPO_ROOT / "package.json").write_text("{}\n", encoding="utf-8")
    assert boundaries.collect_failures()


def test_old_wrapper_working_directory_is_rejected(boundaries: ModuleType) -> None:
    workflow = boundaries.REPO_ROOT / ".github/workflows/checks.yml"
    workflow.write_text(
        "working-directory: repo\n"
        "run: ./scripts/ci/core.sh\nrun: ./scripts/ci/android.sh\nrun: ./scripts/ci/apple.sh\n",
        encoding="utf-8",
    )
    assert boundaries.collect_failures()


def test_a_ci_script_may_be_execed(boundaries: ModuleType) -> None:
    workflow = boundaries.REPO_ROOT / ".github/workflows/checks.yml"
    workflow.write_text(
        "run: ./scripts/ci/core.sh\nrun: ./scripts/ci/android.sh\nrun: exec ./scripts/ci/apple.sh\n",
        encoding="utf-8",
    )
    assert boundaries.collect_failures() == []
    workflow.write_text("run: ./scripts/ci/core.sh\nrun: ./scripts/ci/android.sh\n", encoding="utf-8")
    assert any("run: ./scripts/ci/apple.sh" in failure for failure in boundaries.collect_failures())


def test_shared_directory_cannot_return(boundaries: ModuleType) -> None:
    boundaries.LEGACY_SHARED_ROOT.mkdir(parents=True)
    assert any("shared/ must not return" in failure for failure in boundaries.collect_failures())


def test_public_wire_catalog_can_belong_to_foundation(boundaries: ModuleType) -> None:
    atlas_catalog = boundaries.FOUNDATION_ROOT / "littlepress-atlas-catalog.json"
    atlas_catalog.write_text("{}\n", encoding="utf-8")
    assert boundaries.collect_failures() == []


def test_secondary_owned_root_maps_to_foundation(boundaries: ModuleType) -> None:
    mobile_source = boundaries.REPO_ROOT / "ui-foundation/ios/example.swift"
    assert boundaries.owner_for(mobile_source, boundaries.load_modules()) == "ui-foundation"


@pytest.mark.parametrize(
    ("path", "content"),
    [
        ("python/src/littlepress_contracts/leak.py", "from littlepress_inference import private\n"),
        (
            "typescript/packages/contracts/src/bindings.ts",
            "// The Python twin is generation/src/littlepress_generation/lpml/catalog_bindings.py.\n",
        ),
        ("scripts/leak.mjs", "// littlepress_generation.lpml owns the compiler.\n"),
    ],
)
def test_foundation_cannot_name_generation_internals(
    boundaries: ModuleType, path: str, content: str
) -> None:
    source = boundaries.FOUNDATION_ROOT / path
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(content, encoding="utf-8")
    assert any("private source marker" in failure for failure in boundaries.collect_failures())


def test_foundation_json_can_reference_the_public_catalog_id(boundaries: ModuleType) -> None:
    fixture = boundaries.FOUNDATION_ROOT / "contracts/fixtures/leak.json"
    fixture.parent.mkdir(parents=True)
    fixture.write_text(
        '{"catalog": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"}\n',
        encoding="utf-8",
    )
    assert boundaries.collect_failures() == []


def test_foundation_cannot_read_atlas_catalog_sources(boundaries: ModuleType) -> None:
    fixture = boundaries.FOUNDATION_ROOT / "scripts/leak.mjs"
    fixture.parent.mkdir(parents=True, exist_ok=True)
    fixture.write_text('readFile("../atlas/catalog/private.json")\n', encoding="utf-8")
    assert any("private source marker" in failure for failure in boundaries.collect_failures())


@pytest.mark.parametrize(
    "source_reference",
    [
        "../../../ui-foundation/surface/contracts/catalog/icons/runtime-icons.json",
        "../../../ui-foundation/surface/scripts/catalog-styles.mjs",
    ],
)
def test_atlas_runtime_reads_foundation_artifacts_not_sources(
    boundaries: ModuleType, source_reference: str
) -> None:
    fixture = boundaries.REPO_ROOT / "atlas/catalog/leak.mjs"
    fixture.parent.mkdir(parents=True, exist_ok=True)
    fixture.write_text(f'import "{source_reference}";\n', encoding="utf-8")

    failures = boundaries.collect_failures()
    assert any("must read a generated Foundation artifact" in failure for failure in failures)


def test_atlas_owns_lucide_authoring_corpus_and_generator() -> None:
    corpus = REAL_REPO_ROOT / "atlas/catalog/icons/lucide-authoring-source-1.33.0.json"
    generator = REAL_REPO_ROOT / "atlas/retrieval/scripts/generate_icon_catalog_source.py"
    assert corpus.is_file()
    assert generator.is_file()
    spec = importlib.util.spec_from_file_location("generate_icon_catalog_source", generator)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.default_output() == corpus
    assert not (
        REAL_REPO_ROOT
        / "ui-foundation/surface/contracts/catalog/icons/lucide-authoring-source-1.33.0.json"
    ).exists()
    assert not (REAL_REPO_ROOT / "ui-foundation/surface/scripts/generate-icon-catalog-source.py").exists()


def test_manifest_rejects_a_disallowed_local_code_dependency(boundaries: ModuleType) -> None:
    package = boundaries.REPO_ROOT / "integrations/typescript/package.json"
    package.write_text(
        '{"dependencies":{"private-generation":"file:../../generation"}}\n',
        encoding="utf-8",
    )
    failures = boundaries.collect_failures()
    assert any(
        "integrations cannot depend on generation" in failure for failure in failures
    )


def test_manifest_allows_only_the_public_generation_answer_package(boundaries: ModuleType) -> None:
    answer = boundaries.REPO_ROOT / "generation/answer"
    answer.mkdir(parents=True, exist_ok=True)
    package = boundaries.REPO_ROOT / "integrations/typescript/package.json"
    package.write_text(
        '{"dependencies":{"@littlepress/generation-answer":"link:../../generation/answer"}}\n',
        encoding="utf-8",
    )
    failures = boundaries.collect_failures()
    assert not any("cannot depend on generation" in failure for failure in failures)
    package.write_text(
        '{"dependencies":{"@littlepress/generation-answer":"link:../../generation/answer",'
        '"private-generation":"file:../../generation/typeset"}}\n',
        encoding="utf-8",
    )
    failures = boundaries.collect_failures()
    assert any(
        "integrations cannot depend on generation" in failure for failure in failures
    )


def test_runtime_source_cannot_name_a_sibling_source_path(boundaries: ModuleType) -> None:
    source = boundaries.REPO_ROOT / "playground/service/src/leak.py"
    source.parent.mkdir(parents=True)
    source.write_text('path = "../../../atlas/catalog/generated"\n', encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any("names sibling source root 'atlas'" in failure for failure in failures)


def test_vite_config_cannot_mount_a_sibling_source_root(boundaries: ModuleType) -> None:
    config = boundaries.REPO_ROOT / "playground/web/vite.config.ts"
    config.write_text('const root = "../../atlas/catalog"\n', encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any("names sibling source root 'atlas'" in failure for failure in failures)


def test_python_can_import_only_a_declared_module_api(boundaries: ModuleType) -> None:
    source = boundaries.REPO_ROOT / "server/api/src/littlepress_api/leak.py"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text("from littlepress_inference import config\n", encoding="utf-8")

    failures = boundaries.collect_failures()
    assert any("imports private Python package 'littlepress_inference'" in failure for failure in failures)

    source.write_text(
        "import littlepress_generation\nfrom littlepress_generation import CancellationSignal\n",
        encoding="utf-8",
    )
    assert boundaries.collect_failures() == []


@pytest.mark.parametrize(
    ("path", "content", "expected"),
    [
        (
            "server/api/src/littlepress_api/leak.py",
            "from littlepress_generation.widget.generator import CommercialSurfaceGenerator\n",
            "imports littlepress_generation.widget.generator from generation, whose Module API "
            "is the top level of 'littlepress_generation' only",
        ),
        (
            "server/api/src/littlepress_api/leak.py",
            "import littlepress_generation.lpml\n",
            "imports littlepress_generation.lpml from generation",
        ),
        (
            "server/api/src/littlepress_api/leak.py",
            "# littlepress_generation.workflows decides the layout.\n",
            "names 'littlepress_generation.workflows', internal to generation",
        ),
        (
            "server/api/src/littlepress_api/leak.py",
            'PATCH = "littlepress_generation.widget.generator.build_surface_authoring_client"\n',
            "names 'littlepress_generation.widget', internal to generation",
        ),
        (
            "server/api/src/littlepress_api/leak.py",
            "# Mirrors generation/src/littlepress_generation/lpml/parser.py.\n",
            "names 'littlepress_generation/lpml', internal to generation",
        ),
        (
            "playground/web/src/leak.ts",
            "// Same rule as littlepress_generation.lpml.authoring.\n",
            "names 'littlepress_generation.lpml', internal to generation",
        ),
    ],
)
def test_other_modules_use_only_the_top_level_of_littlepress_generation(
    boundaries: ModuleType, path: str, content: str, expected: str
) -> None:
    """Below the top level is the engine: refused in another module's runtime source, comments
    and strings included, as the private engine package was before the merge."""
    source = boundaries.REPO_ROOT / path
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(content, encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(expected in failure for failure in failures), failures


def test_generation_itself_and_other_modules_tests_may_reach_its_submodules(
    boundaries: ModuleType,
) -> None:
    """Inside generation/ anything goes. A test of another module is outside the runtime check
    (the Cloud tests patch the generator module), as tests and documentation always were."""
    engine = boundaries.REPO_ROOT / "generation/src/littlepress_generation/workflows/leak.py"
    engine.parent.mkdir(parents=True, exist_ok=True)
    engine.write_text(
        "from littlepress_generation.core import generator\n"
        "from littlepress_generation.lpml import parser\n",
        encoding="utf-8",
    )
    cloud_test = boundaries.REPO_ROOT / "server/api/tests/test_leak.py"
    cloud_test.parent.mkdir(parents=True, exist_ok=True)
    cloud_test.write_text(
        "from littlepress_generation.core import generator as generator_module\n",
        encoding="utf-8",
    )
    assert boundaries.collect_failures() == []


def test_top_level_only_must_be_a_boolean(boundaries: ModuleType) -> None:
    manifest = boundaries.BOUNDARY_MANIFEST
    manifest.write_text(
        manifest.read_text(encoding="utf-8").replace(
            "python_api_top_level_only = true", 'python_api_top_level_only = "yes"', 1
        ),
        encoding="utf-8",
    )
    assert any(
        "python_api_top_level_only must be true or false" in failure
        for failure in boundaries.collect_failures()
    )


def test_a_foundation_sdk_module_cannot_name_the_private_atlas_artifact(
    boundaries: ModuleType,
) -> None:
    """The whole point of the sample exception: it must not leak into the shipped SDKs."""
    source = (
        boundaries.REPO_ROOT
        / "ui-foundation/android/sdk-renderer-compose/src/commonMain/kotlin/leak.kt"
    )
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text("import ai.littlepress.atlas.compose.AtlasStaticExtension\n", encoding="utf-8")

    failures = boundaries.collect_failures()
    assert any(
        "does not declare atlas as a code dependency" in failure for failure in failures
    ), failures


def test_a_foundation_sdk_module_cannot_name_the_private_atlas_swift_module(
    boundaries: ModuleType,
) -> None:
    source = boundaries.REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Sources/LittlePressSwiftUI/Leak.swift"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text("import LittlePressAtlasSwiftUI\n", encoding="utf-8")

    failures = boundaries.collect_failures()
    assert any(
        "does not declare atlas as a code dependency" in failure for failure in failures
    ), failures


def test_the_android_sample_no_longer_names_the_private_atlas_artifact(
    boundaries: ModuleType,
) -> None:
    """Atlas ships inside sdk-renderer-compose now; the sample draws it through the default registry."""
    source = boundaries.REPO_ROOT / "ui-foundation/android/demo-app/src/main/kotlin/Host.kt"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text("import ai.littlepress.atlas.compose.AtlasStaticExtension\n", encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(
        "names ai.littlepress.atlas, but 'android-widget-sample' does not declare atlas" in failure
        for failure in failures
    ), failures
    source.unlink()

    gradle = boundaries.REPO_ROOT / "ui-foundation/android/settings.gradle.kts"
    gradle.write_text('includeGroup("ai.littlepress.atlas")\n', encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(
        "names ai.littlepress.atlas, but 'ui-foundation' does not declare atlas" in failure
        for failure in failures
    ), failures

    # The removed Atlas Compose build was reached by path, without naming its group.
    gradle.write_text(
        'maven { url = uri("../../atlas/renderer-compose/build/preview-maven") }\n', encoding="utf-8"
    )
    failures = boundaries.collect_failures()
    assert any(
        "names atlas/renderer-compose, but 'ui-foundation' does not declare atlas" in failure
        for failure in failures
    ), failures


def test_the_ios_sample_no_longer_names_the_private_atlas_swift_module(
    boundaries: ModuleType,
) -> None:
    """Atlas ships inside LittlePressSwiftUI now; the sample draws it through the default registry."""
    swift = boundaries.REPO_ROOT / "ui-foundation/ios/DemoApp/Sources/Host.swift"
    swift.parent.mkdir(parents=True, exist_ok=True)
    swift.write_text("import LittlePressAtlasSwiftUI\n", encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(
        "'ios-widget-sample' does not declare atlas" in failure for failure in failures
    ), failures


def test_an_application_entry_is_validated_rather_than_trusted(boundaries: ModuleType) -> None:
    manifest = boundaries.BOUNDARY_MANIFEST
    original = manifest.read_text(encoding="utf-8")

    # Replace the demo app's whole dependency list, whatever it holds today, so the test does
    # not silently pass on an unchanged manifest when someone adds a dependency.
    typo, replaced = re.subn(
        r'(root = "ui-foundation/android/demo-app"\ncode_dependencies = )\[[^\]]*\]',
        r'\1["atlas-typo"]',
        original,
        count=1,
    )
    assert replaced == 1
    manifest.write_text(typo, encoding="utf-8")
    assert any("unknown code dependency" in failure for failure in boundaries.collect_failures())

    manifest.write_text(
        original.replace('root = "ui-foundation/android/demo-app"', 'root = "ui-foundation/android/not-here"', 1),
        encoding="utf-8",
    )
    assert any("missing or invalid root" in failure for failure in boundaries.collect_failures())

    manifest.write_text(original.replace("[applications.", "[application.", 1), encoding="utf-8")
    assert any("unknown table" in failure for failure in boundaries.collect_failures())


def _top_level_exports(boundaries: ModuleType) -> None:
    """A stand-in for the engine's top level: it exports ReportGenerator and nothing else."""
    init = boundaries.REPO_ROOT / "generation/src/littlepress_generation/__init__.py"
    init.parent.mkdir(parents=True, exist_ok=True)
    init.write_text('__all__ = ["ReportGenerator"]\n', encoding="utf-8")


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ("from littlepress_generation import core\n", "takes littlepress_generation.core"),
        (
            "import littlepress_generation as engine\n\nGENERATOR = engine.core.generator\n",
            "takes littlepress_generation.core",
        ),
        (
            "import littlepress_generation\n\nPARSER = littlepress_generation.lpml\n",
            "littlepress_generation.lpml",
        ),
    ],
)
def test_a_submodule_reached_through_the_top_level_is_still_internal(
    boundaries: ModuleType, content: str, expected: str
) -> None:
    """The top level means the names it exports in __all__, not whatever is importable from it."""
    _top_level_exports(boundaries)
    source = boundaries.REPO_ROOT / "server/api/src/littlepress_api/leak.py"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(content, encoding="utf-8")
    failures = boundaries.collect_failures()
    assert any(expected in failure for failure in failures), failures


def test_exported_names_read_through_the_package_are_the_top_level(boundaries: ModuleType) -> None:
    """`import littlepress_generation` then `littlepress_generation.ReportGenerator`, or under an
    alias, is the everyday way to use the public API."""
    _top_level_exports(boundaries)
    source = boundaries.REPO_ROOT / "server/api/src/littlepress_api/uses_top_level.py"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(
        "import littlepress_generation\n"
        "import littlepress_generation as engine\n\n"
        "REPORTS = littlepress_generation.ReportGenerator\n"
        "WIDGETS = engine.ReportGenerator\n",
        encoding="utf-8",
    )
    assert boundaries.collect_failures() == []
