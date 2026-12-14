# api/routers/term.py
"""
用語辞書のエンドポイント(core.service.api.term)。中身・CSVの誤りは400。プロジェクト・見出しの不在は
api/main.pyの共通の例外ハンドラが404にする。
"""

from fastapi import APIRouter, Request
from fastapi.responses import Response

from api.routers._http import _bad_request
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema.api.term import TermExtractRequest, TermImportRequest, TermInfo
from core.service.api import term as term_api

router = APIRouter()


@router.get("/projects/{project_id}/terms")
async def list_terms(project_id: str):
    return yaml_response(term_api.list_terms(project_id))


@router.get("/projects/{project_id}/terms/csv")
async def export_terms_csv(project_id: str):
    """CSVそのもの(YAMLではない)。"""
    return Response(content=term_api.export_csv(project_id), media_type="text/csv; charset=utf-8")


@router.post("/projects/{project_id}/terms/import")
async def import_terms(project_id: str, request: Request):
    body = await parse_yaml_body(request, TermImportRequest)
    try:
        return yaml_response(term_api.import_terms(project_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/projects/{project_id}/terms/extract")
async def extract_terms(project_id: str, request: Request):
    """台本から用語の候補を集める(生成AIを使う。用語辞書は変えない)。"""
    body = await parse_yaml_body(request, TermExtractRequest)
    try:
        return yaml_response(term_api.extract_terms(project_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/projects/{project_id}/terms")
async def create_term(project_id: str, request: Request):
    body = await parse_yaml_body(request, TermInfo)
    try:
        return yaml_response(term_api.create_term(project_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.put("/projects/{project_id}/terms/{term_id}")
async def update_term(project_id: str, term_id: str, request: Request):
    body = await parse_yaml_body(request, TermInfo)
    try:
        return yaml_response(term_api.update_term(project_id, term_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.delete("/projects/{project_id}/terms/{term_id}")
async def delete_term(project_id: str, term_id: str):
    term_api.delete_term(project_id, term_id)
    return Response(status_code=204)
