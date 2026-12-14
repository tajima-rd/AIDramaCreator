# core/model/drama/term.py
"""
用語辞書(2026-12-14ユーザー決定。docs/architecture.md 13節)。架空のアイテム・地名等を作品をまたいで使い回すことと、
表記の読み(特に日本語の漢字の読み)を集めることが目的。持ち主はProjectで、全作品に一律で効く。作品モデルの版(下書き→版)には入れない。

見出し(Term。言語に依存しない概念)→ 言語ごとの表記(TermForm)→ 表記の読み(TermReading)の3層。
- 表記は言語ごとに代表(preferred)を1つ持ち、ほかは異表記(本文から語を探すときにだけ使う)
- 読みは表記に付ける(ルビと同じ)。文脈で変わる読みのため複数持てて、既定(default)は1つ
- 同じ表記の別の見出し(同形異義語)は許す
- 人物・場所とはidで結ばない(文字で照合する)
"""

from enum import StrEnum
from typing import Optional

from core.model.identifier import new_id


class TermKind(StrEnum):
    """見出しの種類(固定の一覧。2026-12-14ユーザー決定)。"""

    PLACE = "place"  # 地名
    PERSON = "person"  # 人名
    ORGANIZATION = "organization"  # 組織・団体
    ITEM = "item"  # 物・道具
    CREATURE = "creature"  # 生き物・架空の存在
    EVENT = "event"  # 出来事・行事
    CONCEPT = "concept"  # 用語・概念
    OTHER = "other"  # その他


class ReadingScheme(StrEnum):
    """読みの書き方。言語ごとに使うものが違う(音声合成の提供元に合わせて使い分けるため)。"""

    KANA = "kana"  # かな(日本語)
    ROMAJI = "romaji"  # ローマ字
    IPA = "ipa"  # 国際音声記号
    PINYIN = "pinyin"  # ピンイン(中国語)
    JYUTPING = "jyutping"  # 粤拼(広東語)
    HANGUL = "hangul"  # ハングル(朝鮮語)
    RESPELLING = "respelling"  # 発音の綴り直し(例: TAH-jee-mah)


class TermReading:
    """表記の読み。contextはどういう時の読みか(空なら文脈を問わない)。accentは将来用(今は使わない。日本語なら核の位置を想定)。"""

    def __init__(
        self,
        scheme: ReadingScheme,
        text: str,
        is_default: bool = False,
        context: Optional[str] = None,
        accent: Optional[str] = None,
    ):
        self.scheme: ReadingScheme = scheme
        self.text: str = text
        self.is_default: bool = is_default
        self.context: Optional[str] = context
        self.accent: Optional[str] = accent


class TermForm:
    """言語ごとの表記。languageはBCP 47の言語のコード。is_preferredはその言語の代表の表記。"""

    def __init__(self, language: str, text: str, is_preferred: bool = False, readings: Optional[list[TermReading]] = None):
        self.id: str = new_id()
        self.language: str = language
        self.text: str = text
        self.is_preferred: bool = is_preferred
        self.readings: list[TermReading] = list(readings or [])


class Term:
    """見出し。descriptionはそれが何か(生成AIに渡す)、noteは編集者のメモ(生成AIに渡さない)。"""

    def __init__(
        self,
        kind: TermKind,
        forms: Optional[list[TermForm]] = None,
        description: Optional[str] = None,
        note: Optional[str] = None,
    ):
        self.id: str = new_id()
        self.kind: TermKind = kind
        self.forms: list[TermForm] = list(forms or [])
        self.description: Optional[str] = description
        self.note: Optional[str] = note
        self.created_at: Optional[str] = None
        self.updated_at: Optional[str] = None

    def preferred_form(self, language: str) -> Optional[TermForm]:
        """その言語の代表の表記(無ければNone)。"""
        return next((f for f in self.forms if f.language == language and f.is_preferred), None)
