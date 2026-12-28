# core/schema/api/drama_analysis.py
"""作品の分析(core.service.api.drama_analysis。Tools > Analyze Dramaturgy)のDTO。時間はすべて秒。"""

from typing import Literal, Optional

from pydantic import BaseModel


class AnalysisSceneInfo(BaseModel):
    scene_id: str
    act_number: int  # 幕の番号(1から)
    scene_number: int  # 幕の中のシーンの番号(1から)
    title: str
    line_count: int
    chars: int  # 台本の文字数(空白・改行を除く)
    estimated_seconds: float  # 文字数からの目安
    expected_seconds: Optional[float] = None  # 利用者が設定した想定再生時間
    recorded: bool  # 選んだ言語の音声があるか
    recorded_seconds: Optional[float] = None  # 音声の長さ(無い・読めなければNone)


class AnalysisTotalsInfo(BaseModel):
    """合計。expected_seconds・recorded_secondsは、値のあるシーン(それぞれの_count件)だけの合計。"""

    scene_count: int
    line_count: int
    chars: int
    estimated_seconds: float
    expected_seconds: Optional[float] = None
    expected_count: int
    recorded_seconds: Optional[float] = None
    recorded_count: int
    unrecorded_count: int  # 台詞があるのに音声の長さが分からないシーンの数


class AnalysisActInfo(BaseModel):
    act_number: int
    title: str
    totals: AnalysisTotalsInfo


class ProductionTimeItemInfo(BaseModel):
    """作業の種類ごとの、生成AIを呼んだ時間。countは送信の数。"""

    category: str  # production_time_estimator.CATEGORIES
    measured_count: int
    measured_seconds: float
    estimated_count: int
    estimated_seconds: float
    total_seconds: float


class ProductionTimeInfo(BaseModel):
    """制作時間の概算(生成AIを呼んだ時間の合計。手作業の時間を含まない)。measuredは記録、estimatedは記録の無い分の推定。"""

    measured_since: Optional[str] = None  # 記録を始めた日時(ISO 8601。まだ無ければNone)
    measured_seconds: float
    estimated_seconds: float
    total_seconds: float
    items: list[ProductionTimeItemInfo]


class DramaAnalysisResult(BaseModel):
    source: Literal["draft", "confirmed"]  # 読んだ作品(編集用の下書き・確定した最新の版)
    chars_per_minute: int
    languages: list[str]  # 音声を作れる言語
    language: Optional[str] = None  # 実再生時間を測った言語
    acts: list[AnalysisActInfo]
    scenes: list[AnalysisSceneInfo]
    totals: AnalysisTotalsInfo
    production_time: ProductionTimeInfo
