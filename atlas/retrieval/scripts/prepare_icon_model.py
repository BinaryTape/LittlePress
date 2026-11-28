from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
from typing import Any


def atlas_root() -> Path:
    return Path(__file__).resolve().parents[2]


def default_output() -> Path:
    return atlas_root() / "retrieval" / ".models" / "icon-minilm"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download the pinned local icon query encoder during setup."
    )
    parser.add_argument("--output", type=Path, default=default_output())
    return parser.parse_args()


def load_vector_config() -> dict[str, Any]:
    path = atlas_root() / "catalog" / "generated" / "icon-authoring-index.json"
    payload = json.loads(path.read_text())
    vector = payload.get("vector")
    if not isinstance(vector, dict) or vector.get("status") != "available":
        raise ValueError("Generated icon authoring index has no available vector config.")
    return vector


def file_sha256(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def verify(output: Path, vector: dict[str, Any]) -> None:
    records = vector.get("requiredFiles")
    if not isinstance(records, list):
        raise ValueError("Vector config has no requiredFiles.")
    for record in records:
        if not isinstance(record, dict) or not isinstance(record.get("path"), str):
            raise ValueError("Vector config has an invalid model file record.")
        path = output / record["path"]
        if not path.is_file():
            raise ValueError(f"Pinned model file is missing: {path}")
        if path.stat().st_size != record.get("bytes"):
            raise ValueError(f"Pinned model file has the wrong size: {path}")
        if file_sha256(path) != record.get("sha256"):
            raise ValueError(f"Pinned model file has the wrong checksum: {path}")


def main() -> None:
    args = parse_args()
    output = args.output.resolve()
    vector = load_vector_config()
    required_files = vector.get("requiredFiles")
    if not isinstance(required_files, list):
        raise ValueError("Vector config has no requiredFiles.")

    from huggingface_hub import snapshot_download

    output.mkdir(parents=True, exist_ok=True)
    snapshot_download(
        repo_id=str(vector["artifactRepo"]),
        revision=str(vector["revision"]),
        local_dir=output,
        allow_patterns=[str(record["path"]) for record in required_files],
    )
    verify(output, vector)
    print(f"prepared and verified pinned icon encoder at {output}")


if __name__ == "__main__":
    main()
