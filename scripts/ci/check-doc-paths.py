#!/usr/bin/env python3
"""Check current Markdown's local links and literal repository paths."""

import posixpath
import re
from bisect import bisect_right
from collections.abc import Iterator
from pathlib import Path, PurePosixPath
import subprocess
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[2]
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
REFERENCE_LINK = re.compile(r"^\s{0,3}\[[^\]]+\]:\s*(<[^>]+>|[^\s]+)")
INLINE = re.compile(
    r"(?<!`)(?P<code>`+)(?!`)(?P<literal>.*?)(?<!`)(?P=code)(?!`)"
    r"|!?\[(?P<label>(?:[^\[\]]|\[[^\[\]]*\])*)\]\(\s*"
    r"(?P<link><[^>]+>|(?:[^\s()]+|\([^\s()]*\))+)"
    r"(?:\s+[\"'][^\"']*[\"'])?\s*\)"
    r"|<(?:a|img|source)\b(?P<html>[^>]*)>",
    re.IGNORECASE | re.DOTALL,
)
HTML_LINK = re.compile(
    r"""\s(href|src|srcset)\s*=\s*(?:"([^"]+)"|'([^']+)')""",
    re.IGNORECASE,
)
PATH = re.compile(r"(?:(?:\.\.?/)+|[\w.-]+/)[\w./@+-]+/?")
SOURCE_LOCATION = re.compile(r"(?::\d+(?:[-–—]\d+)?|#L\d+(?:-L\d+)?)$")
NON_SOURCE_DIRS = {"build", "dist", "node_modules", "tmp", ".git", ".venv"}


def tracked_paths(root: Path) -> set[PurePosixPath]:
    output = subprocess.check_output(["git", "ls-files", "-z"], cwd=root)
    return {PurePosixPath(path.decode()) for path in output.split(b"\0") if path}


def current_markdown(path: PurePosixPath) -> bool:
    # These files describe removed implementations and intentionally retain old paths.
    return path.suffix in {".md", ".mdx"} and path.parts[:2] != ("docs", "reference")


def references(markdown: str) -> Iterator[tuple[int, str, bool]]:
    """Yield source line, reference text and whether this is a Markdown or HTML link."""
    fence = ""
    content: list[str] = []
    for number, line in enumerate(markdown.splitlines(), start=1):
        marker = FENCE.match(line)
        if marker:
            run = marker[1]
            if not fence:
                fence = run
            elif run[0] == fence[0] and len(run) >= len(fence) and not line[marker.end():].strip():
                fence = ""
            content.append("")
            continue
        if fence:
            content.append("")
            continue
        definition = REFERENCE_LINK.match(line)
        if definition:
            yield number, definition[1], True
            content.append("")
            continue
        content.append(line)

    starts = [0]
    for line in content:
        starts.append(starts[-1] + len(line) + 1)
    for token in INLINE.finditer("\n".join(content)):
        number = bisect_right(starts, token.start())
        if token["link"] is not None:
            yield number, token["link"], True
            for nested in INLINE.finditer(token["label"]):
                if nested["link"] is not None:
                    nested_number = bisect_right(starts, token.start("label") + nested.start())
                    yield nested_number, nested["link"], True
        elif token["html"] is not None:
            for attribute, double_quoted, single_quoted in HTML_LINK.findall(token["html"]):
                target = double_quoted or single_quoted
                if attribute.lower() != "srcset":
                    yield number, target, True
                    continue
                for candidate in target.split(","):
                    if fields := candidate.split():
                        yield number, fields[0], True
        else:
            yield number, token["literal"].strip(), False


def link_path(reference: str) -> str:
    target = reference.removeprefix("<").removesuffix(">")
    if target.startswith(("/", "#")):
        return ""
    try:
        url = urlsplit(target.replace(r"\(", "(").replace(r"\)", ")"))
    except ValueError:
        return ""
    return unquote(url.path) if not url.scheme and not url.netloc else ""


def normalized(base: PurePosixPath, path: str) -> PurePosixPath:
    return PurePosixPath(posixpath.normpath(str(base / path)))


def source_path(reference: str, document: PurePosixPath, directories: set[PurePosixPath]) -> str:
    first = reference.split(maxsplit=1)[0] if reference else ""
    first = SOURCE_LOCATION.sub("", first)
    if not PATH.fullmatch(first) or "..." in first:
        return ""
    path = PurePosixPath(first)
    if NON_SOURCE_DIRS.intersection(path.parts):
        return ""
    parts = tuple(part for part in path.parts if part != "..")
    # The installer places these tarballs beside the integration example in the delivered bundle.
    if path.suffix == ".tgz" and parts[:2] == ("client", "files"):
        return ""
    prefix = parts[0] if parts else ""
    file_or_directory = bool(path.suffix or first.endswith("/"))
    repo_prefix = PurePosixPath(prefix) in directories
    local_prefix = any(base / prefix in directories for base in document.parents)
    # Extensionless aliases such as package exports and binding paths are not source file paths.
    if repo_prefix or (file_or_directory and (first.startswith(("./", "../")) or local_prefix)):
        return first
    return ""


def find_missing(root: Path) -> list[tuple[PurePosixPath, int, str]]:
    files = tracked_paths(root)
    directories = {parent for path in files for parent in path.parents}
    paths = {path for path in files | directories if (root / path).exists()}
    missing = []
    for document in sorted(filter(current_markdown, files)):
        if document not in paths:
            continue
        markdown = (root / document).read_text(encoding="utf-8")
        for line, reference, is_link in sorted(references(markdown)):
            path = link_path(reference) if is_link else source_path(reference, document, directories)
            bases = (document.parent,) if is_link else tuple(document.parents)
            if path and all(normalized(base, path) not in paths for base in bases):
                missing.append((document, line, reference))
    return missing


def main() -> int:
    missing = find_missing(ROOT)
    for path, line, reference in missing:
        print(f"{path}:{line}: missing repository path {reference}")
    if missing:
        return 1
    print("[check-doc-paths] Repository links and source paths passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
