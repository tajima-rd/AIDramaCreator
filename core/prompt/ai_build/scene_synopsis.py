# core/prompt/ai_build/scene_synopsis.py
"""
AI Editorのシーンのあらすじの工程(Scenes。docs/architecture.md 10節)。相談相手はScriptwriter、タスクはwrite_synopsis。

右側で選んだ1つのシーンの題・あらすじ(プロット)を書く(ほかのシーンは流れをつなぐための参考として渡す)。場所・描く時期・状況は変えさせない(参考として渡す)。
生成AIはシーンを「第N幕のシーンM」(どちらも1から)で指し、選んだシーンだけを書く(シーンの追加・削除はさせない。
シーンは利用者がAI EditorのScenesのInsert Scene・Dramaturgy EditorのScenesタブ・Make Scenesで作る)。空の値では既存の値を消さない(対話でもワンショットでも)。
"""

from collections.abc import Sequence
from typing import Any, Optional

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.agent.base_agent import BaseAgent
from core.model.drama import Act, Dramaturgy, Scene
from core.prompt.agent_instruction import agent_task_sections
from core.prompt.ai_build.common import COMMON_RULES, BuildMode, EvidenceItem
from core.prompt.ai_build.speech_share import absent_names
from core.prompt.ai_build.synopsis import (
    dramaturgy_background,
    location_lines,
    ordered_acts,
    ordered_scenes,
)

TASK = "write_synopsis"


class SceneSynopsisDraft(BaseModel):
    """シーンの題・あらすじ(更新)。変えない値は空文字。"""

    act: int = Field(description="幕の番号(今のシーンの一覧の「第N幕」のN。1から)")
    scene: int = Field(description="その幕の中のシーンの番号(「シーンM」のM。1から)")
    title: str = Field(description="シーンの題。変えないなら空文字")
    synopsis: str = Field(description="シーンのあらすじ。変えないなら空文字")


class SceneSynopsisReply(BaseModel):
    message: str = Field(description="利用者への返事")
    has_proposal: bool = Field(description="シーンのあらすじを変える提案があればtrue")
    scenes: list[SceneSynopsisDraft] = Field(description="題・あらすじを変えるシーン。提案が無ければ空")
    evidence: list[EvidenceItem] = Field(description="根拠。無ければ空")
    questions: list[str] = Field(description="利用者への質問。無ければ空")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意。無ければ空")


GUIDE = [
    "シーンのあらすじは、そのシーンで誰が何をし、何が起き、次のシーンへどうつながるかを書く。台詞はまだ書かない。",
    "作品全体のあらすじと幕のあらすじに沿わせ、幕の中のシーンどうしで流れがつながるようにする。",
    "シーンの場所・描く時期・状況が決まっていれば、それに合わせる。",
    "シーンの場所に「この場所で案内すること」があれば、そのシーンの中で人物が聞き手に案内する内容として、あらすじに入れる。"
    "「この場所の事実」は、案内や描写の裏付けに使い、事実と食い違う内容を書かない。",
    "企画書、この作品の登場人物と人物関係を元にする。「配役」があれば、役の重さ(主役・脇役・端役)に合わせる。",
    "「このシーンに登場しない人物」は、そのシーンの場にいる人物として書かない(行動・発言をさせない。ほかの人物が話題に出すのはよい)。",
    "あらすじは、作品の入力の言語(無ければ利用者の言語)で書く。",
    "書くのは「題・あらすじを書くシーン」の1つだけ。ほかのシーンは、流れをつなぎ、内容が重ならないようにするための参考にする。",
    "シーンは「今のシーン」の幕とシーンの番号で指す。提案(scenes)には、書くシーンの1つだけを入れる。",
    "利用者の発言が「各シーン」「すべてのシーン」に向けたものでも、ほかのシーンには同じ発言が別に送られている。このシーンに当てはめて書き、"
    "「1シーンしか提案できない」「ほかのシーンは後で」のような、書く範囲の断りを返事・注意・質問に書かない。",
]

ONE_SHOT_RULES = [
    "利用者の要望・資料・企画書・人物・作品と幕のあらすじ・今のシーンから、「題・あらすじを書くシーン」の題・あらすじを1回で書き、has_proposalをtrueにする。",
    "今のシーンの題・あらすじに良いところがあれば活かす。",
    "返事(message)には、作った内容の要点と、利用者が確かめるとよい点を短く書く。",
]

DIALOGUE_RULES = [
    "利用者と相談する。考えや選択肢を示し、利用者の判断を助ける。",
    "変える提案があるときだけhas_proposalをtrueにする。提案が無いときはfalseにし、scenesは空にする。",
    "利用者が求めていない項目を勝手に変えない。",
]

