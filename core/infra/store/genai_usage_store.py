# core/infra/store/genai_usage_store.py
"""
生成AIを呼んだ時間の記録(project.dbのgenai_usageテーブル)。作品の分析の制作時間の概算(docs/architecture.md 14節)に使う。

1行が、1つの処理(1回の送信。音声は1シーン分の送信をまとめたもの)。本文・キーは残さない。作品の正本のテーブルは確定のたびに
書き直すので、外部キーで結び付けない(作品・シーンのidで持つ)。
"""

import sqlite3
from datetime import UTC, datetime
from typing import Optional

_SCHEMA = """
CREATE TABLE IF NOT EXISTS genai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dramaturgy_id TEXT NOT NULL,
    scene_id TEXT,
    language TEXT,
    task TEXT NOT NULL,
    calls INTEGER NOT NULL,
    seconds REAL NOT NULL,
    succeeded INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS genai_usage_by_dramaturgy ON genai_usage (dramaturgy_id);
"""


class GenaiUsage:
    """callsは送信の数、secondsはその合計の時間(上限にかかって待った時間を含む)。created_atは終わった日時(ISO 8601)。"""

    def __init__(
        self,
        dramaturgy_id: str,
        scene_id: Optional[str],
        language: Optional[str],
        task: str,
        calls: int,
        seconds: float,
        succeeded: bool,
        created_at: str,
    ):
        self.dramaturgy_id: str = dramaturgy_id
        self.scene_id: Optional[str] = scene_id
        self.language: Optional[str] = language
        self.task: str = task
        self.calls: int = calls
        self.seconds: float = seconds
        self.succeeded: bool = succeeded
        self.created_at: str = created_at


def _connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.executescript(_SCHEMA)
    return conn


def add_usage(
    db_path: str,
    dramaturgy_id: str,
    task: str,
    calls: int,
    seconds: float,
    succeeded: bool,
    scene_id: Optional[str] = None,
    language: Optional[str] = None,
) -> None:
    conn = _connect(db_path)
    try:
        with conn:
            conn.execute(
                "INSERT INTO genai_usage (dramaturgy_id, scene_id, language, task, calls, seconds, succeeded, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    dramaturgy_id,
                    scene_id,
                    language,
                    task,
                    calls,
                    seconds,
                    int(succeeded),
                    datetime.now(UTC).astimezone().isoformat(),
                ),
            )
    finally:
        conn.close()


def list_usages(db_path: str) -> list[GenaiUsage]:
    """プロジェクトのすべての作品の記録(古い順)。"""
    conn = _connect(db_path)
    try:
        return [
            GenaiUsage(
                row["dramaturgy_id"],
                row["scene_id"],
                row["language"],
                row["task"],
                row["calls"],
                row["seconds"],
                bool(row["succeeded"]),
                row["created_at"],
            )
            for row in conn.execute("SELECT * FROM genai_usage ORDER BY id")
        ]
    finally:
        conn.close()
