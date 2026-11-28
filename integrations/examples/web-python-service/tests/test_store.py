from pathlib import Path

import pytest

from store import JsonResultStore


def test_success_records_are_atomic_and_survive_a_new_store_instance(tmp_path: Path) -> None:
    store = JsonResultStore(tmp_path)
    first = store.save(
        kind="widget",
        run_id="run_1",
        request={"request_id": "request_1"},
        result={"artifact_id": "artifact_1"},
    )

    reopened = JsonResultStore(tmp_path).get(first.saved_id)

    assert reopened == first
    assert [item["saved_id"] for item in JsonResultStore(tmp_path).list()] == [first.saved_id]
    assert list(tmp_path.glob(".writing-*")) == []


def test_saved_ids_cannot_escape_the_store_directory(tmp_path: Path) -> None:
    store = JsonResultStore(tmp_path)

    with pytest.raises(KeyError):
        store.get("../outside")


def test_one_corrupt_record_does_not_hide_valid_saved_results(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    store = JsonResultStore(tmp_path)
    valid = store.save(kind="widget", run_id="run_1", request={}, result={})
    (tmp_path / "saved_broken.json").write_text("{", encoding="utf-8")

    assert [entry["saved_id"] for entry in store.list()] == [valid.saved_id]
    assert "saved_broken.json" in caplog.text
