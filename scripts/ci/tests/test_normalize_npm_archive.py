from __future__ import annotations

import gzip
import importlib.util
from pathlib import Path
from types import ModuleType

import pytest


HELPER = Path(__file__).parents[2] / "release/normalize-npm-archive.py"


def load_helper() -> ModuleType:
    spec = importlib.util.spec_from_file_location("littlepress_normalize_npm_archive", HELPER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_normalizes_gzip_os_3_and_19_without_changing_payload(tmp_path: Path) -> None:
    helper = load_helper()
    payload = b"same npm tar payload\n"
    source = gzip.compress(payload, mtime=0)
    unix_path = tmp_path / "unix.tgz"
    mac_path = tmp_path / "mac.tgz"
    unix_bytes = bytearray(source)
    mac_bytes = bytearray(source)
    unix_bytes[9] = 3
    mac_bytes[9] = 19
    unix_path.write_bytes(unix_bytes)
    mac_path.write_bytes(mac_bytes)

    helper.normalize_npm_archive(unix_path)
    helper.normalize_npm_archive(mac_path)

    normalized = unix_path.read_bytes()
    assert mac_path.read_bytes() == normalized
    assert normalized[9] == 3
    assert gzip.decompress(normalized) == payload

    helper.normalize_npm_archive(mac_path)
    assert mac_path.read_bytes() == normalized


def test_rejects_files_without_a_supported_basic_gzip_header(tmp_path: Path) -> None:
    helper = load_helper()
    valid = bytearray(gzip.compress(b"payload", mtime=0))
    bad_magic = bytearray(valid)
    bad_magic[0] = 0
    bad_method = bytearray(valid)
    bad_method[2] = 7
    bad_flags = bytearray(valid)
    bad_flags[3] = 1

    for index, value in enumerate((b"short", bad_magic, bad_method, bad_flags)):
        archive_path = tmp_path / f"invalid-{index}.tgz"
        archive_path.write_bytes(value)
        with pytest.raises(ValueError, match="not a supported gzip archive"):
            helper.normalize_npm_archive(archive_path)
