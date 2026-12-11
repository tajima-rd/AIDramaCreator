# api/routers/production_report.py
"""
制作報告書と基本情報の固定項目のエンドポイント(core.service.api.production_report)。入力・状態の誤りは400、報告書の不在は404。
章の文章を生成AIに書かせるのはスレッドで動かし、上限は429(api/main.pyの共通の例外ハンドラ)、そのほかの生成AIの失敗は502。
"""

from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from api.routers._http import _bad_request, _not_found
from api.yaml_io import parse_yaml_body, yaml_response
from core.genai.rate_limit import RateLimitError
from core.project.project import ProjectNotFoundError
from core.schema import (
    ProductionReportActionRequest,
    ProductionReportCreateRequest,
    ProductionReportGenerateRequest,
    ProductionReportUpdateRequest,
    ReportProfileUpdateRequest,
)
from core.service.api import production_report as report_api

router = APIRouter()
BASE = "/projects/{project_id}/production-reports"


def _call(fn, *args):
    try:
        return fn(*args)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc


def _filename(number: int, ext: str) -> dict[str, str]:
    name = f"制作報告書_第{number}報.{ext}"
    return {"Content-Disposition": f"attachment; filename=report_{number:03d}.{ext}; filename*=UTF-8''{quote(name)}"}


@router.get(BASE)
async def list_reports(project_id: str, dramaturgy_id: str):
    return yaml_response(_call(report_api.list_reports, project_id, dramaturgy_id))


@router.post(BASE)
async def create_report(project_id: str, request: Request):
    body = await parse_yaml_body(request, ProductionReportCreateRequest)
    return yaml_response(_call(report_api.create_report, project_id, body))


@router.get(BASE + "/{number}")
async def get_report(project_id: str, number: int, dramaturgy_id: str):
    return yaml_response(_call(report_api.get_report, project_id, dramaturgy_id, number))


@router.put(BASE + "/{number}")
async def update_report(project_id: str, number: int, request: Request):
    body = await parse_yaml_body(request, ProductionReportUpdateRequest)
    return yaml_response(_call(report_api.update_report, project_id, number, body))


@router.post(BASE + "/{number}/refresh")
async def refresh_report(project_id: str, number: int, request: Request):
    body = await parse_yaml_body(request, ProductionReportActionRequest)
    return yaml_response(_call(report_api.refresh_report, project_id, body.dramaturgy_id, number))


@router.post(BASE + "/{number}/issue")
async def issue_report(project_id: str, number: int, request: Request):
    body = await parse_yaml_body(request, ProductionReportActionRequest)
    return yaml_response(_call(report_api.issue_report, project_id, body.dramaturgy_id, number))


@router.delete(BASE + "/{number}")
async def delete_report(project_id: str, number: int, dramaturgy_id: str):
    return yaml_response(_call(report_api.delete_report, project_id, dramaturgy_id, number))


@router.post(BASE + "/{number}/generate")
async def generate_sections(project_id: str, number: int, request: Request):
    body = await parse_yaml_body(request, ProductionReportGenerateRequest)
    try:
        return yaml_response(await run_in_threadpool(report_api.generate_sections, project_id, number, body))
    except (ProjectNotFoundError, RateLimitError):
        raise
    except KeyError as exc:
        raise _not_found(exc) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc
    except Exception as exc:  # 接続・認証・応答の形の誤り等、生成AIの呼び出しの失敗
        raise HTTPException(status_code=502, detail=f"生成AIの呼び出しに失敗しました: {type(exc).__name__}: {exc}") from exc


@router.get(BASE + "/{number}/markdown")
async def export_markdown(project_id: str, number: int, dramaturgy_id: str):
    text = _call(report_api.export_markdown, project_id, dramaturgy_id, number)
    return Response(content=text, media_type="text/markdown; charset=utf-8", headers=_filename(number, "md"))


@router.get(BASE + "/{number}/pdf")
async def export_pdf(project_id: str, number: int, dramaturgy_id: str):
    data = _call(report_api.export_pdf, project_id, dramaturgy_id, number)
    return Response(content=data, media_type="application/pdf", headers=_filename(number, "pdf"))


@router.get("/projects/{project_id}/report-profile")
async def get_profile(project_id: str, dramaturgy_id: str):
    return yaml_response(_call(report_api.get_profile, project_id, dramaturgy_id))


@router.put("/projects/{project_id}/report-profile")
async def update_profile(project_id: str, request: Request):
    body = await parse_yaml_body(request, ReportProfileUpdateRequest)
    return yaml_response(_call(report_api.update_profile, project_id, body))
