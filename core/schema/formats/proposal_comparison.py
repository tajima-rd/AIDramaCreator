# core/schema/formats/proposal_comparison.py
"""
企画書と今の作品の比較の途中経過(<プロジェクト>/reports/<作品のid>/proposal_comparison.json。docs/architecture.md 12節)。

段階(stages)を順に比べ、1つ終わるごとに結果を書く。最後の段階(summary)が、それまでの結果を整理したもの。一時的なもので、作品ごとに1つだけ
(新しい比較を始めると置き換え、利用者が捨てると消える)。記録として残すのは、利用者がサマリから選んだ違い(変更の記録)だけ。
"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

COMPARISON_FORMAT = "aidc-proposal-comparison"
COMPARISON_VERSION = 1

StageKind = Literal["scene", "work", "act", "characters", "summary"]
DifferenceKind = Literal["differs", "missing", "added"]


class ComparisonDifference(BaseModel):
    kind: DifferenceKind
    title: str
    proposal_text: str = ""
    work_text: str = ""
    places: list[str] = Field(default_factory=list)  # 作品の該当箇所(「第1幕のシーン3 題」等)
    recorded: bool = False  # 変更の記録に足したか(サマリの違いだけ)


class ComparisonStage(BaseModel):
    kind: StageKind
    scene_id: Optional[str] = None  # kind=scene
    with_script: bool = False  # kind=scene: 台詞も比べるか(あらすじだけか)
    act_number: Optional[int] = None  # kind=scene・act
    scene_number: Optional[int] = None  # kind=scene
    title: str = ""  # シーン・幕の題
    done: bool = False
    message: str = ""
    covered: list[str] = Field(default_factory=list)  # 企画書の内容のうち、ここで描かれているもの
    differences: list[ComparisonDifference] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class ComparisonRun(BaseModel):
    format: str = COMPARISON_FORMAT
    version: int = COMPARISON_VERSION
    id: str
    dramaturgy_id: str
    created_at: str
    work_version: int  # 比べる作品の版(途中で新しい版ができても、始めたときの版のまま比べる)
    baseline_key: Literal["first", "current"]
    baseline_version: int
    baseline_date: str
    all_scenes: bool  # あらすじか台詞のあるすべてのシーンを比べるか(Falseなら「作品に無い」を判断しない)
    stages: list[ComparisonStage]
