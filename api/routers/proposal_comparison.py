# api/routers/proposal_comparison.py
"""
企画書と今の作品の段階的な比較のエンドポイント(core.service.api.proposal_comparison)。段階の比較は生成AIを呼ぶので、スレッドで動かす。
入力・状態の誤りと生成AIの未設定は400、生成AIの呼び出しの失敗は502。プロジェクトの不在・生成AIの上限はapi/main.pyの共通の例外ハンドラ。
"""

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from api.routers._http import _bad_request
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema import (
    ProposalComparisonRecordRequest,
    ProposalComparisonStageRequest,
    ProposalComparisonStartRequest,
)
from core.service.api import ProjectNotFoundError, RateLimitError
from core.service.api import proposal_comparison as comparison_api

router = APIRouter()
BASE = "/projects/{project_id}/proposal-comparison"


def _call(fn: Callable[..., Any], *args: Any):
    try:
        return yaml_response(fn(*args))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get(BASE)
async def current_run(project_id: str, dramaturgy_id: str):
    return _call(comparison_api.current_run, project_id, dramaturgy_id)


@router.get(f"{BASE}/options")
async def options(project_id: str, dramaturgy_id: str):
    return _call(comparison_api.options, project_id, dramaturgy_id)


@router.post(BASE)
async def start(project_id: str, request: Request):
    return _call(comparison_api.start, project_id, await parse_yaml_body(request, ProposalComparisonStartRequest))


@router.post(f"{BASE}/stage")
async def run_stage(project_id: str, request: Request):
    body = await parse_yaml_body(request, ProposalComparisonStageRequest)
    try:
        return yaml_response(await run_in_threadpool(comparison_api.run_stage, project_id, body))
    except (ProjectNotFoundError, RateLimitError):
        raise
    except (KeyError, ValueError) as exc:
        raise _bad_request(exc) from exc
    except Exception as exc:  # 接続・認証・応答の形の誤り等、生成AIの呼び出しの失敗
        raise HTTPException(status_code=502, detail=f"生成AIの呼び出しに失敗しました: {type(exc).__name__}: {exc}") from exc


@router.post(f"{BASE}/record")
async def record(project_id: str, request: Request):
    return _call(comparison_api.record, project_id, await parse_yaml_body(request, ProposalComparisonRecordRequest))


@router.delete(BASE)
async def discard(project_id: str, dramaturgy_id: str):
    return _call(comparison_api.discard, project_id, dramaturgy_id)
