# core/service/process/edit/change_log_editor.py
"""
変更の記録(docs/architecture.md 12節)の追加・書き換え・削除。遡り修正の終わりに自動で足し(source=reconcile)、利用者が手で足し・直す。
"""

from datetime import datetime
from typing import Any

from core.infra.store import change_log_store
from core.model.identifier import new_id
from core.project.project import ProjectLayout
from core.schema.formats.change_log import ChangeLog, ChangeLogEntry

EDITABLE = ("title", "intent", "scenes", "changes", "proposal_points")


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _clean(values: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key in EDITABLE:
        value = values.get(key)
        if isinstance(value, list):
            result[key] = [str(v).strip() for v in value if str(v).strip()]
        elif value is not None:
            result[key] = str(value).strip()
    return result


def list_entries(layout: ProjectLayout, dramaturgy_id: str) -> ChangeLog:
    return change_log_store.read_change_log(layout, dramaturgy_id)


def add_entry(layout: ProjectLayout, dramaturgy_id: str, source: str, values: dict[str, Any]) -> ChangeLogEntry:
    fields = _clean(values)
    if not any(fields.get(k) for k in EDITABLE):
        raise ValueError("記録する内容がありません。")
    log = change_log_store.read_change_log(layout, dramaturgy_id)
    now = _now()
    entry = ChangeLogEntry(id=new_id(), created_at=now, updated_at=now, source=source, **fields)
    log.entries.append(entry)
    change_log_store.write_change_log(layout, log)
    return entry


COMPARISON_KINDS = {"differs": "企画と違う", "missing": "企画にあるが作品に無い", "added": "作品で加わった"}


def add_comparison_entries(layout: ProjectLayout, dramaturgy_id: str, items: list[dict[str, Any]]) -> list[ChangeLogEntry]:
    """企画書との比較で利用者が選んだ違いを、1件ずつ記録する(1回の書き込みでまとめて)。文は報告書の言語(日本語)に合わせる。"""
    if not items:
        raise ValueError("記録する違いを選んでください。")
    log = change_log_store.read_change_log(layout, dramaturgy_id)
    now = _now()
    entries: list[ChangeLogEntry] = []
    for item in items:
        before, after = str(item["proposal_text"]).strip(), str(item["work_text"]).strip()
        if not (str(item["title"]).strip() or before or after):
            raise ValueError("見出しも内容も無い違いは記録できません。")
        sides = [f"{name}: {text}" for name, text in (("企画書", before), ("今の作品", after)) if text]
        point = "【" + COMPARISON_KINDS[item["kind"]] + "】" + " → ".join(sides)
        fields = _clean(
            {
                "title": item["title"],
                "intent": item["reason"],
                "scenes": item["places"],
                "changes": [after],
                "proposal_points": [point],
            }
        )
        entries.append(ChangeLogEntry(id=new_id(), created_at=now, updated_at=now, source="comparison", **fields))
    log.entries.extend(entries)
    change_log_store.write_change_log(layout, log)
    return entries


def update_entry(layout: ProjectLayout, dramaturgy_id: str, entry_id: str, values: dict[str, Any]) -> ChangeLogEntry:
    log = change_log_store.read_change_log(layout, dramaturgy_id)
    index = next((i for i, e in enumerate(log.entries) if e.id == entry_id), None)
    if index is None:
        raise KeyError(f"記録が見つかりません: {entry_id}")
    entry = log.entries[index].model_copy(update={**_clean(values), "updated_at": _now()})
    log.entries[index] = entry
    change_log_store.write_change_log(layout, log)
    return entry


def delete_entry(layout: ProjectLayout, dramaturgy_id: str, entry_id: str) -> None:
    log = change_log_store.read_change_log(layout, dramaturgy_id)
    remaining = [e for e in log.entries if e.id != entry_id]
    if len(remaining) == len(log.entries):
        raise KeyError(f"記録が見つかりません: {entry_id}")
    change_log_store.write_change_log(layout, log.model_copy(update={"entries": remaining}))
