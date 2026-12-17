# core/service/api/proposal_comparison.py
"""
企画書と今の作品の段階的な比較(処理はcore.service.process.genai.proposal_comparator)と、サマリから選んだ違いの記録の公開API。
途中経過は作品ごとに1つだけ一時的に残る(run。続きから再開できる)。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、入力・状態の誤りはValueError。
生成AIの呼び出しの失敗はそのほかの例外。
"""

from core.infra.store.project_file_store import read_project
from core.infra.store.project_registry_store import resolve_layout
from core.project.project import Project
from core.schema import (
    ProposalComparisonBaselineInfo,
    ProposalComparisonOptions,
    ProposalComparisonRecordRequest,
    ProposalComparisonRunResult,
    ProposalComparisonSceneInfo,
    ProposalComparisonStageRequest,
    ProposalComparisonStartRequest,
)
from core.service.process.genai import proposal_comparator


def _project(project_id: str) -> Project:
    return read_project(resolve_layout(project_id).root_dir)


def options(project_id: str, dramaturgy_id: str) -> ProposalComparisonOptions:
    result = proposal_comparator.options(_project(project_id), dramaturgy_id)
    return ProposalComparisonOptions(
        version=result.version,
        baselines=[ProposalComparisonBaselineInfo(key=b.key, version=b.version, date=b.date) for b in result.baselines],
        scenes=[
            ProposalComparisonSceneInfo(
                id=s.scene_id, act=s.act, scene=s.scene, title=s.title, has_synopsis=s.has_synopsis, lines=s.lines
            )
            for s in result.scenes
        ],
        act_count=result.act_count,
    )


def current_run(project_id: str, dramaturgy_id: str) -> ProposalComparisonRunResult:
    return ProposalComparisonRunResult(run=proposal_comparator.current_run(_project(project_id), dramaturgy_id))


def start(project_id: str, request: ProposalComparisonStartRequest) -> ProposalComparisonRunResult:
    run = proposal_comparator.start(
        _project(project_id), request.dramaturgy_id, request.baseline, request.scene_ids, request.with_script,
        request.work, request.acts, request.characters,
    )  # fmt: skip
    return ProposalComparisonRunResult(run=run)


def run_stage(project_id: str, request: ProposalComparisonStageRequest) -> ProposalComparisonRunResult:
    run = proposal_comparator.run_stage(_project(project_id), request.dramaturgy_id, request.run_id, request.index)
    return ProposalComparisonRunResult(run=run)


def record(project_id: str, request: ProposalComparisonRecordRequest) -> ProposalComparisonRunResult:
    """選んだ違いを変更の記録に足し、記録済みの印を付けた途中経過を返す。"""
    project = _project(project_id)
    proposal_comparator.record(project, request.dramaturgy_id, request.run_id, [i.model_dump() for i in request.items])
    return current_run(project_id, request.dramaturgy_id)


def discard(project_id: str, dramaturgy_id: str) -> ProposalComparisonRunResult:
    """途中経過を捨てる(変更の記録に足したものは残る)。"""
    proposal_comparator.discard(_project(project_id), dramaturgy_id)
    return ProposalComparisonRunResult(run=None)
