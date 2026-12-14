# core/schema/api/term.py
"""用語辞書(core.service.api.term)のDTO。"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

TermImportSource = Literal["csv", "project"]
TermImportStatus = Literal["add", "update", "unchanged", "conflict"]
TermImportResolution = Literal["incoming", "existing", "both"]


class TermReadingInfo(BaseModel):
    scheme: str  # 読みの書き方(core.model.drama.term.ReadingScheme)
    text: str
    is_default: bool = False  # 文脈の指定が無いときの読み(表記ごとに1つ)
    context: Optional[str] = None  # どういう時の読みか
    accent: Optional[str] = None  # 将来用(今は使わない)


class TermFormInfo(BaseModel):
    language: str  # BCP 47の言語のコード
    text: str
    is_preferred: bool = False  # その言語の代表の表記(言語ごとに1つ)
    readings: list[TermReadingInfo] = Field(default_factory=list)


class TermInfo(BaseModel):
    id: Optional[str] = None  # 新しい見出しの保存では空
    kind: str  # 見出しの種類(core.model.drama.term.TermKind)
    description: Optional[str] = None  # それが何か(生成AIに渡す)
    note: Optional[str] = None  # 編集者のメモ(生成AIに渡さない)
    forms: list[TermFormInfo] = Field(default_factory=list)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class TermListResult(BaseModel):
    terms: list[TermInfo]
    kinds: list[str]  # 見出しの種類の一覧(並びがプルダウンの順)
    schemes: list[str]  # 読みの書き方の一覧


class TermImportRequest(BaseModel):
    source: TermImportSource
    content_base64: Optional[str] = None  # source=csv: CSVの中身
    source_project_id: Optional[str] = None  # source=project: 取り込み元のプロジェクト
    apply: bool = False  # falseなら、見出しごとの状態を返すだけ
    resolutions: dict[str, TermImportResolution] = Field(default_factory=dict)  # conflictの見出しのkey → 扱い


class TermImportItem(BaseModel):
    key: str  # resolutionsのキー
    status: TermImportStatus
    term: TermInfo  # 取り込む見出し
    existing: Optional[TermInfo] = None  # update・unchanged・conflictのときの今の見出し
    resolution: Optional[TermImportResolution] = None  # 反映に使った扱い


class TermImportResult(BaseModel):
    items: list[TermImportItem]
    applied: bool
    added: int = 0
    updated: int = 0
    skipped: int = 0


class TermExtractRequest(BaseModel):
    dramaturgy_id: str  # 台本を読む作品
    scene_id: str  # 読むシーン(1回に1シーン。作品全体は画面がシーンごとに順に頼む)
    draft_id: Optional[str] = None  # 編集用の下書き(あればその台本、無ければ確定した作品モデルの台本)


class TermCandidateInfo(BaseModel):
    text: str  # 台本に出てくる表記
    kind: str  # 見出しの種類の案
    reading: str = ""  # 読みの案(空なら無し)
    scheme: str  # 読みの書き方
    description: str = ""  # 説明の案
    scenes: list[str] = Field(default_factory=list)  # 出てくるシーン(例: 1-2 リフト乗り場)
    occurrences: int = 0  # 台本に出てくる回数


class TermExtractResult(BaseModel):
    language: str  # 台本の言語(候補の表記の言語)
    candidates: list[TermCandidateInfo]
    registered: list[str] = Field(default_factory=list)  # 用語辞書に載っていたので外した言葉
    warnings: list[str] = Field(default_factory=list)
