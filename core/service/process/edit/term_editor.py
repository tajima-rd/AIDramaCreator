# core/service/process/edit/term_editor.py
"""
用語辞書(core.model.drama.term)の手順: 一覧・保存・削除・CSVの書き出しと取り込み・別のプロジェクトからの取り込み
(docs/architecture.md 13節)。project.dbのパスを受け取る。作品モデルの版の外にあり、保存はすぐに確定する。

保存の前に整える(normalize_term): 前後の空白を除き、言語ごとの代表の表記・表記ごとの既定の読みを1つにする
(無ければ最初のもの、複数あれば最初のもの)。表記が無い・言語が一覧に無い・同じ見出しに同じ言語と表記が2つある等は断る。

取り込み(CSV・別のプロジェクト)は、取り込む見出しごとに状態を決めてから(plan)、選んだ扱いで反映する:
- update / unchanged: 同じidの見出しがある(書き出したCSVを直して戻す、同じプロジェクトから取り込み直す)。updateは上書き
- conflict: idは無いが、ある言語の代表の表記が同じ見出しがある。incoming(取り込む側で上書き。今の見出しのidを保つ)・
  existing(今の見出しを残し、取り込まない)・both(両方残す。同形異義語)から選ぶ。選ばれていなければ反映しない
- add: 新しい見出し
表記のidは取り込むたびに付け直す(別のプロジェクトのidと重ねないため)。
"""

import copy
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Optional

from core.infra.io import term_csv_converter
from core.infra.io.language_list_reader import read_languages
from core.infra.store import term_store
from core.model.drama.term import Term
from core.model.identifier import new_id

ADD = "add"
UPDATE = "update"
UNCHANGED = "unchanged"
CONFLICT = "conflict"

INCOMING = "incoming"
EXISTING = "existing"
BOTH = "both"
RESOLUTIONS = (INCOMING, EXISTING, BOTH)


class ImportItem:
    """取り込む見出し1件。keyは選んだ扱い(resolutions)を指す名前(CSVのterm_idか"row:<行>"、別のプロジェクトなら見出しのid)。
    existingはupdate・unchanged・conflictのときの今の見出し。resolutionは反映に使った扱い(conflictのときだけ)。"""

    def __init__(self, key: str, term: Term, status: str, existing: Optional[Term] = None):
        self.key: str = key
        self.term: Term = term
        self.status: str = status
        self.existing: Optional[Term] = existing
        self.resolution: Optional[str] = None


class ImportOutcome:
    def __init__(self, items: list[ImportItem], applied: bool, added: int = 0, updated: int = 0, skipped: int = 0):
        self.items: list[ImportItem] = items
        self.applied: bool = applied
        self.added: int = added
        self.updated: int = updated
        self.skipped: int = skipped


def _now() -> str:
    return datetime.now(UTC).astimezone().isoformat()


@contextmanager
def _connect(db_path: str) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(db_path)
    try:
        term_store.ensure_schema(conn)
        yield conn
        conn.commit()
    finally:
        conn.close()


def _clean(value: Optional[str]) -> Optional[str]:
    text = (value or "").replace("\r\n", "\n").strip()
    return text or None


def normalize_term(term: Term, languages: Optional[set[str]] = None) -> Term:
    """保存できる形に整えた写し(元は変えない)。誤りはValueError。"""
    languages = languages if languages is not None else {e.code for e in read_languages()}
    term = copy.deepcopy(term)
    term.description = _clean(term.description)
    term.note = _clean(term.note)
    forms = []
    seen: set[tuple[str, str]] = set()
    for form in term.forms:
        form.language = (form.language or "").strip()
        form.text = (form.text or "").strip()
        if not form.text:
            raise ValueError("表記が空です。")
        if form.language not in languages:
            raise ValueError(f"表記「{form.text}」の言語「{form.language}」は、作品の言語の一覧にありません。")
        if (form.language, form.text) in seen:
            raise ValueError(f"同じ見出しに、同じ言語({form.language})の表記「{form.text}」が2つあります。")
        seen.add((form.language, form.text))
        readings = []
        for reading in form.readings:
            reading.text = (reading.text or "").strip()
            if not reading.text:
                raise ValueError(f"表記「{form.text}」に空の読みがあります。")
            reading.context = _clean(reading.context)
            reading.accent = _clean(reading.accent)
            readings.append(reading)
        default = next((r for r in readings if r.is_default), readings[0] if readings else None)
        for reading in readings:
            reading.is_default = reading is default
        form.readings = readings
        forms.append(form)
    if not forms:
        raise ValueError("見出しには表記が少なくとも1つ要ります。")
    for language in {f.language for f in forms}:
        in_language = [f for f in forms if f.language == language]
        preferred = next((f for f in in_language if f.is_preferred), in_language[0])
        for form in in_language:
            form.is_preferred = form is preferred
    term.forms = forms
    return term


