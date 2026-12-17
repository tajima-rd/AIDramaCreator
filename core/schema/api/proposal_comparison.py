# core/schema/api/proposal_comparison.py
"""企画書と今の作品の比較(core.service.api.proposal_comparison。docs/architecture.md 12節)のDTO。"""

from typing import Literal, Optional

from pydantic import BaseModel

from core.schema.formats.proposal_comparison import ComparisonRun, DifferenceKind

ComparisonBaseline = Literal["first", "current"]  # 企画書の入った最初の確定版の企画書、または最新の確定版の企画書


class ProposalComparisonBaselineInfo(BaseModel):
    key: ComparisonBaseline
    version: int
    date: str  # 版を確定した日


class ProposalComparisonSceneInfo(BaseModel):
    id: str
    act: int  # 幕の番号(1から)
    scene: int  # 幕の中のシーンの番号(1から)
    title: str
    has_synopsis: bool
    lines: int  # 台詞の行数


class ProposalComparisonOptions(BaseModel):
    """比較を始める前に画面に出す、選べるもの(生成AIは呼ばない)。"""

    version: int  # 比べる作品の版(最新の確定版)
    baselines: list[ProposalComparisonBaselineInfo]  # 空なら、比べる企画書が無い
    scenes: list[ProposalComparisonSceneInfo]  # あらすじか台詞のあるシーンだけ
    act_count: int  # あらすじのある幕の数


class ProposalComparisonStartRequest(BaseModel):
    dramaturgy_id: str
    baseline: ComparisonBaseline = "first"
    scene_ids: list[str] = []  # 1シーンずつ比べる
    with_script: bool = False  # シーンの台詞も比べるか
    work: bool = True  # 作品のあらすじ
    acts: bool = True  # 幕のあらすじ(1幕ずつ)
    characters: bool = True


class ProposalComparisonStageRequest(BaseModel):
    dramaturgy_id: str
    run_id: str
    index: int  # 段階の番号(0から)


class ProposalComparisonRunResult(BaseModel):
    run: Optional[ComparisonRun] = None  # 途中経過(無ければNone)


class ProposalComparisonRecordItem(BaseModel):
    """サマリの違い1件(文は画面で直したもの)。"""

    index: int  # サマリの違いの番号(0から)
    kind: DifferenceKind
    title: str
    proposal_text: str
    work_text: str
    places: list[str] = []
    reason: str = ""  # 変えた理由(利用者が書く)


class ProposalComparisonRecordRequest(BaseModel):
    dramaturgy_id: str
    run_id: str
    items: list[ProposalComparisonRecordItem]
