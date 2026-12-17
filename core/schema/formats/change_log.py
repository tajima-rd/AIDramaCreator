# core/schema/formats/change_log.py
"""
変更の記録(<プロジェクト>/reports/<作品のid>/change_log.json。docs/architecture.md 12節)。

作品を作る途中で方針を変えたこと(企画からの変更等)を、理由とともに残す。制作報告書の「企画からの変更」の材料。
遡り修正(source=reconcile)と企画書との比較(source=comparison)が足し、利用者が手で足し・直す(source=manual)。DBに表を足さないため、JSONのファイルにする。
"""

from typing import Literal

from pydantic import BaseModel, Field

CHANGE_LOG_FORMAT = "aidc-change-log"
CHANGE_LOG_VERSION = 1


class ChangeLogEntry(BaseModel):
    id: str
    created_at: str
    updated_at: str
    source: Literal["reconcile", "manual", "comparison"] = "manual"
    title: str = ""  # 短い見出し
    intent: str = ""  # なぜ変えたか(利用者の原文)
    scenes: list[str] = Field(default_factory=list)  # 関わるシーン(「第1幕のシーン3 題」の形の表示名)
    changes: list[str] = Field(default_factory=list)  # 何を変えたか(反映した内容)
    proposal_points: list[str] = Field(default_factory=list)  # 企画書との食い違い(企画からの変更として残すもの)


class ChangeLog(BaseModel):
    format: str = CHANGE_LOG_FORMAT
    version: int = CHANGE_LOG_VERSION
    dramaturgy_id: str
    entries: list[ChangeLogEntry] = Field(default_factory=list)
