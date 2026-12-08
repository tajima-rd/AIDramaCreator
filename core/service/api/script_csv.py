# core/service/api/script_csv.py
"""
シーンと台詞のCSVの公開API(処理はcore.service.process.edit.script_csv_editor)。取り込みは下書きに入り、確定はSave Version。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、下書きが無ければDraftNotFoundError、作品・CSVの誤りはValueError。
"""

import base64
import binascii

from core.infra.store.project_registry_store import resolve_layout
from core.schema.api.script_csv import ScriptCsvImportRequest, ScriptCsvImportResult
from core.service.process.edit import script_csv_editor

MAX_CSV_BYTES = 10 * 1024 * 1024


def export_script_csv(project_id: str, draft_id: str, dramaturgy_id: str) -> bytes:
    return script_csv_editor.export_script_csv(resolve_layout(project_id).project_db_path, draft_id, dramaturgy_id)


def import_script_csv(project_id: str, draft_id: str, request: ScriptCsvImportRequest) -> ScriptCsvImportResult:
    try:
        data = base64.b64decode(request.content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("ファイルの中身(base64)を読めません。") from exc
    if len(data) > MAX_CSV_BYTES:
        raise ValueError(f"ファイルが大きすぎます(上限{MAX_CSV_BYTES // (1024 * 1024)}MB)。")
    outcome = script_csv_editor.import_script_csv(
        resolve_layout(project_id).project_db_path, draft_id, request.dramaturgy_id, data, request.apply
    )
    return ScriptCsvImportResult(changes=outcome.changes, warnings=outcome.warnings, revision=outcome.revision)
