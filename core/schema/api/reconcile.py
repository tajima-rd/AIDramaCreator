# core/schema/api/reconcile.py
"""台本からの遡り修正(core.service.api.reconcile。docs/architecture.md 11節)のDTO。"""

from typing import Any, Optional

from pydantic import BaseModel


class ReconcileProposeRequest(BaseModel):
    dramaturgy_id: str
    stage: str  # scenes・synopsis・check・casting・characters・groups・relationships・proposal
    scene_ids: list[str] = []  # 利用者が選んだ、直したシーン
    intent: str = ""  # 利用者(Producer)の意図。原文のまま全工程に渡す
    notes: list[str] = []  # 下の工程で変えたこと(各工程のupstream_note・反映した内容)
    points: list[str] = []  # Researcherが示した、この工程の食い違い


class ReconcileFindingInfo(BaseModel):
    area: str  # casting・characters・groups・relationships・proposal
    needs_change: bool
    points: list[str]


class ReconcileProposalInfo(BaseModel):
    stage: str
    message: str
    proposal: Optional[dict[str, Any]] = None  # 画面に出す提案(Applyでそのまま、または直して戻す)。変える所が無ければ無し
    changes: list[str] = []
    warnings: list[str] = []
    questions: list[str] = []
    upstream_note: str = ""  # 上の工程へ伝えること
    findings: list[ReconcileFindingInfo] = []  # checkの結果
    direction_stale: list[str] = []  # checkのとき: 演出付きの原稿が台詞と食い違う対象のシーン
    base_revision: int  # 提案を作ったときの下書きの履歴の番号(Applyで送り返す)


class ReconcileApplyRequest(BaseModel):
    dramaturgy_id: str
    stage: str
    scene_ids: list[str] = []
    proposal: dict[str, Any]
    base_revision: int


class ReconcileApplyResult(BaseModel):
    revision: int
    changes: list[str]
    warnings: list[str] = []
