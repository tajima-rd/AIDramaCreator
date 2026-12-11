# core/service/api/reconcile.py
"""
台本からの遡り修正(Tools > Reconcile from Script...。処理はcore.service.process.genai.script_reconciler)の公開API。
提案は記録しない(画面が持ち、Applyで送り返す)。Applyは編集用の下書きに入り、確定はSave Version。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、下書きが無ければDraftNotFoundError、入力・状態の誤りはValueError。
生成AIの呼び出しの失敗はそのほかの例外。
"""

from core.infra.store.project_file_store import read_project
from core.infra.store.project_registry_store import resolve_layout
from core.schema import (
    ReconcileApplyRequest,
    ReconcileApplyResult,
    ReconcileFindingInfo,
    ReconcileProposalInfo,
    ReconcileProposeRequest,
)
from core.service.process.genai import script_reconciler


def propose(project_id: str, draft_id: str, request: ReconcileProposeRequest) -> ReconcileProposalInfo:
    project = read_project(resolve_layout(project_id).root_dir)
    result = script_reconciler.propose(
        project, draft_id, request.dramaturgy_id, request.stage, request.scene_ids, request.intent, request.notes, request.points
    )
    return ReconcileProposalInfo(
        stage=result.stage,
        message=result.message,
        proposal=result.proposal,
        changes=result.changes,
        warnings=result.warnings,
        questions=result.questions,
        upstream_note=result.upstream_note,
        findings=[ReconcileFindingInfo(**f) for f in result.findings],
        direction_stale=result.direction_stale,
        base_revision=result.base_revision,
    )


def apply(project_id: str, draft_id: str, request: ReconcileApplyRequest) -> ReconcileApplyResult:
    project = read_project(resolve_layout(project_id).root_dir)
    result = script_reconciler.apply(
        project, draft_id, request.dramaturgy_id, request.stage, request.scene_ids, request.proposal, request.base_revision
    )
    return ReconcileApplyResult(revision=result.revision, changes=result.changes, warnings=result.warnings)
