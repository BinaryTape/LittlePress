#!/usr/bin/env python3

from __future__ import annotations

import ast
import os
import sys
import json
import re
import tomllib
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
FOUNDATION_ROOT = REPO_ROOT / "ui-foundation/surface"
BOUNDARY_MANIFEST = REPO_ROOT / "docs/architecture/module-boundaries.toml"
LEGACY_SHARED_ROOT = REPO_ROOT / "shared"

PACKAGE_FILENAMES = {"package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"}

IGNORED_PARTS = {
    ".git",
    # CI orchestration, not product source: a path filter in .github/ci-paths.yml is not a
    # code dependency on another module, and .github/ belongs to no module.
    ".github",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    "build",
    # SwiftPM's build directory (git-ignored), which copies package resources such as the
    # on-device Aegis checker bundle.
    ".build",
    "dist",
    "node_modules",
    "tmp",
    "__pycache__",
}

JS_SUFFIXES = {".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"}
# Every place a build or a source file can name private Atlas on a mobile platform.
ATLAS_SCAN_SUFFIXES = {".kt", ".kts", ".swift", ".yml"}
ATLAS_COORDINATES = (
    "ai.littlepress.atlas",
    "LittlePressAtlasSwiftUI",
    "atlas/renderer-compose",
    "atlas/renderer-swiftui",
)
DOCUMENT_KEYS = {"version", "modules", "applications"}
APPLICATION_KEYS = {"root", "code_dependencies", "artifact_dependencies", "composition_files"}
FOUNDATION_SCAN_SUFFIXES = {".json", ".mjs", ".py", ".ts", ".tsx"}
RUNTIME_SCAN_SUFFIXES = {".cjs", ".js", ".jsx", ".mjs", ".py", ".ts", ".tsx"}
# Foundation is also refused every internal Python name of another module (see
# python_internal_references), which module-boundaries.toml registers rather than this list.
FOUNDATION_PRIVATE_MARKERS = (
    "from littlepress_atlas",
    "import littlepress_atlas",
    "atlas/catalog/",
    "shared/catalog-gen",
    "web/catalog",
)
ATLAS_FOUNDATION_SOURCE_MARKERS = (
    "ui-foundation/surface/contracts/catalog/icons/runtime-icons.json",
    "ui-foundation/surface/scripts/",
)


def is_ignored(path: Path) -> bool:
    """Whether a path sits in a folder no module owns. Only the part inside the checkout counts:
    a checkout that itself lives under /tmp or a build folder (a git worktree, a Linux CI temp
    directory) is still checked in full, instead of every file being skipped and the check
    passing on nothing."""
    try:
        parts = path.relative_to(REPO_ROOT).parts
    except ValueError:
        parts = path.parts
    return any(part in IGNORED_PARTS for part in parts)


