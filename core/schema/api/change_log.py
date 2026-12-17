# core/schema/api/change_log.py
"""変更の記録(core.service.api.change_log。ファイルの形はcore.schema.formats.change_log)のDTO。"""

from typing import Literal, Optional

from pydantic import BaseModel


class ChangeLogEntryInfo(BaseModel):
    id: str
    created_at: str
    updated_at: str
    source: Literal["reconcile", "manual", "comparison"]
    title: str
    intent: str  # なぜ変えたか(利用者の原文)
    scenes: list[str]
    changes: list[str]
    proposal_points: list[str]  # 企画書との食い違い(企画からの変更)


class ChangeLogListResult(BaseModel):
    entries: list[ChangeLogEntryInfo]


class ChangeLogEntryRequest(BaseModel):
    """追加(dramaturgy_idと中身)と書き換え(書いた項目だけ変わる)に使う。"""

    dramaturgy_id: str
    source: Literal["reconcile", "manual", "comparison"] = "manual"  # 追加のときだけ使う
    title: Optional[str] = None
    intent: Optional[str] = None
    scenes: Optional[list[str]] = None
    changes: Optional[list[str]] = None
    proposal_points: Optional[list[str]] = None


class ChangeLogDeleteResult(BaseModel):
    deleted: str
