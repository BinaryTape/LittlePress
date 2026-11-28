from __future__ import annotations

import argparse
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile
from typing import Any
from urllib.request import urlopen


LUCIDE_VERSION = "1.33.0"
LUCIDE_COMMIT = "59978cecf84986af59f1f9f503bcebdc89c6d166"
LUCIDE_EXPECTED_ICON_COUNT = 1_776
LUCIDE_ARCHIVE_URL = "https://codeload.github.com/lucide-icons/lucide/tar.gz/" f"{LUCIDE_COMMIT}"

DESCRIPTION_PROJECT = "mmacpherson/python-lucide"
DESCRIPTION_COMMIT = "c7e338fda7112d65d2ba8d098511cb6f5c54cc60"
DESCRIPTION_PATH = "src/lucide/data/gemini-icon-descriptions.jsonl"
DESCRIPTION_URL = (
    f"https://raw.githubusercontent.com/{DESCRIPTION_PROJECT}/"
    f"{DESCRIPTION_COMMIT}/{DESCRIPTION_PATH}"
)
DESCRIPTION_SHA256 = "79858628721dce3388509f91b7319dd3404c9396bffb50abc1a98f4cf9868117"


def atlas_root() -> Path:
    return Path(__file__).resolve().parents[2]


def default_output() -> Path:
    return atlas_root() / "catalog/icons/lucide-authoring-source-1.33.0.json"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build LittlePress's pinned full Lucide authoring metadata source."
    )
    parser.add_argument(
        "--lucide-source",
        type=Path,
        help="Optional checked-out lucide repository at the pinned commit.",
    )
    parser.add_argument(
        "--description-corpus",
        type=Path,
        help="Optional local python-lucide JSONL description corpus.",
    )
    parser.add_argument("--output", type=Path, default=default_output())
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def read_url(url: str) -> bytes:
    with urlopen(url, timeout=120) as response:
        return response.read()