def is_under(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
    except ValueError:
        return False
    return True


def relative(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def load_document() -> dict[str, object]:
    document = tomllib.loads(BOUNDARY_MANIFEST.read_text(encoding="utf-8"))
    if document.get("version") != 1 or not isinstance(document.get("modules"), dict):
        raise ValueError("module-boundaries.toml must declare version = 1 and a modules table.")
    unknown = sorted(set(document) - DOCUMENT_KEYS)
    if unknown:
        # A mistyped table would otherwise sit in the manifest looking enforced.
        raise ValueError(f"module-boundaries.toml has unknown table(s) {unknown}.")
    return document


def load_modules() -> dict[str, dict[str, object]]:
    modules = load_document()["modules"]
    assert isinstance(modules, dict)
    return modules


def load_applications(document: dict[str, object]) -> dict[str, dict[str, object]]:
    """Composition roots that assemble modules into a product.

    An application may consume a private module that no SDK is allowed to touch, so each one
    is enumerated here and checked like a module rather than trusted as prose in a doc.
    """
    applications = document.get("applications", {})
    if not isinstance(applications, dict):
        raise ValueError("module-boundaries.toml applications must be a table.")
    for name, config in applications.items():
        if not isinstance(config, dict):
            raise ValueError(f"Application {name!r} must be a table.")
        unknown = sorted(set(config) - APPLICATION_KEYS)
        if unknown:
            raise ValueError(f"Application {name!r} has unknown key(s) {unknown}.")
        for key in ("code_dependencies", "artifact_dependencies", "composition_files"):
            values = config.get(key, [])
            if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
                raise ValueError(f"Application {name!r} {key} must be a list of strings.")
    return applications


def application_roots(config: dict[str, object]) -> tuple[Path, ...]:
    root = config.get("root")
    if not isinstance(root, str):
        return ()
    files = config.get("composition_files", [])
    assert isinstance(files, list)
    return (REPO_ROOT / root, *(REPO_ROOT / value for value in files))


def application_for(path: Path, applications: dict[str, dict[str, object]]) -> str | None:
    """The composition root owning `path`, which overrides the module owning the directory."""
    resolved = path.resolve()
    for name, config in applications.items():
        for root in application_roots(config):
            resolved_root = root.resolve()
            if resolved == resolved_root or is_under(resolved, resolved_root):
                return name
    return None


def module_roots(config: dict[str, object]) -> tuple[Path, ...]:
    root = config.get("root")
    owned_roots = config.get("owned_roots", [])
    if not isinstance(root, str):
        return ()
    if not isinstance(owned_roots, list) or not all(
        isinstance(value, str) for value in owned_roots
    ):
        raise ValueError("Every module owned_roots entry must be a list of paths.")
    return tuple(REPO_ROOT / value for value in (root, *owned_roots))


def configured_roots(
    modules: dict[str, dict[str, object]], key: str
) -> tuple[Path, ...]:
    roots: list[Path] = []
    for config in modules.values():
        values = config.get(key, [])
        if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
            raise ValueError(f"Every module {key} entry must be a list of paths.")
        roots.extend(REPO_ROOT / value for value in values)
    return tuple(roots)


def owner_for(path: Path, modules: dict[str, dict[str, object]]) -> str | None:
    resolved = path.resolve()
    matches = [
        name
        for name, config in modules.items()
        if any(is_under(resolved, root.resolve()) for root in module_roots(config))
    ]
    return matches[0] if len(matches) == 1 else None


def allowed_code_dependency(
    consumer: str,
    provider: str,
    modules: dict[str, dict[str, object]],
    target: Path | None = None,
) -> bool:
    """Whether consumer may depend on provider.

    A whole-module allowance lives in ``code_dependencies``. ``code_dependency_packages`` narrows
    an edge to named package roots of the provider; it only admits a local ``file:``/``link:``/uv
    path ``target`` that resolves inside one of them.
    """
    if consumer == provider:
        return True
    dependencies = modules[consumer].get("code_dependencies", [])
    if isinstance(dependencies, list) and provider in dependencies:
        return True
    packages = modules[consumer].get("code_dependency_packages", {})
    roots = packages.get(provider, []) if isinstance(packages, dict) else []
    return target is not None and any(
        is_under(target, (REPO_ROOT / root).resolve()) for root in roots
    )


def python_package_owners(
    modules: dict[str, dict[str, object]],
) -> tuple[dict[str, str], dict[str, frozenset[str]]]:
    owners: dict[str, str] = {}
    public_by_owner: dict[str, frozenset[str]] = {}
    for owner, config in modules.items():
        public = config.get("python_api_packages", [])
        private = config.get("python_private_packages", [])
        if not isinstance(public, list) or not all(isinstance(value, str) for value in public):
            raise ValueError(f"Module {owner!r} python_api_packages must be a list of names.")
        if not isinstance(private, list) or not all(isinstance(value, str) for value in private):
            raise ValueError(f"Module {owner!r} python_private_packages must be a list of names.")
        public_by_owner[owner] = frozenset(public)
        for package in (*public, *private):
            existing = owners.get(package)
            if existing is not None:
                raise ValueError(
                    f"Python package {package!r} is owned by both {existing!r} and {owner!r}."
                )
            owners[package] = owner
    return owners, public_by_owner


def python_top_level_only(modules: dict[str, dict[str, object]]) -> frozenset[str]:
    """Owners whose Python API packages other modules may import at the top level only."""
    owners: set[str] = set()
    for owner, config in modules.items():
        value = config.get("python_api_top_level_only", False)
        if not isinstance(value, bool):
            raise ValueError(f"Module {owner!r} python_api_top_level_only must be true or false.")
        if value:
            owners.add(owner)
    return frozenset(owners)


def python_public_names(
    modules: dict[str, dict[str, object]], top_level_only: frozenset[str]
) -> dict[str, frozenset[str]]:
    """Per top-level-only API package, the names its `__init__.py` exports in `__all__`.

    Another module may use exactly these at the top level (`from littlepress_generation import X`,
    `littlepress_generation.X`); a submodule reached through the top level (`core`) is not one. A
    package without an `__all__` is judged by its import paths only.
    """
    names: dict[str, frozenset[str]] = {}
    for owner in sorted(top_level_only):
        config = modules[owner]
        packages = config.get("python_api_packages", [])
        roots = config.get("python_roots", [])
        assert isinstance(packages, list) and isinstance(roots, list)
        for package in packages:
            init = next(
                (
                    candidate
                    for root in roots
                    for candidate in ((REPO_ROOT / str(root) / "src" / str(package) / "__init__.py"),)
                    if candidate.is_file()
                ),
                None,
            )
            if init is None:
                continue
            exported: list[str] = []
            for node in ast.parse(init.read_text(encoding="utf-8"), filename=str(init)).body:
                if (
                    isinstance(node, ast.Assign)
                    and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets)
                    and isinstance(node.value, (ast.List, ast.Tuple))
                ):
                    exported = [
                        item.value
                        for item in node.value.elts
                        if isinstance(item, ast.Constant) and isinstance(item.value, str)
                    ]
            if exported:
                names[str(package)] = frozenset(exported)
    return names


def python_internal_references(
    modules: dict[str, dict[str, object]], top_level_only: frozenset[str]
) -> dict[str, re.Pattern[str]]:
    """Per owner, the Python names another module's source may not contain, comments included.

    A private package, in any form, and, for an owner whose API packages are public at their top
    level only, any name or path below that top level: `littlepress_generation.core`,
    `littlepress_generation/core`, and attribute access such as `littlepress_generation.X` too.
    The top level itself (`import littlepress_generation`, `from littlepress_generation import X`)
    stays allowed.
    """
    references: dict[str, re.Pattern[str]] = {}
    for owner, config in modules.items():
        private = config.get("python_private_packages", [])
        public = config.get("python_api_packages", []) if owner in top_level_only else []
        assert isinstance(private, list) and isinstance(public, list)
        alternatives = [rf"\b{re.escape(package)}\b" for package in private]
        alternatives += [rf"\b{re.escape(package)}[./][A-Za-z_]\w*" for package in public]
        if alternatives:
            references[owner] = re.compile("|".join(alternatives))
    return references


def internal_python_reference(
    content: str,
    references: dict[str, re.Pattern[str]],
    consumer: str | None,
    public_names: dict[str, frozenset[str]] | None = None,
) -> tuple[str, str] | None:
    """The first (owner, name) of another module's internal Python names that `content` holds.

    `package.Name` for a name the top-level-only package exports is the top level, not internal.
    """
    for provider, pattern in references.items():
        if provider == consumer:
            continue
        for found in pattern.finditer(content):
            text = found.group(0)
            package, separator, name = text.partition(".")
            if separator and name in (public_names or {}).get(package, frozenset()):
                continue
            return provider, text
    return None


def top_level_misuse(source: str, public_names: dict[str, frozenset[str]], *, label: str) -> list[str]:
    """What a source takes from a top-level-only package beyond its exported names.

    `from littlepress_generation import core`, and `.core` on the package or on any name it was
    imported as (`import littlepress_generation as engine; engine.core`).
    """
    try:
        tree = ast.parse(source, filename=label)
    except SyntaxError:
        return []
    found: list[str] = []
    aliases: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module in public_names:
            for alias in node.names:
                if alias.name != "*" and alias.name not in public_names[node.module]:
                    found.append(f"{node.module}.{alias.name}")
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name in public_names:
                    aliases[alias.asname or alias.name] = alias.name
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Attribute)
            and isinstance(node.value, ast.Name)
            and node.value.id in aliases
            and node.attr not in public_names[aliases[node.value.id]]
        ):
            found.append(f"{aliases[node.value.id]}.{node.attr}")
    return sorted(set(found))


