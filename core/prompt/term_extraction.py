# core/prompt/term_extraction.py
"""
台本からの用語の収集(Term EditorのCollect from Script)のプロンプトと、生成AIに返させる構造。生成AIは呼ばない
(呼ぶのはcore.service.process.genai.term_extractor)。タスクはextract_terms(エージェントに属さない処理。作業補助)。

作品の台本(シーンの題と台詞)から、地名・人名・組織・商品名・架空の物等の固有名詞と思われる言葉を拾い、種類・読み・短い説明を付けて返させる。
用語辞書に入れるかは利用者が候補を見て決める(Apply・Apply All)。
"""

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.drama.term import TermKind

TASK = "extract_terms"

KIND_GUIDE = {
    TermKind.PLACE: "地名・施設・建物・山や川等の場所",
    TermKind.PERSON: "人名・あだ名・役職名で呼ばれる特定の人",
    TermKind.ORGANIZATION: "会社・団体・店・学校等",
    TermKind.ITEM: "商品名・料理・道具・乗り物等の、名前の付いた物",
    TermKind.CREATURE: "名前の付いた動物・架空の生き物",
    TermKind.EVENT: "祭り・行事・出来事",
    TermKind.CONCEPT: "作品の中だけの言葉・方言等、聞き手が説明を要する言葉",
    TermKind.OTHER: "上のどれにも当たらない固有名詞",
}


class TermCandidateDraft(BaseModel):
    text: str = Field(description="台本に出てくる表記そのまま(活用・助詞を付けない)")
    kind: str = Field(description="種類(" + ", ".join(k.value for k in TermKind) + " のどれか)")
    reading: str = Field(description="読み。日本語はひらがな、中国語はピンイン、韓国語はハングル、それ以外は綴りから読みが分かりにくい時だけ発音の綴り。分からなければ空文字")
    description: str = Field(description="それが何かの短い説明(1文)。台本から分からなければ空文字")


class TermExtractionReply(BaseModel):
    terms: list[TermCandidateDraft] = Field(description="拾った言葉(台本に出てくる順。同じ言葉は1回だけ)")


GUIDE = [
    "音声ドラマの台本から、用語辞書に載せるとよい言葉(固有名詞と思われる言葉)を拾う。用語辞書は、作品をまたいで言葉を使いまわすことと、"
    "音声合成で正しく読ませることに使う。",
    "種類は次から選ぶ: " + " / ".join(f"{k.value}={v}" for k, v in KIND_GUIDE.items()),
    "読みは、その言葉の普通の読み(地元での読み)を書く。読み方が定まらない・知らない言葉は、推し量った読みを書いてよい。",
]

RULES = [
    "台本に書かれた表記のまま返す(言い換え・正規化をしない)。",
    "同じ言葉は1回だけ返す。",
]

PROHIBITIONS = [
    "普通名詞・一般的な言葉(駅・山・先生等)だけの言葉は拾わない。",
    "台本に無い言葉を作らない。",
]


def extraction_prompt() -> Prompt:
    return Prompt(
        components=[
            Section(
                title="台本から用語の候補を拾う",
                children=[
                    BulletInstruction(items=GUIDE),
                    MandatoryRule(BulletInstruction(items=RULES)),
                    ForbiddenRule(BulletInstruction(items=PROHIBITIONS)),
                ],
            ),
        ]
    )


def extraction_context(title: str, language_name: str, script_lines: list[str]) -> str:
    """生成AIに渡す内容(作品の題・台本の言語・台本の一部)。"""
    return "\n".join([f"# 作品: {title}", f"# 台本の言語: {language_name}", "", "# 台本", *script_lines])
