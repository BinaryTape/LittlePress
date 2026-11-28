from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
from typing import Any
import warnings

import numpy as np


AUTHORING_FILENAME = "icon-authoring-index.json"
MANIFEST_FILENAME = "icon-semantic-index.json"
VECTORS_FILENAME = "icon-semantic-vectors.npy"


def atlas_root() -> Path:
    return Path(__file__).resolve().parents[2]


def default_catalog_dir() -> Path:
    return atlas_root() / "catalog" / "generated"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate or verify the pinned offline icon embedding matrix."
    )
    parser.add_argument("--catalog-dir", type=Path, default=default_catalog_dir())
    parser.add_argument(
        "--model-path",
        type=Path,
        help="Pinned local MiniLM ONNX directory. Required unless --check is used.",
    )
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def load_object(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text())
    if not isinstance(payload, dict):
        raise ValueError(f"{path} must contain a JSON object.")
    return payload


def file_sha256(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def stable_sha256(value: object) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return sha256(encoded).hexdigest()


def expected_inputs(authoring: dict[str, Any]) -> tuple[dict[str, Any], list[str], list[str]]:
    vector = authoring.get("vector")
    entries = authoring.get("entries")
    if not isinstance(vector, dict) or vector.get("status") != "available":
        raise ValueError("Authoring index does not declare an available vector configuration.")
    if not isinstance(entries, list):
        raise ValueError("Authoring index entries are missing.")
    names: list[str] = []
    documents: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Authoring index entry must be an object.")
        name = entry.get("name")
        document = entry.get("searchText")
        if not isinstance(name, str) or not isinstance(document, str) or not document:
            raise ValueError("Every icon needs a name and non-empty searchText.")
        names.append(name)
        documents.append(document)
    if len(names) != len(set(names)):
        raise ValueError("Authoring index contains duplicate icon names.")
    if vector.get("rowCount") != len(names):
        raise ValueError("Vector rowCount differs from the authoring entries.")
    documents_identity = [
        {"name": name, "searchText": document}
        for name, document in zip(names, documents, strict=True)
    ]
    if vector.get("documentsSha256") != stable_sha256(documents_identity):
        raise ValueError("Authoring vector documentsSha256 is invalid.")
    return vector, names, documents


def verify_model(model_path: Path, vector: dict[str, Any]) -> None:
    required_files = vector.get("requiredFiles")
    if not isinstance(required_files, list) or not required_files:
        raise ValueError("Authoring vector configuration needs requiredFiles.")
    for record in required_files:
        if not isinstance(record, dict):
            raise ValueError("Invalid model file record.")
        relative = record.get("path")
        if (
            not isinstance(relative, str)
            or Path(relative).is_absolute()
            or ".." in Path(relative).parts
        ):
            raise ValueError(f"Unsafe model file path: {relative!r}")
        path = model_path / relative
        if not path.is_file():
            raise ValueError(f"Pinned local encoder file is missing: {path}")
        if path.stat().st_size != record.get("bytes"):
            raise ValueError(f"Pinned local encoder file has the wrong size: {path}")
        if file_sha256(path) != record.get("sha256"):
            raise ValueError(f"Pinned local encoder file has the wrong checksum: {path}")


def normalized_rows(values: np.ndarray) -> np.ndarray:
    rows = np.asarray(values, dtype=np.float32)
    norms = np.linalg.norm(rows, axis=1, keepdims=True)
    if np.any(norms < 1e-12):
        raise ValueError("Encoder returned a zero-length icon vector.")
    return np.asarray(rows / norms, dtype=np.float32)


def build_manifest(
    authoring: dict[str, Any],
    vector: dict[str, Any],
    names: list[str],
    vectors_path: Path,
) -> dict[str, Any]:
    return {
        "schemaVersion": "icon-semantic-index-v0",
        "source": AUTHORING_FILENAME,
        "iconCatalogVersion": authoring.get("iconCatalogVersion"),
        "manifestHash": authoring.get("manifestHash"),
        "documentsSha256": vector.get("documentsSha256"),
        "namesSha256": stable_sha256(names),
        "rowCount": len(names),
        "dimensions": vector.get("dimensions"),
        "dtype": "float32",
        "normalized": True,
        "model": {
            key: vector.get(key)
            for key in (
                "provider",
                "model",
                "artifactRepo",
                "revision",
                "artifactTreeSha256",
                "license",
                "pooling",
            )
        },
        "vectors": {
            "file": VECTORS_FILENAME,
            "bytes": vectors_path.stat().st_size,
            "sha256": file_sha256(vectors_path),
        },
    }


def verify_index(catalog_dir: Path) -> None:
    authoring = load_object(catalog_dir / AUTHORING_FILENAME)
    vector, names, _ = expected_inputs(authoring)
    manifest = load_object(catalog_dir / MANIFEST_FILENAME)
    vectors_path = catalog_dir / VECTORS_FILENAME
    if not vectors_path.is_file():
        raise ValueError(f"Offline vector matrix is missing: {vectors_path}")
    expected = build_manifest(authoring, vector, names, vectors_path)
    if manifest != expected:
        raise ValueError(f"{MANIFEST_FILENAME} is stale or inconsistent.")
    matrix = np.load(vectors_path, mmap_mode="r", allow_pickle=False)
    expected_shape = (len(names), int(vector["dimensions"]))
    if matrix.shape != expected_shape or matrix.dtype != np.dtype("float32"):
        raise ValueError(
            f"Offline vector matrix is {matrix.shape}/{matrix.dtype}, expected "
            f"{expected_shape}/float32."
        )
    if not np.isfinite(matrix).all():
        raise ValueError("Offline vector matrix contains non-finite values.")
    norms = np.linalg.norm(matrix, axis=1)
    if not np.allclose(norms, 1.0, atol=1e-4):
        raise ValueError("Offline icon vectors must be L2-normalized.")
    print(
        f"checked {matrix.shape[0]} x {matrix.shape[1]} offline icon vectors "
        f"({vectors_path.stat().st_size} bytes)"
    )


def generate_index(catalog_dir: Path, model_path: Path) -> None:
    authoring = load_object(catalog_dir / AUTHORING_FILENAME)
    vector, names, documents = expected_inputs(authoring)
    verify_model(model_path, vector)

    from fastembed import TextEmbedding

    with warnings.catch_warnings():
        warnings.filterwarnings(
            "ignore",
            message=r"The model .* now uses mean pooling instead of CLS embedding.*",
        )
        encoder = TextEmbedding(
            model_name=str(vector["model"]),
            specific_model_path=str(model_path.resolve()),
            local_files_only=True,
            threads=4,
        )
    encoded = np.asarray(list(encoder.embed(documents, batch_size=128, parallel=None)))
    matrix = normalized_rows(encoded)
    expected_shape = (len(names), int(vector["dimensions"]))
    if matrix.shape != expected_shape:
        raise ValueError(f"Encoder returned {matrix.shape}, expected {expected_shape}.")

    vectors_path = catalog_dir / VECTORS_FILENAME
    np.save(vectors_path, matrix, allow_pickle=False)
    manifest = build_manifest(authoring, vector, names, vectors_path)
    (catalog_dir / MANIFEST_FILENAME).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    )
    verify_index(catalog_dir)


def main() -> None:
    args = parse_args()
    catalog_dir = args.catalog_dir.resolve()
    if args.check:
        verify_index(catalog_dir)
        return
    if args.model_path is None:
        raise SystemExit("--model-path is required when generating the semantic index.")
    generate_index(catalog_dir, args.model_path.resolve())


if __name__ == "__main__":
    main()
