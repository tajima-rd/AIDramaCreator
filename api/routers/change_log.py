# api/routers/change_log.py
"""変更の記録のエンドポイント(core.service.api.change_log)。入力の誤りは400、記録の不在は404。"""

from fastapi import APIRouter, Request

from api.routers._http import _bad_request, _not_found
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema import ChangeLogEntryRequest
from core.service.api import change_log as change_log_api

router = APIRouter()


def _call(fn, *args):
    try:
        return yaml_response(fn(*args))
    except KeyError as exc:
        raise _not_found(exc) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/projects/{project_id}/change-log")
async def list_entries(project_id: str, dramaturgy_id: str):
    return _call(change_log_api.list_entries, project_id, dramaturgy_id)


@router.post("/projects/{project_id}/change-log")
async def add_entry(project_id: str, request: Request):
    body = await parse_yaml_body(request, ChangeLogEntryRequest)
    return _call(change_log_api.add_entry, project_id, body)


@router.put("/projects/{project_id}/change-log/{entry_id}")
async def update_entry(project_id: str, entry_id: str, request: Request):
    body = await parse_yaml_body(request, ChangeLogEntryRequest)
    return _call(change_log_api.update_entry, project_id, entry_id, body)


@router.delete("/projects/{project_id}/change-log/{entry_id}")
async def delete_entry(project_id: str, entry_id: str, dramaturgy_id: str):
    return _call(change_log_api.delete_entry, project_id, dramaturgy_id, entry_id)
