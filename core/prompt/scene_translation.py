# core/prompt/scene_translation.py
"""
シーンの台詞の翻訳(Dramaturgy EditorのScenesタブのTranslation)のプロンプトと、生成AIに返させる構造。担当はStageManager、
タスクはtranslate(docs/model_design.md)。生成AIは呼ばない(呼ぶのはcore.service.process.genai.scene_translator)。

訳すのは、台詞ごとの原稿の音声にする文(感情タグ入り。原稿が無い・今の台詞と食い違うなら台詞)。訳す言語は利用者が選ぶ(いくつでも。
2026-10-06ユーザー)。同じ所に同じ感情タグを挿む。訳文はRecordingでその言語の音声を作るときに読む(Dialogue.translations)。
"""

from typing import Optional

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.infra.io.language_list_reader import read_languages
from core.model.agent.base_agent import BaseAgent
from core.model.drama import Dramaturgy, Scene
from core.model.drama.script import Line
from core.prompt.agent_instruction import agent_task_sections
from core.prompt.ai_build.common import COMMON_RULES, BuildMode, EvidenceItem
from core.prompt.ai_build.direction import AUDIO_TAGS, bare_text, dialogue_of, ordered_lines
from core.prompt.ai_build.scene_synopsis import scene_text
from core.prompt.character_profile import character_profile

TASK = "translate"


class LineTranslation(BaseModel):
    number: int = Field(description="台詞の番号(「訳す台詞」の番号。1から)")
    translated_text: str = Field(description="訳文(元の文と同じ所に同じ感情タグを挿む)")


class SceneTranslationReply(BaseModel):
    translations: list[LineTranslation] = Field(description="すべての台詞の訳文(台詞の順)")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意(訳しにくい言葉・地名の読み等)。無ければ空")


GUIDE = [
    "音声ドラマの台詞を、指定された言語へ訳す。訳文はそのまま音声合成で読み上げる。",
    "訳すときは、言葉の意味だけでなく、訳す言語の文化圏の習慣・感じ方も含めて考える。",
    "話し言葉に訳す。人物の性格・年齢・口調・一人称と、相手への呼び方・口調(人物関係)が訳文でも伝わるようにする。",
    "元の文の感情タグ(" + ", ".join(AUDIO_TAGS) + ")は、訳文の同じ所(文頭・文末・感情の変わり目)に同じものを挿む。タグの文字は訳さない。",
    "地名・人名・施設名は、その言語で通じる書き方にする(定まった訳が無ければ読みを写す)。",
    "シーンの場所・状況・あらすじと、前後の台詞の流れに合う訳にする。",
    "「作品と聞き手」に書いた、作品が誰に向けたものかを踏まえる。",
    "「翻訳の方針」があれば、必ず従う(利用者がこの言語について決めたこと)。",
]

RULES = [
    "「訳す台詞」のすべての台詞を、番号と一緒に1つずつ返す。",
    "迷った言葉・訳しにくい言葉があれば、注意(warnings)に書く。",
]

PROHIBITIONS = [
    "台詞を足したり、まとめたり、削ったりしない。",
    "一覧に無い感情タグを作らない。訳文に、話者の名前・ト書き・訳注を書かない。",
]


def translation_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return Prompt(
        components=[
            *agent_task_sections(agent, TASK),
            Section(
                title="シーンの台詞を訳す",
                children=[
                    BulletInstruction(items=GUIDE),
                    MandatoryRule(BulletInstruction(items=RULES)),
                    ForbiddenRule(BulletInstruction(items=PROHIBITIONS)),
                ],
            ),
        ]
    )


def source_text(scene: Scene, line: Line) -> str:
    """訳す元の文(原稿の音声にする文。原稿が無い・今の台詞と食い違う(原稿の後に台詞を直した)なら台詞)。"""
    dialogue = dialogue_of(scene, line)
    if dialogue is not None and dialogue.text and bare_text(dialogue.text) == bare_text(line.text):
        return dialogue.text
    return line.text


def language_name(code: str) -> str:
    """生成AIに渡す言語の名前。英語の名前とその言語での名前(同じなら1つ)とコード。例: Japanese・日本語(ja)。一覧に無ければコード。"""
    entry = next((e for e in read_languages() if e.code == code), None)
    if not entry:
        return code
    return f"{entry.label}({code})" if entry.label == entry.name else f"{entry.label}・{entry.name}({code})"


def translation_note(dramaturgy: Dramaturgy, language: str) -> str:
    """作品のその言語の翻訳の方針(無ければ空文字)。"""
    return next((n.text.strip() for n in dramaturgy.translation_notes if n.language == language), "")


