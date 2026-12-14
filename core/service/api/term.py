# core/service/api/term.py
"""
用語辞書の公開API(処理はcore.service.process.edit.term_editor)。作品モデルの版の外にあり、保存はすぐに確定する。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、見出しが無ければTermNotFoundError、中身・CSVの誤り・台本の無い作品はValueError。
生成AIの呼び出しの失敗はその例外のまま。
"""

import base64
import binascii

from core.infra.store.project_file_store import read_project
from core.infra.store.project_registry_store import resolve_layout
from core.model.drama.term import ReadingScheme, Term, TermForm, TermKind, TermReading
from core.schema.api.term import (
    TermCandidateInfo,
    TermExtractRequest,
    TermExtractResult,
    TermFormInfo,
    TermImportItem,
    TermImportRequest,
    TermImportResult,
    TermInfo,
    TermListResult,
    TermReadingInfo,
)
from core.service.process.edit import term_editor
from core.service.process.genai import term_extractor

MAX_CSV_BYTES = 10 * 1024 * 1024


def _to_info(term: Term) -> TermInfo:
    return TermInfo(
        id=term.id,
        kind=term.kind.value,
        description=term.description,
        note=term.note,
        forms=[
            TermFormInfo(
                language=f.language,
                text=f.text,
                is_preferred=f.is_preferred,
                readings=[
                    TermReadingInfo(scheme=r.scheme.value, text=r.text, is_default=r.is_default, context=r.context, accent=r.accent)
                    for r in f.readings
                ],
            )
            for f in term.forms
        ],
        created_at=term.created_at,
        updated_at=term.updated_at,
    )


def _choice(enum_type, value: str, label: str):
    try:
        return enum_type(value)
    except ValueError as exc:
        raise ValueError(f"{label}「{value}」はありません({', '.join(e.value for e in enum_type)})。") from exc


def _from_info(info: TermInfo) -> Term:
    term = Term(
        _choice(TermKind, info.kind, "見出しの種類"),
        [
            TermForm(
                f.language,
                f.text,
                f.is_preferred,
                [
                    TermReading(_choice(ReadingScheme, r.scheme, "読みの書き方"), r.text, r.is_default, r.context, r.accent)
                    for r in f.readings
                ],
            )
            for f in info.forms
        ],
        info.description,
        info.note,
    )
    if info.id:
        term.id = info.id
    return term


def _db(project_id: str) -> str:
    return resolve_layout(project_id).project_db_path


def list_terms(project_id: str) -> TermListResult:
    return TermListResult(
        terms=[_to_info(t) for t in term_editor.list_terms(_db(project_id))],
        kinds=[k.value for k in TermKind],
        schemes=[s.value for s in ReadingScheme],
    )


def create_term(project_id: str, info: TermInfo) -> TermInfo:
    info = info.model_copy(update={"id": None})
    return _to_info(term_editor.save_term(_db(project_id), _from_info(info)))


def update_term(project_id: str, term_id: str, info: TermInfo) -> TermInfo:
    db_path = _db(project_id)
    term_editor.get_term(db_path, term_id)  # 無ければTermNotFoundError
    return _to_info(term_editor.save_term(db_path, _from_info(info.model_copy(update={"id": term_id}))))


def delete_term(project_id: str, term_id: str) -> None:
    term_editor.delete_term(_db(project_id), term_id)


def export_csv(project_id: str) -> bytes:
    return term_editor.export_csv(_db(project_id))


def import_terms(project_id: str, request: TermImportRequest) -> TermImportResult:
    db_path = _db(project_id)
    if request.source == "csv":
        if not request.content_base64:
            raise ValueError("取り込むCSVがありません。")
        try:
            data = base64.b64decode(request.content_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("ファイルの中身(base64)を読めません。") from exc
        if len(data) > MAX_CSV_BYTES:
            raise ValueError(f"ファイルが大きすぎます(上限{MAX_CSV_BYTES // (1024 * 1024)}MB)。")
        outcome = term_editor.import_csv(db_path, data, request.apply, dict(request.resolutions))
    else:
        if not request.source_project_id:
            raise ValueError("取り込み元のプロジェクトを選んでください。")
        if request.source_project_id == project_id:
            raise ValueError("同じプロジェクトからは取り込めません。")
        source_db = _db(request.source_project_id)
        outcome = term_editor.import_from_project(db_path, source_db, request.apply, dict(request.resolutions))
    return TermImportResult(
        items=[
            TermImportItem(
                key=i.key,
                status=i.status,
                term=_to_info(i.term),
                existing=_to_info(i.existing) if i.existing else None,
                resolution=i.resolution,
            )
            for i in outcome.items
        ],
        applied=outcome.applied,
        added=outcome.added,
        updated=outcome.updated,
        skipped=outcome.skipped,
    )


def extract_terms(project_id: str, request: TermExtractRequest) -> TermExtractResult:
    """作品の1つのシーンの台本から用語の候補を集める(用語辞書は変えない)。"""
    project = read_project(resolve_layout(project_id).root_dir)
    outcome = term_extractor.extract_terms(project, request.dramaturgy_id, request.scene_id, request.draft_id)
    return TermExtractResult(
        language=outcome.language,
        candidates=[
            TermCandidateInfo(
                text=c.text,
                kind=c.kind.value,
                reading=c.reading,
                scheme=c.scheme.value,
                description=c.description,
                scenes=c.scenes,
                occurrences=c.occurrences,
            )
            for c in outcome.candidates
        ],
        registered=outcome.registered,
        warnings=outcome.warnings,
    )
