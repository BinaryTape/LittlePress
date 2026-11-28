from __future__ import annotations

from hashlib import sha256
import json
import os
from pathlib import Path
from threading import RLock
from time import perf_counter
from typing import Any, Mapping, Sequence, cast
import warnings

import numpy as np

from .catalog import catalog_gen_dir
from .models import IconCatalogEntry, IconCatalogSnapshot, IconQuery


MODEL_PATH_ENV = "LITTLEPRESS_ICON_MODEL_PATH"


def configured_model_path() -> Path | None:
    configured = os.environ.get(MODEL_PATH_ENV)
    if not configured:
        return None
    candidate = Path(configured).expanduser()
    return candidate.resolve() if candidate.is_dir() else None


def _load_object(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text())
    if not isinstance(payload, dict):
        raise ValueError(f"{path.name} must contain a JSON object.")
    return payload


def _file_sha256(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _stable_sha256(value: object) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return sha256(encoded).hexdigest()


class LocalMiniLmVectorProvider:
    """Pinned local query encoder plus a checked-in icon vector matrix."""

    name = "fastembed-local"

    def __init__(self, model_path: Path) -> None:
        self.model_path = model_path.resolve()
        self.model = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
        self.last_query_encode_ms: float | None = None
        self.last_matrix_scan_ms: float | None = None
        self._lock = RLock()
        self._encoder: Any = None
        self._matrix: np.ndarray | None = None
        self._name_to_row: dict[str, int] = {}
        self._catalog_hash: str | None = None

    def _verify_model(self, snapshot: IconCatalogSnapshot) -> None:
        if not self.model_path.is_dir():
            raise ValueError(f"Pinned icon encoder directory is missing: {self.model_path}")
        if snapshot.vector_model != self.model:
            raise ValueError(f"Icon index expects {snapshot.vector_model!r}, not {self.model!r}.")
        if snapshot.vector_pooling != "mean":
            raise ValueError("LittlePress's pinned MiniLM index requires mean pooling.")
        for expected in snapshot.vector_required_files:
            relative = Path(expected.path)
            if relative.is_absolute() or ".." in relative.parts:
                raise ValueError(f"Unsafe pinned model file path: {expected.path!r}")
            path = self.model_path / relative
            if not path.is_file():
                raise ValueError(f"Pinned icon encoder file is missing: {path}")
            if path.stat().st_size != expected.bytes:
                raise ValueError(f"Pinned icon encoder file has the wrong size: {path}")
            if _file_sha256(path) != expected.sha256:
                raise ValueError(f"Pinned icon encoder file has the wrong checksum: {path}")

    def _load_matrix(self, snapshot: IconCatalogSnapshot) -> tuple[np.ndarray, dict[str, int]]:
        directory = catalog_gen_dir()
        manifest_name = snapshot.vector_manifest_file
        vectors_name = snapshot.vector_vectors_file
        if not manifest_name or not vectors_name:
            raise ValueError("Icon catalog does not name its semantic index files.")
        if Path(manifest_name).name != manifest_name or Path(vectors_name).name != vectors_name:
            raise ValueError("Icon semantic index paths must be local filenames.")
        manifest = _load_object(directory / manifest_name)
        vectors_path = directory / vectors_name
        if not vectors_path.is_file():
            raise ValueError(f"Offline icon vector matrix is missing: {vectors_path}")

        expected_model = {
            "provider": snapshot.vector_provider,
            "model": snapshot.vector_model,
            "artifactRepo": snapshot.vector_artifact_repo,
            "revision": snapshot.vector_revision,
            "artifactTreeSha256": snapshot.vector_artifact_tree_sha256,
            "license": snapshot.vector_license,
            "pooling": snapshot.vector_pooling,
        }
        names = [entry.name for entry in snapshot.entries]
        expected = {
            "schemaVersion": "icon-semantic-index-v0",
            "source": "icon-authoring-index.json",
            "iconCatalogVersion": snapshot.catalog_version,
            "manifestHash": snapshot.manifest_hash,
            "documentsSha256": snapshot.vector_documents_sha256,
            "namesSha256": _stable_sha256(names),
            "rowCount": snapshot.vector_row_count,
            "dimensions": snapshot.vector_dimensions,
            "dtype": snapshot.vector_dtype,
            "normalized": True,
            "model": expected_model,
            "vectors": {
                "file": vectors_name,
                "bytes": vectors_path.stat().st_size,
                "sha256": _file_sha256(vectors_path),
            },
        }
        if manifest != expected:
            raise ValueError("Offline icon vector manifest is stale or inconsistent.")

        matrix = cast(
            np.ndarray,
            np.load(vectors_path, mmap_mode="r", allow_pickle=False),
        )
        dimensions = snapshot.vector_dimensions
        if dimensions is None:
            raise ValueError("Icon catalog does not declare vector dimensions.")
        expected_shape = (len(names), dimensions)
        if matrix.shape != expected_shape or matrix.dtype != np.dtype("float32"):
            raise ValueError(
                f"Offline icon vector matrix is {matrix.shape}/{matrix.dtype}, "
                f"expected {expected_shape}/float32."
            )
        if not np.isfinite(matrix).all():
            raise ValueError("Offline icon vector matrix contains non-finite values.")
        return matrix, {name: index for index, name in enumerate(names)}

    def _encode(self, text: str) -> np.ndarray:
        if self._encoder is None:
            raise RuntimeError("Local MiniLM encoder has not been warmed.")
        values = cast(
            np.ndarray,
            np.asarray(
                list(self._encoder.embed([text], batch_size=1, parallel=None)),
                dtype=np.float32,
            ),
        )
        if values.shape != (1, 384):
            raise ValueError(f"MiniLM returned {values.shape}, expected (1, 384).")
        vector = cast(np.ndarray, values[0])
        norm = float(np.linalg.norm(vector))
        if norm < 1e-12:
            raise ValueError("MiniLM returned a zero-length query vector.")
        return cast(np.ndarray, np.asarray(vector / norm, dtype=np.float32))

    def warmup(self, snapshot: IconCatalogSnapshot) -> None:
        with self._lock:
            if self._catalog_hash == snapshot.manifest_hash:
                return
            if snapshot.vector_status != "available":
                raise ValueError(f"Icon vector index is {snapshot.vector_status}, not available.")
            self._verify_model(snapshot)
            matrix, name_to_row = self._load_matrix(snapshot)

            from fastembed import TextEmbedding

            with warnings.catch_warnings():
                warnings.filterwarnings(
                    "ignore",
                    message=r"The model .* now uses mean pooling instead of CLS embedding.*",
                )
                encoder = TextEmbedding(
                    model_name=self.model,
                    specific_model_path=str(self.model_path),
                    local_files_only=True,
                    threads=4,
                )
            self._encoder = encoder
            self._matrix = matrix
            self._name_to_row = name_to_row
            self._encode("LittlePress icon matcher warmup")
            self._catalog_hash = snapshot.manifest_hash

    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]:
        if self._matrix is None or self._encoder is None:
            raise RuntimeError("Local MiniLM encoder has not been warmed.")
        encoded_at = perf_counter()
        # Preserve phrase context for ambiguous terms such as "incident room".
        # normalized_text remains the deterministic lexical representation and
        # is only a fallback for callers that have no semantic phrase.
        vector = self._encode(query.semantic_text or query.normalized_text)
        self.last_query_encode_ms = (perf_counter() - encoded_at) * 1_000

        scanned_at = perf_counter()
        all_scores = self._matrix @ vector
        result = {entry.name: float(all_scores[self._name_to_row[entry.name]]) for entry in entries}
        self.last_matrix_scan_ms = (perf_counter() - scanned_at) * 1_000
        return result


def default_vector_provider() -> LocalMiniLmVectorProvider | None:
    model_path = configured_model_path()
    return LocalMiniLmVectorProvider(model_path) if model_path is not None else None


__all__ = [
    "LocalMiniLmVectorProvider",
    "MODEL_PATH_ENV",
    "configured_model_path",
    "default_vector_provider",
]