def _audience_lines(dramaturgy: Dramaturgy) -> list[str]:
    """作品が誰に向けたものか(企画書のログライン・企画意図・対象地域)。"""
    proposal = dramaturgy.proposal
    lines = [f"* 作品: {dramaturgy.title}"]
    for label, value in (("ログライン", proposal.logline), ("企画意図", proposal.intent), ("対象地域", proposal.target_area)):
        if value:
            lines.append(f"* {label}: {value}")
    return lines


def translation_context(
    dramaturgy: Dramaturgy,
    scene: Scene,
    scene_number: int,
    source: str,
    target: str,
    note: str = "",
    current: Optional[dict[int, str]] = None,
) -> str:
    """生成AIに渡す内容(言語・翻訳の方針・作品と聞き手・シーンの設定・話す人物の設定と関係・番号付きの台詞)。source・targetは言語の
    名前(例: 日本語(ja))。noteはその言語の翻訳の方針、currentは今の訳文(台詞の番号→訳文。AI EditorのTranslationで確かめるとき)。"""
    lines = ordered_lines(scene)
    text = [f"# 訳す言語: {source} → {target}"]
    if note:
        text += ["", "# 翻訳の方針(利用者がこの言語について決めたこと。必ず従う)", note]
    text += ["", "# 作品と聞き手", *_audience_lines(dramaturgy)]
    text += ["", "# シーン", *scene_text(scene_number, scene)]
    speakers = []
    for line in lines:
        if line.cast not in speakers:
            speakers.append(line.cast)
    text += ["", "# 話す人物の設定"]
    # 人物設定の見出し(#・##)を、この節の下の深さ(###・####)にする
    text += [("##" + character_profile(cast.character)).replace("\n## ", "\n#### ") for cast in speakers]
    people = {cast.character.id for cast in speakers}
    relations = [
        f"* {r.source.name} → {r.target.name}: {r.label}"
        + "".join(f" / {label}: {value}" for label, value in (("呼び方", r.form_of_address), ("口調", r.tone)) if value)
        for r in dramaturgy.relationships
        if r.source.id in people or r.target.id in people
    ]
    if relations:
        text += ["", "# 話す人物の関係", *relations]
    text += ["", "# 訳す台詞"]
    text += [
        f"{number}. {line.cast.character.name}: {source_text(scene, line)}"
        for number, line in enumerate(lines, start=1)
    ]
    if current is not None:
        text += ["", "# 今の訳文(番号は「訳す台詞」と同じ)"]
        text += [f"{number}. {current[number]}" for number in sorted(current)] or ["(まだ無い)"]
    return "\n".join(text)


# ---------------------------------------------------------------------------
# AI EditorのTranslationの工程(シーンごと・言語ごと。docs/architecture.md 10節)
# ---------------------------------------------------------------------------


class TranslationBuildReply(BaseModel):
    message: str = Field(description="利用者への返事")
    has_proposal: bool = Field(description="訳文を作る・直す提案があればtrue")
    translations: list[LineTranslation] = Field(description="作る・直す台詞の訳文(ワンショットではすべての台詞、対話では直す台詞だけ)。提案が無ければ空")
    evidence: list[EvidenceItem] = Field(description="根拠。無ければ空")
    questions: list[str] = Field(description="利用者への質問。無ければ空")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意。無ければ空")


BUILD_ONE_SHOT_RULES = [
    "「訳す台詞」のすべての台詞を訳し、translationsに番号と一緒に1つずつ入れ、has_proposalをtrueにする。",
    "今の訳文があれば、良いところは活かす。",
    "返事(message)には、訳し方で工夫した点を短く書く。",
]
BUILD_DIALOGUE_RULES = [
    "利用者の指示(確かめる観点・直し方)に沿って「今の訳文」を確かめ、直す必要のある台詞だけを、直した訳文でtranslationsに入れる。",
    "直す台詞が無ければhas_proposalをfalseにし、translationsは空にする。返事(message)に、確かめた結果を短く書く。",
    "利用者が求めていない台詞を直さない。",
]


def translation_build_prompt(agent: Optional[BaseAgent], mode: BuildMode) -> Prompt:
    one_shot = mode is BuildMode.ONE_SHOT
    return Prompt(
        components=[
            *agent_task_sections(agent, TASK),
            Section(
                title="シーンの台詞を訳す" if one_shot else "シーンの訳文を、利用者の指示に沿って確かめて直す",
                children=[
                    BulletInstruction(items=GUIDE),
                    MandatoryRule(BulletInstruction(items=COMMON_RULES + (BUILD_ONE_SHOT_RULES if one_shot else BUILD_DIALOGUE_RULES))),
                    ForbiddenRule(BulletInstruction(items=PROHIBITIONS)),
                ],
            ),
        ]
    )


def translation_summary(proposal: dict) -> str:
    """生成AIの過去の提案(画面に出す提案の対応表)を、会話の履歴に入れるための文。"""
    return "\n".join(f"{line.get('number')}. {line.get('translated_text')}" for line in proposal.get("lines") or [])
