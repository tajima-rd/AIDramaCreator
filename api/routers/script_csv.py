# api/routers/script_csv.py
"""
シーンと台詞のCSV・演出付きの原稿のCSV(kind)のエンドポイント(core.service.api.script_csv)。作品・CSVの誤りは400。プロジェクト・下書きの不在は
api/main.pyの共通の例外ハンドラが404にする。
"""

from fastapi import APIRouter, Request
from fastapi.responses import Response

from api.routers._http import _bad_request
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema.api.script_csv import ScriptCsvImportRequest, ScriptCsvKind
from core.service.api import script_csv as script_csv_api

router = APIRouter()


@router.get("/projects/{project_id}/drama-drafts/{draft_id}/script-csv")
async def export_script_csv(project_id: str, draft_id: str, dramaturgy_id: str, kind: ScriptCsvKind = "script"):
    """CSVそのもの(YAMLではない)。kindはscript(シーンと台詞)かdirection(演出付きの原稿)。"""
    try:
        data = script_csv_api.export_script_csv(project_id, draft_id, dramaturgy_id, kind)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return Response(content=data, media_type="text/csv; charset=utf-8")


@router.post("/projects/{project_id}/drama-drafts/{draft_id}/script-csv")
async def import_script_csv(project_id: str, draft_id: str, request: Request):
    body = await parse_yaml_body(request, ScriptCsvImportRequest)
    try:
        return yaml_response(script_csv_api.import_script_csv(project_id, draft_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc
