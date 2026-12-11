# core/schema/api/production_report.py
"""制作報告書と基本情報の固定項目(core.service.api.production_report。ファイルの形はcore.schema.formats.production_report)のDTO。"""

from typing import Any, Literal, Optional

from pydantic import BaseModel


class ProductionReportSummary(BaseModel):
    number: int
    stage: str
    stage_label: str
    status: Literal["draft", "issued"]
    report_date: str
    created_at: str
    issued_at: Optional[str] = None


class ProductionReportListResult(BaseModel):
    reports: list[ProductionReportSummary]
    stages: dict[str, str]  # 段階の識別子 → 表示名(New Reportの選択肢)


class ProductionReportBlock(BaseModel):
    """
    報告書の事実の1つのまとまり(画面に表・箇条書きとして出す。出力のMarkdown・PDFと同じ並び)。
    kind: p=段落(text)・note=小見出し(text)・ul=箇条書き(items)・table=表(headersとrows)。
    """

    kind: Literal["p", "note", "ul", "table"]
    text: str = ""
    items: list[str] = []
    headers: list[str] = []
    rows: list[list[str]] = []


class ProductionReportSectionInfo(BaseModel):
    key: str
    title: str
    source: Literal["manual", "ai"]
    text: str
    facts: list[ProductionReportBlock]  # システムが集めた事実(表・一覧)


class ProductionReportBasicItem(BaseModel):
    """1.基本情報の表の1行(画面に表として出す。出力のMarkdown・PDFと同じ行)。"""

    label: str
    value: str


class ProductionReportInfo(BaseModel):
    number: int
    stage: str
    stage_label: str
    final: bool
    status: Literal["draft", "issued"]
    report_date: str
    created_at: str
    updated_at: str
    issued_at: Optional[str] = None
    collected_at: str  # 事実を集めた日時
    basic: list[ProductionReportBasicItem]  # 1.基本情報
    sections: list[ProductionReportSectionInfo]
    consultation: list[str]
    facts: dict[str, Any]


class ProductionReportCreateRequest(BaseModel):
    dramaturgy_id: str
    stage: str


class ProductionReportSectionUpdate(BaseModel):
    key: str
    source: Optional[Literal["manual", "ai"]] = None
    text: Optional[str] = None


class ProductionReportUpdateRequest(BaseModel):
    dramaturgy_id: str
    stage: Optional[str] = None
    report_date: Optional[str] = None
    sections: Optional[list[ProductionReportSectionUpdate]] = None
    consultation: Optional[list[str]] = None


class ProductionReportActionRequest(BaseModel):
    """事実の集め直し(refresh)・発行(issue)。"""

    dramaturgy_id: str


class ProductionReportGenerateRequest(BaseModel):
    dramaturgy_id: str
    sections: list[str]  # 生成AIに書かせる章(overview・progress・consistency・diff)


class ProductionReportGenerateResult(BaseModel):
    report: ProductionReportInfo
    warnings: list[str] = []


class ProductionReportDeleteResult(BaseModel):
    deleted: int


class ReportProfileInfo(BaseModel):
    business_name: str
    client: str
    contractor: str
    contract_period: str
    person_in_charge: str


class ReportProfileUpdateRequest(BaseModel):
    dramaturgy_id: str
    business_name: Optional[str] = None
    client: Optional[str] = None
    contractor: Optional[str] = None
    contract_period: Optional[str] = None
    person_in_charge: Optional[str] = None
