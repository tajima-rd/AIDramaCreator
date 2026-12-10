# core/schema/api/script_csv.py
"""
シーンと台詞のCSV、演出付きの原稿のCSV(core.service.api.script_csv。kindで選ぶ)のDTO。書き出しはCSVそのものを返す。取り込みは、まずapply=falseで変わる内容を
確かめ、同じ中身をapply=trueで送って下書きに入れる。
"""

from typing import Literal, Optional

from pydantic import BaseModel

# script=シーン(題・あらすじ)と台詞、direction=演出付きの原稿
ScriptCsvKind = Literal["script", "direction"]


class ScriptCsvImportRequest(BaseModel):
    dramaturgy_id: str
    kind: ScriptCsvKind = "script"
    content_base64: str  # CSVの中身(文字コードはサーバーが判断するので、バイト列のまま)
    apply: bool = False  # falseなら変わる内容を返すだけ


class ScriptCsvImportResult(BaseModel):
    changes: list[str]  # 変わる内容(シーンごとに1つ)。空なら変わる所が無い
    warnings: list[str] = []
    revision: Optional[int] = None  # 下書きに入れたときの履歴の番号(入れていなければ無し)
