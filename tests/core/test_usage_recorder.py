# tests/core/test_usage_recorder.py
"""生成AIを呼んだ時間の記録(core.service.process.genai.usage_recorder)。"""

import sqlite3

import pytest

from core.infra.store import genai_usage_store
from core.service.process.genai.usage_recorder import recorded_usage


@pytest.fixture
def db_path(tmp_path):
    return str(tmp_path / "project.db")


def test_records_success_and_failure(db_path):
    with recorded_usage(db_path, "work", "write_dialogue", "scene"):
        pass
    with pytest.raises(RuntimeError), recorded_usage(db_path, "work", "speech", "scene", "ja", calls=0) as usage:
        usage.calls += 2
        raise RuntimeError("上限")
    first, second = genai_usage_store.list_usages(db_path)
    assert (first.task, first.scene_id, first.calls, first.succeeded) == ("write_dialogue", "scene", 1, True)
    assert (second.language, second.calls, second.succeeded) == ("ja", 2, False)
    assert second.seconds >= 0


def test_nothing_is_recorded_when_nothing_was_sent(db_path):
    with pytest.raises(ValueError), recorded_usage(db_path, "work", "speech", calls=0):
        raise ValueError("声の設定がありません")
    assert genai_usage_store.list_usages(db_path) == []


def test_recording_failure_keeps_the_reply(db_path, monkeypatch):
    def broken(*args):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(genai_usage_store, "add_usage", broken)
    with recorded_usage(db_path, "work", "write_dialogue"):
        reply = "返事"
    assert reply == "返事"