def imported_python_modules(source: str, *, label: str) -> set[str]:
    """Module names a Python source imports: `a.b` for `import a.b` and `from a.b import c`."""
    try:
        tree = ast.parse(source, filename=label)
    except SyntaxError as exc:
        raise ValueError(f"Cannot parse Python source {label}: {exc}") from exc
    modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            modules.add(node.module)
    return modules


def collect_failures() -> list[str]:
    failures: list[str] = []
    try:
        document = load_document()
        modules = load_modules()
        applications = load_applications(document)
        typescript_roots = configured_roots(modules, "typescript_roots")
        # Packages that belong to one of the module's workspaces but live outside its directory.
        typescript_member_roots = configured_roots(modules, "typescript_member_roots")
        javascript_roots = configured_roots(modules, "javascript_roots")
        python_roots = configured_roots(modules, "python_roots")
        python_owners, public_python_packages = python_package_owners(modules)
        top_level_only = python_top_level_only(modules)
        internal_references = python_internal_references(modules, top_level_only)
        public_names = python_public_names(modules, top_level_only)
    except (OSError, ValueError, tomllib.TOMLDecodeError) as exc:
        return [f"Invalid module-boundaries.toml: {exc}"]

    for name, config in modules.items():
        root = config.get("root")
        if not isinstance(root, str) or not (REPO_ROOT / root).is_dir():
            failures.append(f"Module {name!r} has a missing or invalid root {root!r}.")
        try:
            owned_roots = module_roots(config)[1:]
        except ValueError as exc:
            failures.append(f"Module {name!r}: {exc}")
            owned_roots = ()
        for owned_root in owned_roots:
            if not owned_root.is_dir():
                failures.append(
                    f"Module {name!r} has a missing owned root {relative(owned_root)!r}."
                )
        for dependency in config.get("code_dependencies", []):
            if dependency not in modules:
                failures.append(f"Module {name!r} has unknown code dependency {dependency!r}.")
        for dependency in config.get("protocol_dependencies", []):
            if dependency not in modules:
                failures.append(f"Module {name!r} has unknown protocol dependency {dependency!r}.")
        for dependency, roots in config.get("code_dependency_packages", {}).items():
            if dependency not in modules:
                failures.append(f"Module {name!r} has unknown package dependency {dependency!r}.")
            elif dependency in config.get("code_dependencies", []):
                failures.append(
                    f"Module {name!r} lists {dependency!r} in both code_dependencies and "
                    "code_dependency_packages."
                )
            for root in roots:
                if not (REPO_ROOT / root).is_dir():
                    failures.append(
                        f"Module {name!r} package dependency root {root!r} does not exist."
                    )

    for name, config in applications.items():
        root = config.get("root")
        if not isinstance(root, str) or not (REPO_ROOT / root).is_dir():
            failures.append(f"Application {name!r} has a missing or invalid root {root!r}.")
        for composition_file in config.get("composition_files", []):
            if not (REPO_ROOT / composition_file).is_file():
                failures.append(
                    f"Application {name!r} lists missing composition file {composition_file!r}."
                )
        for dependency in config.get("code_dependencies", []):
            if dependency not in modules:
                failures.append(
                    f"Application {name!r} has unknown code dependency {dependency!r}."
                )

    # Atlas is private. It reaches a product through a composition root that declares it, and
    # never through a Foundation SDK module, so every mobile source and build file that names
    # it is attributed to an owner that declared the dependency.
    for source_file in sorted(REPO_ROOT.rglob("*")):
        if (
            is_ignored(source_file)
            or not source_file.is_file()
            or source_file.suffix not in ATLAS_SCAN_SUFFIXES
        ):
            continue
        content = source_file.read_text(encoding="utf-8", errors="ignore")
        named = next((value for value in ATLAS_COORDINATES if value in content), None)
        if named is None:
            continue
        application = application_for(source_file, applications)
        owner = application or owner_for(source_file, modules)
        if owner is None:
            failures.append(f"{relative(source_file)} names {named} but belongs to no module.")
            continue
        if owner == "atlas":
            continue
        declared = (
            applications[owner] if application else modules[owner]
        ).get("code_dependencies", [])
        if "atlas" not in declared:
            failures.append(
                f"{relative(source_file)} names {named}, but {owner!r} does not declare atlas "
                "as a code dependency in module-boundaries.toml."
            )

    if LEGACY_SHARED_ROOT.exists():
        failures.append(
            "shared/ must not return; every maintained fact now has a concrete module owner."
        )

    if FOUNDATION_ROOT.is_dir():
        for source_file in sorted(FOUNDATION_ROOT.rglob("*")):
            if (
                is_ignored(source_file)
                or not source_file.is_file()
                or source_file.suffix not in FOUNDATION_SCAN_SUFFIXES
            ):
                continue
            content = source_file.read_text(encoding="utf-8")
            forbidden = next(
                (marker for marker in FOUNDATION_PRIVATE_MARKERS if marker in content),
                None,
            )
            if forbidden is None:
                internal = internal_python_reference(
                    content, internal_references, consumer="ui-foundation"
                )
                forbidden = internal[1] if internal is not None else None
            if forbidden is not None:
                failures.append(
                    f"{relative(source_file)} depends on private source marker {forbidden!r}."
                )

    # Atlas may depend on Foundation's checked-in public artifacts, but not its private
    # authoring sources or build scripts. This keeps the dependency at an output boundary.
    atlas_root = REPO_ROOT / "atlas"
    if atlas_root.is_dir():
        for source_file in sorted(atlas_root.rglob("*")):
            if (
                is_ignored(source_file)
                or not source_file.is_file()
                or source_file.suffix not in RUNTIME_SCAN_SUFFIXES
            ):
                continue
            content = source_file.read_text(encoding="utf-8")
            forbidden = next(
                (marker for marker in ATLAS_FOUNDATION_SOURCE_MARKERS if marker in content),
                None,
            )
            if forbidden is not None:
                failures.append(
                    f"{relative(source_file)} consumes Foundation source {forbidden!r}; "
                    "Atlas must read a generated Foundation artifact."
                )

    for package_file in sorted(REPO_ROOT.rglob("*")):
        if is_ignored(package_file) or package_file.name not in PACKAGE_FILENAMES:
            continue
        if not any(
            is_under(package_file, root) for root in (*typescript_roots, *typescript_member_roots)
        ):
            failures.append(
                f"{relative(package_file)} is outside the TypeScript roots in module-boundaries.toml."
            )

    for root in typescript_roots:
        for expected in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"):
            if not (root / expected).is_file():
                failures.append(f"{relative(root / expected)} is required for its workspace.")

    # A member package has no lock file of its own: a workspace of the same module must list it.
    for name, config in modules.items():
        members = config.get("typescript_member_roots", [])
        if not isinstance(members, list):
            continue
        for member in members:
            listed = False
            for workspace in config.get("typescript_roots", []):
                workspace_file = REPO_ROOT / workspace / "pnpm-workspace.yaml"
                if not workspace_file.is_file():
                    continue
                entry = os.path.relpath(REPO_ROOT / member, REPO_ROOT / workspace)
                listed = listed or bool(
                    re.search(
                        rf"^\s*-\s*[\"']?{re.escape(entry)}[\"']?\s*$",
                        workspace_file.read_text(encoding="utf-8"),
                        re.MULTILINE,
                    )
                )
            if not listed:
                failures.append(
                    f"{member} is a TypeScript member root of {name!r} but none of its "
                    "workspaces lists it in pnpm-workspace.yaml."
                )

    for package_file in sorted(REPO_ROOT.rglob("package.json")):
        if is_ignored(package_file):
            continue
        consumer = owner_for(package_file, modules)
        if consumer is None:
            continue
        document = json.loads(package_file.read_text(encoding="utf-8"))
        for section in ("dependencies", "devDependencies", "optionalDependencies"):
            dependencies = document.get(section, {})
            if not isinstance(dependencies, dict):
                continue
            for package_name, spec in dependencies.items():
                if not isinstance(spec, str) or not spec.startswith(("file:", "link:")):
                    continue
                target = (package_file.parent / spec.split(":", 1)[1]).resolve()
                provider = owner_for(target, modules)
                if provider is None:
                    failures.append(
                        f"{relative(package_file)} dependency {package_name!r} points outside a module: {spec!r}."
                    )
                elif not allowed_code_dependency(consumer, provider, modules, target):
                    failures.append(
                        f"{consumer} cannot depend on {provider}: {relative(package_file)} declares {package_name!r}."
                    )

    for pyproject_file in sorted(REPO_ROOT.rglob("pyproject.toml")):
        if is_ignored(pyproject_file):
            continue
        if not any(is_under(pyproject_file, root) for root in python_roots):
            failures.append(
                f"{relative(pyproject_file)} is outside the Python roots in module-boundaries.toml."
            )
            continue
        consumer = owner_for(pyproject_file, modules)
        document = tomllib.loads(pyproject_file.read_text(encoding="utf-8"))
        sources = document.get("tool", {}).get("uv", {}).get("sources", {})
        if consumer is None or not isinstance(sources, dict):
            continue
        for package_name, source in sources.items():
            if not isinstance(source, dict) or not isinstance(source.get("path"), str):
                continue
            target = (pyproject_file.parent / source["path"]).resolve()
            provider = owner_for(target, modules)
            if provider is None:
                failures.append(
                    f"{relative(pyproject_file)} source {package_name!r} points outside a module."
                )
            elif not allowed_code_dependency(consumer, provider, modules, target):
                failures.append(
                    f"{consumer} cannot depend on {provider}: {relative(pyproject_file)} declares {package_name!r}."
                )

    for source_file in sorted(REPO_ROOT.rglob("*")):
        if is_ignored(source_file) or not source_file.is_file() or source_file.suffix not in JS_SUFFIXES:
            continue
        if any(
            is_under(source_file, root)
            for root in (*typescript_roots, *typescript_member_roots, *javascript_roots)
        ):
            continue
        failures.append(
            f"{relative(source_file)} is outside the TypeScript roots in module-boundaries.toml. Root tooling must use shell/Python."
        )

    # Runtime code may consume sibling modules only through installed package APIs: the declared
    # packages, only at their top level where the owner says so, and no internal name even in a
    # comment or a string. Root orchestration, tests and documentation are deliberately outside
    # this check.
    module_root_names = {
        # The path from the repository root: an owned root may be several directories deep.
        name: tuple(root.relative_to(REPO_ROOT).as_posix() for root in module_roots(config))
        for name, config in modules.items()
    }
    runtime_candidates = set(REPO_ROOT.rglob("src/**/*"))
    for root in typescript_roots:
        runtime_candidates.update(root.glob("vite.config.*"))
    for source_file in sorted(runtime_candidates):
        if (
            is_ignored(source_file)
            or not source_file.is_file()
            or source_file.suffix not in RUNTIME_SCAN_SUFFIXES
        ):
            continue
        consumer = owner_for(source_file, modules)
        if consumer is None:
            continue
        content = source_file.read_text(encoding="utf-8")
        if source_file.suffix == ".py":
            try:
                imports = imported_python_modules(content, label=relative(source_file))
            except ValueError as exc:
                failures.append(str(exc))
                imports = set()
            for package in sorted({module.partition(".")[0] for module in imports}):
                provider = python_owners.get(package)
                if provider is None or provider == consumer:
                    continue
                below_top_level = sorted(
                    module for module in imports if module.startswith(f"{package}.")
                )
                if not allowed_code_dependency(consumer, provider, modules):
                    failures.append(
                        f"{consumer} cannot import {package!r} from {provider}: "
                        f"{relative(source_file)} has no allowed code dependency."
                    )
                elif package not in public_python_packages[provider]:
                    failures.append(
                        f"{relative(source_file)} imports private Python package {package!r} "
                        f"from {provider}; use its declared Module API."
                    )
                elif provider in top_level_only and below_top_level:
                    failures.append(
                        f"{relative(source_file)} imports {', '.join(below_top_level)} from "
                        f"{provider}, whose Module API is the top level of {package!r} only."
                    )
        if source_file.suffix == ".py":
            reaching = top_level_misuse(
                content,
                {
                    package: names
                    for package, names in public_names.items()
                    if python_owners.get(package) != consumer
                },
                label=relative(source_file),
            )
            if reaching:
                failures.append(
                    f"{relative(source_file)} takes {', '.join(reaching)}, which the top level "
                    "does not export; use only the names in its __all__."
                )
        internal = internal_python_reference(content, internal_references, consumer, public_names)
        if internal is not None:
            provider, name = internal
            failures.append(
                f"{relative(source_file)} names {name!r}, internal to {provider}, even if only "
                "in a comment or a string; use its declared Module API."
            )
        for provider, root_names in module_root_names.items():
            if provider == consumer:
                continue
            marker = next(
                (
                    root_name
                    for root_name in root_names
                    if re.search(rf"(?:\.\./)+{re.escape(root_name)}/", content)
                    or re.search(
                        rf"(?:REPO_ROOT|repo_root|repoRoot)\s*(?:\(\))?\s*/\s*['\"]{re.escape(root_name)}['\"]",
                        content,
                    )
                    or re.search(
                        rf"/LittlePress/{re.escape(root_name)}/",
                        content,
                    )
                ),
                None,
            )
            if marker is not None:
                failures.append(
                    f"{relative(source_file)} names sibling source root {marker!r}; "
                    f"{consumer} must consume {provider} through a package API or versioned artifact."
                )

    workflow_path = REPO_ROOT / ".github/workflows/checks.yml"
    if not workflow_path.is_file():
        failures.append(".github/workflows/checks.yml is required at the Git repository root.")
    else:
        workflow = workflow_path.read_text(encoding="utf-8")
        if "working-directory: repo" in workflow:
            failures.append("GitHub Actions must not use the removed repo/ wrapper directory.")
        # scripts/ci/check.sh is scripts/ci/{core,android,apple}.sh run back to back (see
        # that file); CI runs those three scripts as separate, path-filtered jobs instead of
        # the monolithic script, but must still run every one of them, not an inline copy.
        # A step may exec its script, so that the script gets the runner's cancellation signals.
        required_ci_scripts = (
            "run: ./scripts/ci/core.sh",
            "run: ./scripts/ci/android.sh",
            "run: ./scripts/ci/apple.sh",
        )
        missing_ci_scripts = [
            script
            for script in required_ci_scripts
            if script not in workflow and script.replace("run: ", "run: exec ") not in workflow
        ]
        if missing_ci_scripts:
            failures.append(
                ".github/workflows/checks.yml must run "
                f"{', '.join(missing_ci_scripts)} as the repo gate (together, what "
                "scripts/ci/check.sh runs locally)."
            )
        if "run: pnpm verify:v0.1" in workflow or "run: pnpm install --frozen-lockfile" in workflow:
            failures.append("GitHub Actions must not call root pnpm commands.")

    return failures


def main() -> int:
    failures = collect_failures()
    if failures:
        print("LittlePress repo boundary check failed:", file=sys.stderr)
        for failure in failures:
            print(f"- {failure}", file=sys.stderr)
        return 1

    print("[check-repo-boundaries] Repo boundaries passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
