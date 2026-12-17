# core/prompt/recording_setting.py
"""
音声の共通設定の自動設定(Dramaturgy EditorのRecordingタブ)のプロンプトと、生成AIに返させる構造。生成AIは呼ばない
(呼ぶのはcore.service.process.genai.recording_setting_suggester)。タスクはsuggest_recording_setting(エージェントに属さない処理)。

人物・配役の設定のうち、声に影響するものだけを渡し、音声合成にそのまま渡せる短い英語の指示にさせる。声に関わらない経歴・人物関係・
一人称・語尾の例は渡さない。英語にするのは、音声合成が日本語の設定を読み上げたため(core.prompt.recording)。
"""

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.agent import Actor
from core.model.drama import Cast, Character, Dramaturgy
from core.prompt.ai_build.casting import cast_text

TASK = "suggest_recording_setting"


class CastProfileDraft(BaseModel):
    number: int = Field(description="配役の番号(「配役」の番号。1から)")
    profile: str = Field(description="その配役の声の基準(英語。1〜3文)")


class RecordingSettingReply(BaseModel):
    common: str = Field(description="すべての配役に共通の指示(英語。1〜2文)。要らなければ空文字")
    casts: list[CastProfileDraft] = Field(description="すべての配役の声の基準(番号の順)")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意(日本語)。無ければ空")


GUIDE = [
    "音声ドラマの音声合成で、すべてのシーン・すべての台詞に同じ文で渡す指示を作る。台詞は1行ずつ別々に合成するので、"
    "この指示で、同じ人物の声がどのシーンでも同じ調子に聞こえるようにする。",
    "配役ごとの声の基準(profile)には、年齢感・声の高さと質・基本の話しぶりと気分・声の張り(力の入れ方)・聞き手との距離・訛り・"
    "基準の速さのうち、設定から分かるものを書く。",
    "配役の演じ方・話す速さ・訛りを最も重んじ、人物の設定(性別・年齢・口調・人物像)で補う。人物像は、声に表れることだけを使う。",
    "共通の指示(common)には、作品の形(音声ガイド・ドラマ等)から決まる、全員に共通の語り口や聞こえ方だけを書く。",
    "訛りは、その言語を話すときのものとして書く(例: When speaking Japanese, a soft Kansai intonation)。ほかの言語の訳文も同じ指示で読むため。",
]

RULES = [
    "commonとprofileは英語で、具体的に短く書く。",
    "どのシーンでも変わらない基準だけを書く。場面ごとの感情の動きは、台詞ごとの演出が別に指示する。",
    "「配役」のすべての番号を1つずつ返す。",
    "「今の共通設定」に書かれたことは、利用者が決めたことなので活かす(英語でなければ英語に直す)。",
    "設定どうしが食い違うとき・声の手がかりが足りないときは、注意(warnings)に書く。",
]

PROHIBITIONS = [
    "人物の名前・地名・台詞の例・引用を書かない(音声合成が読み上げることがある)。",
    "声に関わらない設定(経歴・外見・人物関係・場所)を書かない。",
    "設定に無い性格・訛り・癖を作らない。",
]


def suggestion_prompt() -> Prompt:
    return Prompt(
        components=[
            Section(
                title="音声の共通設定を提案する",
                children=[
                    BulletInstruction(items=GUIDE),
                    MandatoryRule(BulletInstruction(items=RULES)),
                    ForbiddenRule(BulletInstruction(items=PROHIBITIONS)),
                ],
            ),
        ]
    )


def voice_facts(character: Character) -> list[str]:
    """人物の設定のうち、声に影響し得るもの(性別・年齢・口調・話し方の説明・人物像)。"""
    speech = character.speech_style
    lines = [
        f"  * {label}: {value}"
        for label, value in (
            ("性別", character.gender),
            ("年齢", character.age),
            ("口調", speech.tone),
            ("話し方", speech.description),
        )
        if value
    ]
    for characteristic in character.characteristics:
        facts = [characteristic.description] if characteristic.description else []
        for feature in characteristic.features:
            detail = " ".join(part for part in (feature.value, feature.description) if part)
            facts.append(f"{feature.item}: {detail}" if detail else feature.item)
        if facts:
            lines.append(f"  * {characteristic.item}: " + " / ".join(facts))
    return lines


def suggestion_context(dramaturgy: Dramaturgy, casts: list[Cast], common: str, profiles: dict[str, str]) -> str:
    """生成AIに渡す内容(作品・番号付きの配役と、その人物の声に影響する設定・今の共通設定)。commonは今の
    全員に共通の指示、profilesは今の声の基準(配役のid→文)。"""
    proposal = dramaturgy.proposal
    text = [f"# 作品: {dramaturgy.title}"]
    text += [
        f"* {label}: {value}" for label, value in (("ログライン", proposal.logline), ("企画意図", proposal.intent)) if value
    ]
    actors = {a.casting_id: a for a in dramaturgy.agents if isinstance(a, Actor)}
    text += ["", "# 配役"]
    for number, cast in enumerate(casts, start=1):
        text += [f"{number}. {cast_text(cast, actors.get(cast.id)).removeprefix('* ')}", *voice_facts(cast.character)]
    written = [f"* 共通の指示: {common.strip()}"] if common.strip() else []
    written += [f"* 配役{n}: {profiles[c.id].strip()}" for n, c in enumerate(casts, start=1) if profiles.get(c.id, "").strip()]
    text += ["", "# 今の共通設定", *(written or ["(まだ無い)"])]
    return "\n".join(text)