def load_lucide_files(source: Path | None) -> dict[str, tuple[bytes, bytes]]:
    if source is not None:
        head = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=source,
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        if head != LUCIDE_COMMIT:
            raise ValueError(f"Lucide checkout is {head}, expected {LUCIDE_COMMIT}.")
        icons_dir = source / "icons"
        return {
            svg.stem: (svg.read_bytes(), (icons_dir / f"{svg.stem}.json").read_bytes())
            for svg in sorted(icons_dir.glob("*.svg"))
        }

    archive = read_url(LUCIDE_ARCHIVE_URL)
    by_name: dict[str, dict[str, bytes]] = {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as bundle:
        for member in bundle.getmembers():
            parts = Path(member.name).parts
            if len(parts) != 3 or parts[1] != "icons":
                continue
            suffix = Path(parts[2]).suffix
            if suffix not in {".svg", ".json"} or not member.isfile():
                continue
            extracted = bundle.extractfile(member)
            if extracted is None:
                continue
            by_name.setdefault(Path(parts[2]).stem, {})[suffix] = extracted.read()
    return {
        name: (files[".svg"], files[".json"])
        for name, files in sorted(by_name.items())
        if ".svg" in files and ".json" in files
    }


def load_descriptions(source: Path | None) -> tuple[bytes, dict[str, dict[str, Any]]]:
    raw = source.read_bytes() if source is not None else read_url(DESCRIPTION_URL)
    digest = sha256(raw).hexdigest()
    if digest != DESCRIPTION_SHA256:
        raise ValueError(f"Description corpus hash is {digest}, expected {DESCRIPTION_SHA256}.")
    records: dict[str, dict[str, Any]] = {}
    for line in raw.decode().splitlines():
        record = json.loads(line)
        name = record.get("name")
        if not isinstance(name, str) or name in records:
            raise ValueError(f"Description corpus has an invalid or duplicate name: {name!r}")
        records[name] = record
    return raw, records


def unique_strings(*values: object) -> list[str]:
    output: list[str] = []
    seen: set[str] = set()
    for value in values:
        if not isinstance(value, list):
            continue
        for item in value:
            if not isinstance(item, str):
                continue
            normalized = " ".join(item.split()).strip()
            key = normalized.casefold()
            if normalized and key not in seen:
                seen.add(key)
                output.append(normalized)
    return output


def short_meaning(description: str) -> str:
    first_sentence = description.split(". ", maxsplit=1)[0].strip()
    if first_sentence and not first_sentence.endswith("."):
        first_sentence += "."
    if len(first_sentence) <= 180:
        return first_sentence
    return first_sentence[:176].rstrip(" ,;:") + "..."


def build_payload(
    lucide_files: dict[str, tuple[bytes, bytes]],
    description_raw: bytes,
    descriptions: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    if len(lucide_files) != LUCIDE_EXPECTED_ICON_COUNT:
        raise ValueError(
            f"Lucide {LUCIDE_VERSION} should have {LUCIDE_EXPECTED_ICON_COUNT} icons; "
            f"found {len(lucide_files)}."
        )
    missing = sorted(set(lucide_files) - set(descriptions))
    if missing:
        raise ValueError(f"Description corpus is missing: {', '.join(missing[:12])}")

    entries: list[dict[str, Any]] = []
    source_identity = sha256()
    prompt_hashes: set[str] = set()
    models: set[str] = set()
    description_versions: set[str] = set()
    for name, (svg_raw, metadata_raw) in lucide_files.items():
        metadata = json.loads(metadata_raw)
        description = descriptions[name]
        text = " ".join(str(description["description"]).split())
        tags = unique_strings(metadata.get("tags"), description.get("tags"))
        categories = unique_strings(metadata.get("categories"), description.get("categories"))
        use_cases = unique_strings(metadata.get("use-cases"))
        prompt_hashes.add(str(description.get("prompt_template_hash", "")))
        models.add(str(description.get("model", "")))
        description_versions.add(str(description.get("lucide_version", "")))
        source_identity.update(name.encode())
        source_identity.update(b"\0")
        source_identity.update(svg_raw)
        source_identity.update(b"\0")
        source_identity.update(metadata_raw)
        entries.append(
            {
                "name": name,
                "description": text,
                "shortMeaning": short_meaning(text),
                "tags": tags,
                "categories": categories,
                "useCases": use_cases,
                "svgSha256": sha256(svg_raw).hexdigest(),
                "metadataSha256": sha256(metadata_raw).hexdigest(),
                "descriptionModel": str(description.get("model", "")),
                "descriptionPromptHash": str(description.get("prompt_template_hash", "")),
                "descriptionLucideVersion": str(description.get("lucide_version", "")),
            }
        )

    return {
        "schemaVersion": "lucide-authoring-source-v1",
        "lucide": {
            "project": "lucide-icons/lucide",
            "package": "lucide-react",
            "version": LUCIDE_VERSION,
            "commit": LUCIDE_COMMIT,
            "license": "ISC",
            "archiveUrl": LUCIDE_ARCHIVE_URL,
            "canonicalIconCount": len(entries),
            "sourceTreeSha256": source_identity.hexdigest(),
        },
        "descriptions": {
            "project": DESCRIPTION_PROJECT,
            "commit": DESCRIPTION_COMMIT,
            "path": DESCRIPTION_PATH,
            "url": DESCRIPTION_URL,
            "sha256": sha256(description_raw).hexdigest(),
            "license": "MIT",
            "models": sorted(models),
            "promptTemplateHashes": sorted(prompt_hashes),
            "lucideVersions": sorted(description_versions),
        },
        "entries": entries,
    }


def encoded(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, indent=2) + "\n"


def main() -> None:
    args = parse_args()
    lucide_files = load_lucide_files(args.lucide_source)
    description_raw, descriptions = load_descriptions(args.description_corpus)
    rendered = encoded(build_payload(lucide_files, description_raw, descriptions))
    if args.check:
        if not args.output.exists() or args.output.read_text() != rendered:
            raise SystemExit(f"{args.output} is stale; regenerate it with this script.")
        print(f"checked {len(lucide_files)} pinned Lucide icon metadata records")
        return
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(rendered)
    print(f"wrote {len(lucide_files)} pinned Lucide icon metadata records to {args.output}")


if __name__ == "__main__":
    main()