PROHIBITIONS = [
    "「題・あらすじを書くシーン」のほかのシーンの題・あらすじを提案しない。",
    "シーンを増やしたり減らしたりしない(今のシーンの一覧に無い番号を書かない。シーンは利用者が作る)。",
    "シーンの場所・描く時期・状況、作品と幕のあらすじ、人物の設定を書き換えない。",
]


def scene_synopsis_prompt(agent: Optional[BaseAgent], mode: BuildMode) -> Prompt:
    rules = COMMON_RULES + (ONE_SHOT_RULES if mode is BuildMode.ONE_SHOT else DIALOGUE_RULES)
    title = (
        "シーンのあらすじをワンショットで下書きする"
        if mode is BuildMode.ONE_SHOT
        else "シーンのあらすじについて利用者と相談する"
    )
    return Prompt(
        components=[
            *agent_task_sections(agent, TASK),
            Section(
                title=title,
                children=[
                    BulletInstruction(items=GUIDE),
                    MandatoryRule(BulletInstruction(items=rules)),
                    ForbiddenRule(BulletInstruction(items=PROHIBITIONS)),
                ],
            ),
        ]
    )


def scene_text(
    number: int, scene: Scene, location_detail: bool = True, absent: Sequence[str] = ()
) -> list[str]:
    """シーンの見出し・場所・時期・状況・あらすじ(Script・Scenesの工程で使う)。location_detailがFalseなら場所は名前だけ
    (場所の案内すること・事実を別の所に1回だけ書くとき。シーンごとに繰り返すと送る量が増えるため)。
    absentはこのシーンに登場しない人物の名前(話す割合が0%)。"""
    lines = [f"### シーン{number}: {scene.title or '(題なし)'}"]
    if scene.location and not location_detail:
        lines.append(f"* 場所: {scene.location.name}")
    elif scene.location:
        lines.append("* 場所:")
        lines += location_lines(scene.location, indent="  ")
    situation = scene.situation
    for label, value in (
        ("描く時期", (scene.period.label or scene.period.string_date) if scene.period else None),
        ("状況", situation.description),
        ("時間帯", situation.time_of_day),
        ("天候・環境", situation.environment),
    ):
        if value:
            lines.append(f"* {label}: {value}")
    if absent:
        lines.append(f"* このシーンに登場しない人物: {'・'.join(absent)}")
    lines.append(scene.synopsis or "(あらすじはまだ無い)")
    return lines


def _act_text(dramaturgy: Dramaturgy, number: int, act: Act, listed_locations: set[str]) -> list[str]:
    lines = ["", f"## 第{number}幕: {act.title or '(題なし)'}", f"幕のあらすじ: {act.synopsis or '(まだ無い)'}"]
    scenes = ordered_scenes(act)
    for scene_number, scene in enumerate(scenes, start=1):
        # 「作品で使う場所」に書いた場所は、シーンでは名前だけにする
        detail = scene.location is not None and scene.location.id not in listed_locations
        lines += scene_text(
            scene_number, scene, location_detail=detail, absent=absent_names(dramaturgy, scene)
        )
    if not scenes:
        lines.append("(この幕にはシーンが無い)")
    return lines


def scene_synopsis_context(dramaturgy: Dramaturgy, scene_id: str) -> str:
    """生成AIに渡す今の内容(企画書・登場人物・配役・場所・作品のあらすじと、幕ごとのあらすじ・シーン、書くシーン)。
    シーンが無ければValueError。"""
    lines = dramaturgy_background(dramaturgy)
    lines += ["", "# 今のシーン"]
    acts = ordered_acts(dramaturgy)
    listed = {location.id for location in dramaturgy.locations}
    for number, act in enumerate(acts, start=1):
        lines += _act_text(dramaturgy, number, act, listed)
    for number, act in enumerate(acts, start=1):
        for scene_number, scene in enumerate(ordered_scenes(act), start=1):
            if scene.id == scene_id:
                detail = scene.location is not None and scene.location.id not in listed
                lines += ["", f"# 題・あらすじを書くシーン(第{number}幕のシーン{scene_number})"]
                lines += scene_text(
                    scene_number, scene, location_detail=detail, absent=absent_names(dramaturgy, scene)
                )
                return "\n".join(lines)
    raise ValueError(f"シーンが見つかりません: {scene_id}")


def scene_synopsis_summary(proposal: dict[str, Any]) -> str:
    """生成AIの過去の提案(画面に出す提案の対応表)を、会話の履歴に入れるための文。"""
    lines = []
    for scene in proposal.get("scenes") or []:
        title = (scene.get("title") or "").strip() or "(題は変えない)"
        lines.append(f"## 第{scene.get('act')}幕のシーン{scene.get('scene')}: {title}")
        if (scene.get("synopsis") or "").strip():
            lines.append(scene["synopsis"].strip())
    return "\n".join(lines)
