# api/routers/workspace.py
"""
プロジェクトを置く基準フォルダと、サーバーのPCのフォルダの一覧のエンドポイント(core.service.api.workspace)。
フォルダの一覧はサーバーのPCのファイルの名前を見せるので、サーバーは手元(127.0.0.1)で起動する前提(docs/architecture.md 8節)。
"""

from typing import Optional

from fastapi import APIRouter, Request

from api.routers._http import _bad_request
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema import WorkspaceUpdateRequest
from core.service.api import workspace as workspace_api

router = APIRouter()


@router.get("/workspace")
async def get_workspace():
    return yaml_response(workspace_api.get_workspace())


@router.put("/workspace")
async def update_workspace(request: Request):
    body = await parse_yaml_body(request, WorkspaceUpdateRequest)
    try:
        return yaml_response(workspace_api.update_workspace(body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/workspace/folders")
async def list_folders(path: Optional[str] = None):
    """pathの中のフォルダ(空なら基準フォルダ)。"""
    try:
        return yaml_response(workspace_api.list_folders(path))
    except ValueError as exc:
        raise _bad_request(exc) from exc
