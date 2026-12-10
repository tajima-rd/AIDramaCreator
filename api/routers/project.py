# api/routers/project.py
"""プロジェクト(Project/Connectionメニュー)のエンドポイント(docs/status.md参照)。"""

import os
import tempfile
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from api.yaml_io import parse_yaml_body, yaml_response
from core.project.project import ProjectConflictError
from core.schema import (
    ProjectCreateRequest,
    ProjectOpenRequest,
    ProjectPropertiesUpdateRequest,
    ProjectSaveAsRequest,
    ProjectUpdatePathRequest,
)
from core.service.api import project as project_api

MAX_ARCHIVE_BYTES = 8 * 1024**3  # 取り込むzipの上限

router = APIRouter()


@router.post("/projects")
async def create_project(request: Request):
    body = await parse_yaml_body(request, ProjectCreateRequest)
    try:
        return yaml_response(project_api.create_project(body))
    except FileExistsError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/projects/open")
async def open_project(request: Request):
    body = await parse_yaml_body(request, ProjectOpenRequest)
    try:
        return yaml_response(project_api.open_project(body))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ProjectConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/projects/import")
async def import_project(request: Request, mode: Optional[Literal["replace", "copy"]] = None):
    """本文はzipそのもの(YAMLではない)。同じプロジェクトが別の場所で登録済みなら409(modeを付けて送り直す)。"""
    with tempfile.TemporaryFile() as tmp:
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_ARCHIVE_BYTES:
                raise HTTPException(status_code=400, detail=f"ファイルが大きすぎます(上限{MAX_ARCHIVE_BYTES // 1024**3}GB)。")
            tmp.write(chunk)
        if not size:
            raise HTTPException(status_code=400, detail="ファイルが空です。")
        tmp.seek(0)
        try:
            return yaml_response(await run_in_threadpool(project_api.import_project, tmp, mode))
        except ProjectConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/projects/{project_id}/export")
async def export_project(project_id: str):
    """プロジェクトの一式のzip(持ち運び用)。"""
    path, filename = await run_in_threadpool(project_api.export_project, project_id)
    return FileResponse(path, media_type="application/zip", filename=filename, background=BackgroundTask(os.remove, path))


@router.get("/projects")
async def list_projects():
    return yaml_response(project_api.list_projects())


@router.get("/projects/{project_id}")
async def get_project(project_id: str):
    return yaml_response(project_api.get_project(project_id))


@router.put("/projects/{project_id}")
async def update_project_properties(project_id: str, request: Request):
    body = await parse_yaml_body(request, ProjectPropertiesUpdateRequest)
    return yaml_response(project_api.update_project_properties(project_id, body))


@router.put("/projects/{project_id}/path")
async def update_project_path(project_id: str, request: Request):
    body = await parse_yaml_body(request, ProjectUpdatePathRequest)
    try:
        return yaml_response(project_api.update_project_path(project_id, body))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/projects/{project_id}/save")
async def save_project(project_id: str):
    return yaml_response(project_api.save_project(project_id))


@router.post("/projects/{project_id}/save-as")
async def save_project_as(project_id: str, request: Request):
    body = await parse_yaml_body(request, ProjectSaveAsRequest)
    try:
        return yaml_response(project_api.save_project_as(project_id, body))
    except FileExistsError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
