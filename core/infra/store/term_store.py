# core/infra/store/term_store.py
"""
用語辞書(core.model.drama.term)のテーブル(project.db)。作品モデルの版(下書き→版)の外にあり、エディタから直接保存する
(docs/architecture.md 13節)。見出しは1件ずつ書き直す(表記・読みは消して入れ直す)。接続を受け取り、コミットしない。

- term: 見出し。sort_orderは並び(今は追加した順)
- term_form ⊂term: 言語ごとの表記
- term_reading ⊂term_form: 表記の読み。accentは将来用の列(今は使わない)
"""

import sqlite3
from typing import Any

from core.model.drama.term import ReadingScheme, Term, TermForm, TermKind, TermReading

_SCHEMA = """
CREATE TABLE IF NOT EXISTS term (
    id TEXT PRIMARY KEY,
    sort_order INTEGER NOT NULL,
    kind TEXT NOT NULL,
    description TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS term_form (
    id TEXT PRIMARY KEY,
    term_id TEXT NOT NULL REFERENCES term(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    text TEXT NOT NULL,
    is_preferred INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS term_form_by_text ON term_form (language, text);
CREATE TABLE IF NOT EXISTS term_reading (
    form_id TEXT NOT NULL REFERENCES term_form(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL,
    scheme TEXT NOT NULL,
    text TEXT NOT NULL,
    is_default INTEGER NOT NULL,
    context TEXT,
    accent TEXT,
    PRIMARY KEY (form_id, sort_order)
);
"""


class TermNotFoundError(LookupError):
    def __init__(self, term_id: str):
        super().__init__(f"見出し({term_id})がありません。")
        self.term_id: str = term_id


def ensure_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(_SCHEMA)


def read_terms(conn: sqlite3.Connection) -> list[Term]:
    """すべての見出し(並び順)。表記・読みも並び順。"""
    conn.row_factory = sqlite3.Row
    readings: dict[str, list[TermReading]] = {}
    for row in conn.execute("SELECT * FROM term_reading ORDER BY form_id, sort_order"):
        readings.setdefault(row["form_id"], []).append(
            TermReading(ReadingScheme(row["scheme"]), row["text"], bool(row["is_default"]), row["context"], row["accent"])
        )
    forms: dict[str, list[TermForm]] = {}
    for row in conn.execute("SELECT * FROM term_form ORDER BY term_id, sort_order"):
        form = TermForm(row["language"], row["text"], bool(row["is_preferred"]), readings.get(row["id"], []))
        form.id = row["id"]
        forms.setdefault(row["term_id"], []).append(form)
    terms = []
    for row in conn.execute("SELECT * FROM term ORDER BY sort_order, created_at"):
        term = Term(TermKind(row["kind"]), forms.get(row["id"], []), row["description"], row["note"])
        term.id = row["id"]
        term.created_at = row["created_at"]
        term.updated_at = row["updated_at"]
        terms.append(term)
    return terms


def read_term(conn: sqlite3.Connection, term_id: str) -> Term:
    term = next((t for t in read_terms(conn) if t.id == term_id), None)
    if term is None:
        raise TermNotFoundError(term_id)
    return term


def term_exists(conn: sqlite3.Connection, term_id: str) -> bool:
    return conn.execute("SELECT 1 FROM term WHERE id = ?", (term_id,)).fetchone() is not None


def _insert(conn: sqlite3.Connection, table: str, values: dict[str, Any]) -> None:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", tuple(values.values()))


def write_term(conn: sqlite3.Connection, term: Term) -> None:
    """見出しを書く(あれば表記・読みごと書き直す。並びとcreated_atは元のまま)。created_at・updated_atは呼ぶ側が入れる。"""
    row = conn.execute("SELECT sort_order FROM term WHERE id = ?", (term.id,)).fetchone()
    if row is None:
        sort_order = conn.execute("SELECT COALESCE(MAX(sort_order) + 1, 0) FROM term").fetchone()[0]
    else:
        sort_order = row[0]
    _delete_children(conn, term.id)
    conn.execute("DELETE FROM term WHERE id = ?", (term.id,))
    _insert(
        conn,
        "term",
        {
            "id": term.id,
            "sort_order": sort_order,
            "kind": term.kind.value,
            "description": term.description,
            "note": term.note,
            "created_at": term.created_at,
            "updated_at": term.updated_at,
        },
    )
    for form_order, form in enumerate(term.forms):
        _insert(
            conn,
            "term_form",
            {
                "id": form.id,
                "term_id": term.id,
                "language": form.language,
                "sort_order": form_order,
                "text": form.text,
                "is_preferred": int(form.is_preferred),
            },
        )
        for reading_order, reading in enumerate(form.readings):
            _insert(
                conn,
                "term_reading",
                {
                    "form_id": form.id,
                    "sort_order": reading_order,
                    "scheme": reading.scheme.value,
                    "text": reading.text,
                    "is_default": int(reading.is_default),
                    "context": reading.context,
                    "accent": reading.accent,
                },
            )


def _delete_children(conn: sqlite3.Connection, term_id: str) -> None:
    # 外部キーの制約は接続ごとに有効にしないと効かないので、子は明示して消す
    conn.execute(
        "DELETE FROM term_reading WHERE form_id IN (SELECT id FROM term_form WHERE term_id = ?)", (term_id,)
    )
    conn.execute("DELETE FROM term_form WHERE term_id = ?", (term_id,))


def delete_term(conn: sqlite3.Connection, term_id: str) -> None:
    if not term_exists(conn, term_id):
        raise TermNotFoundError(term_id)
    _delete_children(conn, term_id)
    conn.execute("DELETE FROM term WHERE id = ?", (term_id,))