def _signature(term: Term) -> tuple:
    """中身の比較に使う値(id・日時を除く)。"""
    return (
        term.kind.value,
        term.description,
        term.note,
        tuple(
            (
                f.language,
                f.text,
                f.is_preferred,
                tuple((r.scheme.value, r.text, r.is_default, r.context, r.accent) for r in f.readings),
            )
            for f in term.forms
        ),
    )


def list_terms(db_path: str) -> list[Term]:
    with _connect(db_path) as conn:
        return term_store.read_terms(conn)


def get_term(db_path: str, term_id: str) -> Term:
    """見出し(無ければTermNotFoundError)。"""
    with _connect(db_path) as conn:
        return term_store.read_term(conn, term_id)


def save_term(db_path: str, term: Term) -> Term:
    """見出しを保存する(同じidがあれば書き直す)。保存した見出しを返す。"""
    term = normalize_term(term)
    with _connect(db_path) as conn:
        _write(conn, term)
        return term_store.read_term(conn, term.id)


def _write(conn: sqlite3.Connection, term: Term, created_at: Optional[str] = None) -> None:
    row = conn.execute("SELECT created_at FROM term WHERE id = ?", (term.id,)).fetchone()
    now = _now()
    term.created_at = row[0] if row else (created_at or now)
    term.updated_at = now
    term_store.write_term(conn, term)


def delete_term(db_path: str, term_id: str) -> None:
    with _connect(db_path) as conn:
        term_store.delete_term(conn, term_id)


def export_csv(db_path: str) -> bytes:
    return term_csv_converter.write_term_csv(list_terms(db_path))


def _plan(existing: list[Term], incoming: list[tuple[str, Term]]) -> list[ImportItem]:
    by_id = {t.id: t for t in existing}
    by_form: dict[tuple[str, str], Term] = {}
    for term in existing:
        for form in term.forms:
            if form.is_preferred:
                by_form.setdefault((form.language, form.text), term)
    items = []
    for key, term in incoming:
        same = by_id.get(term.id)
        if same is not None:
            status = UNCHANGED if _signature(same) == _signature(term) else UPDATE
            items.append(ImportItem(key, term, status, same))
            continue
        match = next((by_form[(f.language, f.text)] for f in term.forms if f.is_preferred and (f.language, f.text) in by_form), None)
        items.append(ImportItem(key, term, CONFLICT if match else ADD, match))
    return items


def _import(db_path: str, incoming: list[tuple[str, Term]], apply: bool, resolutions: dict[str, str]) -> ImportOutcome:
    languages = {e.code for e in read_languages()}
    normalized = []
    for key, term in incoming:
        try:
            normalized.append((key, normalize_term(term, languages)))
        except ValueError as exc:
            raise ValueError(f"見出し{key}: {exc}") from exc
    with _connect(db_path) as conn:
        items = _plan(term_store.read_terms(conn), normalized)
        if not apply:
            return ImportOutcome(items, applied=False)
        missing = [i.key for i in items if i.status == CONFLICT and resolutions.get(i.key) not in RESOLUTIONS]
        if missing:
            raise ValueError(f"表記が同じ見出しの扱いを選んでください: {', '.join(missing)}")
        added = updated = skipped = 0
        for item in items:
            term = copy.deepcopy(item.term)
            for form in term.forms:
                form.id = new_id()
            if item.status == UNCHANGED:
                skipped += 1
                continue
            if item.status == CONFLICT:
                item.resolution = resolutions[item.key]
                if item.resolution == EXISTING:
                    skipped += 1
                    continue
                if item.resolution == INCOMING:
                    term.id = item.existing.id
                    updated += 1
                else:
                    added += 1
            elif item.status == UPDATE:
                updated += 1
            else:
                added += 1
            _write(conn, term)
        return ImportOutcome(items, applied=True, added=added, updated=updated, skipped=skipped)


def import_csv(db_path: str, data: bytes, apply: bool, resolutions: Optional[dict[str, str]] = None) -> ImportOutcome:
    """用語辞書のCSVを取り込む。applyでなければ、見出しごとの状態を返すだけ。"""
    return _import(db_path, term_csv_converter.read_term_csv(data), apply, resolutions or {})


def read_source_terms(source_db_path: str) -> list[Term]:
    """別のプロジェクトのproject.dbの用語辞書(読むだけ。表が無ければ空)。"""
    conn = sqlite3.connect(f"file:{source_db_path}?mode=ro", uri=True)
    try:
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'term_reading'").fetchone()
        return term_store.read_terms(conn) if exists else []
    finally:
        conn.close()


def import_from_project(
    db_path: str, source_db_path: str, apply: bool, resolutions: Optional[dict[str, str]] = None
) -> ImportOutcome:
    """別のプロジェクトの用語辞書を取り込む(全部の見出し。選んだ扱いはresolutions)。"""
    incoming = [(t.id, t) for t in read_source_terms(source_db_path)]
    return _import(db_path, incoming, apply, resolutions or {})
