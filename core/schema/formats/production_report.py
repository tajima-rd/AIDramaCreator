# core/schema/formats/production_report.py
"""
制作報告書(<プロジェクト>/reports/<作品のid>/report_NNN.json)と、基本情報の固定項目(同じ所のprofile.json)。docs/architecture.md 12節。

報告書は第1報・第2報…と番号を重ねる。factsは作ったとき(またはRefresh)にシステムが作品から集めた事実(表・一覧の材料)。sectionsは章ごとの
文章と、その書き手(manual=利用者・ai=生成AI)。status=issued(発行済み)の報告書は直さず、次の報告書の「前回からの差分」の比較元にする。
DBに表を足さないため、JSONのファイルにする。
"""

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

REPORT_FORMAT = "aidc-production-report"
PROFILE_FORMAT = "aidc-report-profile"
FORMAT_VERSION = 1

# 段階(New Reportで選ぶ)。finalは最終報告(3章を制作工程の実施実績にする)
STAGES = {
    "proposal": "企画",
    "characters": "人物",
    "scenes": "シーン構成",
    "script": "台本",
    "direction": "演出",
    "translation": "翻訳",
    "recording": "録音",
    "final": "最終報告",
}
# 文章を持つ章(1.基本情報は事実だけ、6.協議事項は利用者の入力だけ)
SECTION_KEYS = ["overview", "progress", "consistency", "diff"]


class ReportProfile(BaseModel):
    """基本情報の固定項目(作品ごとに1回入れて使い回す)。"""

    format: str = PROFILE_FORMAT
    version: int = FORMAT_VERSION
    dramaturgy_id: str
    business_name: str = ""  # 業務名
    client: str = ""  # 発注者
    contractor: str = ""  # 受注者
    contract_period: str = ""  # 契約期間
    person_in_charge: str = ""  # 担当者


class ReportSection(BaseModel):
    key: str  # overview・progress・consistency・diff
    source: Literal["manual", "ai"] = "manual"
    text: str = ""


class ProductionReport(BaseModel):
    format: str = REPORT_FORMAT
    version: int = FORMAT_VERSION
    dramaturgy_id: str
    number: int  # 第N報
    stage: str  # STAGESのキー
    status: Literal["draft", "issued"] = "draft"
    created_at: str
    updated_at: str
    issued_at: Optional[str] = None
    report_date: str  # 報告日(YYYY-MM-DD)
    profile: Optional[ReportProfile] = None  # 発行したときの基本情報の写し(下書きの間は今のprofile.jsonを使う)
    facts: dict[str, Any] = Field(default_factory=dict)
    sections: list[ReportSection] = Field(default_factory=list)
    consultation: list[str] = Field(default_factory=list)  # 行政側への確認・協議事項(無ければ章を省略)

    @property
    def final(self) -> bool:
        return self.stage == "final"
