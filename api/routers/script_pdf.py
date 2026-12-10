# api/routers/script_pdf.py
"""
台本のPDFのエンドポイント(core.service.api.script_pdf)。作品の誤りは400。プロジェクト・下書きの不在は
api/main.pyの共通の例外ハンドラが404にする。
"""

from fastapi import APIRouter
from fastapi.responses import Response

from api.routers._http import _bad_request
from core.service.api import script_pdf as script_pdf_api

router = APIRouter()


@router.get("/projects/{project_id}/drama-drafts/{draft_id}/script-pdf")
async def export_script_pdf(project_id: str, draft_id: str, dramaturgy_id: str):
    """PDFそのもの(YAMLではない)。"""
    try:
        data = script_pdf_api.export_script_pdf(project_id, draft_id, dramaturgy_id)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return Response(content=data, media_type="application/pdf")
