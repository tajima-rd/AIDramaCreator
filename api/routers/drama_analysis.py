# api/routers/drama_analysis.py
"""作品の分析のエンドポイント(core.service.api.drama_analysis)。音声のファイルを読むので、スレッドで動かす。誤りは400。"""

from typing import Optional

from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool

from api.routers._http import _bad_request
from api.yaml_io import yaml_response
from core.service.api import drama_analysis as analysis_api

router = APIRouter()


@router.get("/projects/{project_id}/drama-analysis")
async def analyze(project_id: str, dramaturgy_id: str, draft_id: Optional[str] = None, language: str = ""):
    try:
        return yaml_response(await run_in_threadpool(analysis_api.analyze, project_id, dramaturgy_id, draft_id, language))
    except ValueError as exc:
        raise _bad_request(exc) from exc
