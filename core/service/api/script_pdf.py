# core/service/api/script_pdf.py
"""
台本のPDF(作品のすべてのシーンの話者と台詞。処理はcore.service.process.edit.script_pdf_exporter)の公開API。
対象は編集用の下書きの内容。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、下書きが無ければDraftNotFoundError、作品の誤りはValueError。
"""

from core.infra.store.project_registry_store import resolve_layout
from core.service.process.edit import script_pdf_exporter


def export_script_pdf(project_id: str, draft_id: str, dramaturgy_id: str) -> bytes:
    return script_pdf_exporter.export_script_pdf(resolve_layout(project_id).project_db_path, draft_id, dramaturgy_id)
