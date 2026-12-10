# api/routers/reconcile.py
"""
台本からの遡り修正のエンドポイント(core.service.api.reconcile)。提案を作るのは生成AIを呼ぶので、スレッドで動かす。
入力・状態の誤りと生成AIの未設定は400、生成AIの呼び出しの失敗は502。プロジェクト・下書きの不在はapi/main.pyの共通の例外ハンドラが404にする。
"""

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from api.routers._http import _bad_request
from api.yaml_io import parse_yaml_body, yaml_response
from core.genai.rate_limit import RateLimitError
from core.infra.store.drama_version_store import DraftNotFoundError
from core.project.project import ProjectNotFoundError
from core.schema import ReconcileApplyRequest, ReconcileProposeRequest
from core.service.api import reconcile as reconcile_api

router = APIRouter()


@router.post("/projects/{project_id}/drama-drafts/{draft_id}/reconcile")
async def propose(project_id: str, draft_id: str, request: Request):
    body = await parse_yaml_body(request, ReconcileProposeRequest)
    try:
        return yaml_response(await run_in_threadpool(reconcile_api.propose, project_id, draft_id, body))
    except (ProjectNotFoundError, DraftNotFoundError):
        raise
    except (KeyError, ValueError) as exc:
        raise _bad_request(exc) from exc
    except RateLimitError:  # 上限はapi/main.pyの共通の例外ハンドラが429にする
        raise
    except Exception as exc:  # 接続・認証・応答の形の誤り等、生成AIの呼び出しの失敗
        raise HTTPException(status_code=502, detail=f"生成AIの呼び出しに失敗しました: {type(exc).__name__}: {exc}") from exc


@router.post("/projects/{project_id}/drama-drafts/{draft_id}/reconcile/apply")
async def apply(project_id: str, draft_id: str, request: Request):
    body = await parse_yaml_body(request, ReconcileApplyRequest)
    try:
        return yaml_response(reconcile_api.apply(project_id, draft_id, body))
    except (KeyError, ValueError) as exc:
        raise _bad_request(exc) from exc
