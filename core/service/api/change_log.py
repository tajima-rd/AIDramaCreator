# core/service/api/change_log.py
"""
変更の記録(作品ごと。<プロジェクト>/reports/<作品のid>/change_log.json。処理はcore.service.process.edit.change_log_editor)の公開API。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、記録が無ければKeyError、入力の誤りはValueError。
"""

from core.infra.store.project_registry_store import resolve_layout
from core.schema import (
    ChangeLogDeleteResult,
    ChangeLogEntryInfo,
    ChangeLogEntryRequest,
    ChangeLogListResult,
)
from core.service.process.edit import change_log_editor


def _values(request: ChangeLogEntryRequest) -> dict:
    return request.model_dump(include=set(change_log_editor.EDITABLE), exclude_none=True)


def list_entries(project_id: str, dramaturgy_id: str) -> ChangeLogListResult:
    log = change_log_editor.list_entries(resolve_layout(project_id), dramaturgy_id)
    return ChangeLogListResult(entries=[ChangeLogEntryInfo(**e.model_dump()) for e in log.entries])


def add_entry(project_id: str, request: ChangeLogEntryRequest) -> ChangeLogEntryInfo:
    entry = change_log_editor.add_entry(resolve_layout(project_id), request.dramaturgy_id, request.source, _values(request))
    return ChangeLogEntryInfo(**entry.model_dump())


def update_entry(project_id: str, entry_id: str, request: ChangeLogEntryRequest) -> ChangeLogEntryInfo:
    entry = change_log_editor.update_entry(resolve_layout(project_id), request.dramaturgy_id, entry_id, _values(request))
    return ChangeLogEntryInfo(**entry.model_dump())


def delete_entry(project_id: str, dramaturgy_id: str, entry_id: str) -> ChangeLogDeleteResult:
    change_log_editor.delete_entry(resolve_layout(project_id), dramaturgy_id, entry_id)
    return ChangeLogDeleteResult(deleted=entry_id)
