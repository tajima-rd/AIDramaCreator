# core/prompt/script_reconcile.py
"""
台本からの遡り修正(Tools > Reconcile from Script...。docs/architecture.md 11節)の、工程ごとのプロンプトと応答の形。

今の台本(台詞)を正として、上の工程を順に台本へ合わせる。応答の形・提案の部分YAMLは、AI Editorの各工程のもの
(core.prompt.ai_build)をそのまま使い、指示(この節のRECONCILE_RULES等)と渡す内容だけを遡り修正のものにする。
- 利用者(Producer)の意図は、原文のまま全工程に渡す(言い換えて伝えない)
- 下の工程で確定した内容と、そこから伝えられたこと(upstream_note)を正として扱う
- 工程: scenes(シーンのあらすじ。Scriptwriter)→ synopsis(幕・作品のあらすじ。Scriptwriter)→ check(上の工程に直す所があるか。Researcher)
  → casting(CastingDirector)→ characters・groups・relationships(Scriptwriter。プロジェクト全体のものなので提案だけ)
  → proposal(企画書の修正案。利用者が選んだときだけ)
"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.agent.base_agent import BaseAgent
from core.model.drama import Character, CharacterGroup, Dramaturgy, Relationship, Scene
from core.prompt.agent_instruction import agent_task_sections
from core.prompt.ai_build.casting import BILLING_LABELS, CastingReply, cast_text
from core.prompt.ai_build.characters import REPLIES as WORLD_REPLIES
from core.prompt.ai_build.characters import world_context
from core.prompt.ai_build.common import COMMON_RULES
from core.prompt.ai_build.proposal import ProposalReply, proposal_context
from core.prompt.ai_build.scene_synopsis import SceneSynopsisReply, scene_text
from core.prompt.ai_build.synopsis import (
    SynopsisReply,
    ordered_acts,
    ordered_scenes,
)

# 遡り修正のタスク(既定のエージェントに足した。無いエージェントでも、この指示だけで動く)
RECONCILE_TASK = "reconcile_with_script"  # Scriptwriter
RECONCILE_CASTING_TASK = "reconcile_casting"  # CastingDirector
CHECK_TASK = "check_consistency"  # Researcher

Area = Literal["casting", "characters", "groups", "relationships", "proposal"]
AREA_LABELS = {
    "casting": "配役",
    "characters": "人物",
    "groups": "人物のまとまり",
    "relationships": "人物関係",
    "proposal": "企画書",
}

UPSTREAM_NOTE = Field(
    description="この工程で変えたことを、上の工程(幕・作品のあらすじ、配役、人物、企画書)の担当者に伝える要約。変えなければ空文字"
)


class ReconcileScenesReply(SceneSynopsisReply):
    upstream_note: str = UPSTREAM_NOTE


class ReconcileSynopsisReply(SynopsisReply):
    upstream_note: str = UPSTREAM_NOTE


class AreaFinding(BaseModel):
    area: Area = Field(description="確かめた所。casting・characters・groups・relationships・proposalのどれか")
    needs_change: bool = Field(description="今の台本と食い違い、直すか記録する必要があればtrue")
    points: list[str] = Field(description="食い違いの具体的な内容(台本のどこと、何が食い違うか)。1つずつ。無ければ空")


class ReconcileCheckReply(BaseModel):
    message: str = Field(description="利用者への返事(確かめた結果の要点)")
    findings: list[AreaFinding] = Field(description="casting・characters・groups・relationships・proposalの5つすべてについて1つずつ")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意。無ければ空")


RECONCILE_RULES = [
    "利用者は台本(台詞)を手で直した。今の台本が正しい。台本は変えない(台本を直す提案もしない)。",
    "利用者(Producer)の意図が書かれていれば、それを最優先で汲む。",
    "下の工程で確定した内容と、そこから伝えられたことを正しいものとして扱う。",
    "今の台本と食い違う所だけを直す。食い違わない所は変えない(言い回しを整えるだけの書き換えもしない)。",
    "直す所が無ければhas_proposalをfalseにし、提案の欄は空にする。返事(message)には「台本と合っている」ことを短く書く。",
    "upstream_noteには、この工程で変えたことを上の工程の担当者に伝える要約を書く(変えなければ空文字)。",
]


def _section(agent: Optional[BaseAgent], task_codes: tuple[str, ...], title: str, guide: list[str], prohibitions: list[str]) -> Prompt:
    return Prompt(
        components=[
            *agent_task_sections(agent, *task_codes),
            Section(
                title=title,
                children=[
                    BulletInstruction(items=guide),
                    MandatoryRule(BulletInstruction(items=COMMON_RULES + RECONCILE_RULES)),
                    ForbiddenRule(BulletInstruction(items=prohibitions)),
                ],
            ),
        ]
    )


def scenes_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return _section(
        agent,
        ("write_synopsis", RECONCILE_TASK),
        "台本に合わせて、シーンのあらすじを直す",
        [
            "「対象のシーンの今の台詞」と、そのシーンの今の題・あらすじを比べる。",
            "台詞の内容(誰が何をし、何が起きるか)とあらすじが食い違うシーンだけ、題・あらすじを台詞に合わせて書き直す。",
            "あるシーンのやり取りが別のシーンへ移されていることがある。移した元と先のどちらのあらすじも、今の台詞に合わせる。",
            "シーンは「今のシーン」の幕とシーンの番号で指す。提案には、対象のシーンのうち変えるものだけを入れる。",
            "あらすじは、作品の入力の言語(無ければ利用者の言語)で書く。",
        ],
        [
            "対象のシーン以外のあらすじを変えない。",
            "シーンを増やしたり減らしたりしない。シーンの場所・描く時期・状況を変えない。",
        ],
    )


def synopsis_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return _section(
        agent,
        ("write_synopsis", RECONCILE_TASK),
        "シーンのあらすじに合わせて、幕と作品のあらすじを直す",
        [
            "シーンのあらすじは確定している。幕のあらすじ・作品全体のあらすじが、シーンの流れと食い違う所だけを直す。",
            "幕は「今の幕」の番号で指す。提案には、変える幕だけを入れる。作品全体のあらすじを変えないなら空文字にする。",
            "あらすじは、作品の入力の言語(無ければ利用者の言語)で書く。",
        ],
        ["シーンのあらすじ・人物の設定・企画書を変えない。幕を増やしたり減らしたりしない。"],
    )


def check_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return Prompt(
        components=[
            *agent_task_sections(agent, CHECK_TASK),
            Section(
                title="今の台本と、配役・人物・企画書が食い違っていないかを確かめる",
                children=[
                    BulletInstruction(
                        items=[
                            "シーン・幕・作品のあらすじは、今の台本に合わせて確定している。台詞の量と、シーンのあらすじを元に確かめる。",
                            "配役(casting): 台詞を話す人物と配役が合っているか、役の重さ(主役・脇役・端役)が台詞の量や物語での比重と合っているか。",
                            "人物(characters)・人物のまとまり(groups)・人物関係(relationships): 台本での人物の言動・関係・呼び方が、設定と食い違っていないか。",
                            "企画書(proposal): ログライン・企画意図・あらすじ・登場人物が、今の作品と食い違っていないか。",
                            "5つすべてについて、findingsに1つずつ書く。食い違いが無ければneeds_changeをfalseにし、pointsは空にする。",
                            "食い違いは、台本のどこ(第N幕のシーンM・人物の名前)と、何が食い違うかを具体的に書く。",
                        ]
                    ),
                    MandatoryRule(
                        BulletInstruction(
                            items=[
                                "返事(message)は利用者の言語で書く。",
                                "利用者(Producer)の意図が書かれていれば、それを踏まえて判断する(意図どおりの変更は、上の工程を直す必要がある)。",
                            ]
                        )
                    ),
                    ForbiddenRule(BulletInstruction(items=["作品の中身を書き換えない(確かめるだけ)。", "識別子(id・key)は書かない。"])),
                ],
            ),
        ]
    )


def casting_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return _section(
        agent,
        ("cast_character", RECONCILE_CASTING_TASK),
        "台本に合わせて、配役を直す",
        [
            "Researcherが示した食い違いを元に、配役の役の重さ・演じ方等を、今の台本に合わせて直す。",
            "台詞を話すのに配役が無い人物がいれば、配役を足す。",
            "提案には、追加する配役と変える配役だけを入れる。声は変えない(voice_id・voice_reasonは空文字。声はCastsタブで選ぶ)。",
        ],
        ["配役を削除しない(削除は利用者が行う)。人物の設定を変えない。"],
    )


def world_prompt(agent: Optional[BaseAgent], task_code: str) -> Prompt:
    label = {"create_character": "人物", "create_character_group": "人物のまとまり", "create_relationship": "人物関係"}[task_code]
    return _section(
        agent,
        (task_code, RECONCILE_TASK),
        f"台本に合わせて、{label}を直す案を出す",
        [
            f"{label}はプロジェクト全体のもので、ほかの作品も使う。今の台本と食い違う所だけを、ほかの作品を壊さない範囲で直す案を出す。",
            "Researcherが示した食い違いを元にする。",
            "既存の要素は名前で指す。提案には、追加する要素と変える要素だけを入れる。",
        ],
        ["名前を変えない。削除しない。"],
    )


def proposal_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return _section(
        agent,
        ("draft_proposal", RECONCILE_TASK),
        "今の作品に合わせて、企画書を直す案を出す",
        [
            "利用者は、企画書を今の作品に合わせて直すことを選んだ。Researcherが示した食い違いの所だけを直す。",
            "proposalには、直した後の企画書の全体(変えない項目は今の値のまま)を入れる。",
        ],
        ["企画書の題を変えない(利用者が求めた場合を除く)。"],
    )


# ---------------------------------------------------------------------------
# 渡す内容
# ---------------------------------------------------------------------------


def request_header(intent: str, notes: list[str], points: list[str]) -> list[str]:
    """利用者の意図(原文)・下の工程から伝えられたこと・Researcherが示した食い違い。"""
    lines = ["# 利用者(Producer)の意図(原文)", intent.strip() or "(書かれていない)"]
    notes = [n.strip() for n in notes if n.strip()]
    if notes:
        lines += ["", "# 下の工程で変えたこと(確定済み)", *[f"* {n}" for n in notes]]
    points = [p.strip() for p in points if p.strip()]
    if points:
        lines += ["", "# Researcherが示した食い違い", *[f"* {p}" for p in points]]
    return lines + [""]


def scene_lines(scene: Scene) -> list[str]:
    return [f"{line.cast.character.name}: {line.text}" for line in sorted(scene.script.lines, key=lambda line: line.order)]


def scene_entries(dramaturgy: Dramaturgy) -> list[tuple[int, int, Scene]]:
    """(幕の番号, シーンの番号, シーン)の並び(どちらも1から)。"""
    return [
        (act_number, scene_number, scene)
        for act_number, act in enumerate(ordered_acts(dramaturgy), start=1)
        for scene_number, scene in enumerate(ordered_scenes(act), start=1)
    ]


def _work_header(dramaturgy: Dramaturgy) -> list[str]:
    lines = [f"# 作品: {dramaturgy.title}"]
    if dramaturgy.input_language:
        lines.append(f"(作品の入力の言語: {dramaturgy.input_language})")
    names = [c.name for c in dramaturgy.characters]
    lines += ["", "## 登場人物", ", ".join(names) if names else "(まだいない)"]
    lines += ["", "## 作品全体のあらすじ", dramaturgy.synopsis or "(まだ無い)"]
    return lines


def story_outline(dramaturgy: Dramaturgy) -> list[str]:
    """幕のあらすじと、シーンの題・場所の名前・あらすじ(場所の説明・台詞は入れない)。"""
    lines = ["# 幕とシーンのあらすじ"]
    for act_number, act in enumerate(ordered_acts(dramaturgy), start=1):
        lines += ["", f"## 第{act_number}幕: {act.title or '(題なし)'}", act.synopsis or "(あらすじはまだ無い)"]
        for scene_number, scene in enumerate(ordered_scenes(act), start=1):
            place = f" / {scene.location.name}" if scene.location else ""
            lines.append(f"* シーン{scene_number}: {scene.title or '(題なし)'}{place} / {scene.synopsis or '(あらすじはまだ無い)'}")
    return lines


def scenes_context(dramaturgy: Dramaturgy, scene_ids: list[str]) -> str:
    """対象のシーン(ふつうは1つ。1シーンずつ送る)の設定・今の台詞と、前後のシーン・その幕のあらすじだけ(送る量を抑える。
    全シーンの設定・台詞を1回で送ると、1分あたりの入力トークン数の上限と応答の長さの上限にかかるため)。"""
    entries = scene_entries(dramaturgy)
    acts = ordered_acts(dramaturgy)
    lines = _work_header(dramaturgy)
    for index, (act_number, scene_number, scene) in enumerate(entries):
        if scene.id not in scene_ids:
            continue
        act = acts[act_number - 1]
        lines += ["", f"# 第{act_number}幕: {act.title or '(題なし)'}", f"幕のあらすじ: {act.synopsis or '(まだ無い)'}"]
        for label, neighbor in (("前のシーン", entries[index - 1] if index > 0 else None),
                                ("次のシーン", entries[index + 1] if index + 1 < len(entries) else None)):  # fmt: skip
            if neighbor:
                n_act, n_scene, other = neighbor
                lines.append(f"* {label}(第{n_act}幕のシーン{n_scene}): {other.title or '(題なし)'} / {other.synopsis or '(あらすじはまだ無い)'}")
        lines += ["", f"# 対象のシーン(第{act_number}幕のシーン{scene_number})", *scene_text(scene_number, scene)]
        lines += ["", f"## 第{act_number}幕のシーン{scene_number}の今の台詞(正しい)", *(scene_lines(scene) or ["(台詞はまだ無い)"])]
    return "\n".join(lines)


def synopsis_reconcile_context(dramaturgy: Dramaturgy) -> str:
    return "\n".join([*_work_header(dramaturgy), "", *story_outline(dramaturgy)])


def speaker_stats(dramaturgy: Dramaturgy) -> list[str]:
    """配役ごとの台詞の量と、話すシーン(台本から数える)。"""
    lines = ["# 配役と台詞の量(今の台本から数えたもの)"]
    for cast in dramaturgy.casts:
        counts: list[str] = []
        total_lines = 0
        total_chars = 0
        for act_number, scene_number, scene in scene_entries(dramaturgy):
            spoken = [line for line in scene.script.lines if line.cast is cast or line.cast.id == cast.id]
            if spoken:
                counts.append(f"第{act_number}幕のシーン{scene_number}({len(spoken)}行)")
                total_lines += len(spoken)
                total_chars += sum(len("".join(line.text.split())) for line in spoken)
        billing = BILLING_LABELS.get(getattr(cast.billing, "value", cast.billing) or "", "役の重さは未定")
        lines.append(
            f"* {cast.character.name}({billing}): {total_lines}行・{total_chars}字"
            + (f" / {', '.join(counts)}" if counts else " / 台詞なし")
        )
    return lines or ["(配役が無い)"]


def check_context(
    dramaturgy: Dramaturgy,
    characters: list[Character],
    character_groups: list[CharacterGroup],
    relationships: list[Relationship],
) -> str:
    """企画書・人物系(world_context。企画書と人物の設定は1回だけ)・作品と幕とシーンのあらすじ・台詞の量。"""
    world = world_context(dramaturgy, characters, character_groups, relationships)
    return "\n".join([world, "", *_work_header(dramaturgy), "", *story_outline(dramaturgy), "", *speaker_stats(dramaturgy)])


def world_reconcile_context(
    dramaturgy: Dramaturgy,
    characters: list[Character],
    character_groups: list[CharacterGroup],
    relationships: list[Relationship],
) -> str:
    return check_context(dramaturgy, characters, character_groups, relationships)


def casting_reconcile_context(dramaturgy: Dramaturgy) -> str:
    """配役(声の一覧は送らない。遡り修正では声を変えない)・あらすじ・台詞の量。"""
    lines = ["# 今の配役", *[cast_text(cast) for cast in dramaturgy.casts]] if dramaturgy.casts else ["# 今の配役", "(まだ無い)"]
    return "\n".join([*lines, "", *_work_header(dramaturgy), "", *story_outline(dramaturgy), "", *speaker_stats(dramaturgy)])


def proposal_reconcile_context(dramaturgy: Dramaturgy) -> str:
    return "\n".join(
        [proposal_context(dramaturgy.proposal, dramaturgy.input_language), "", *_work_header(dramaturgy), "", *story_outline(dramaturgy)]
    )


__all__ = [
    "AREA_LABELS",
    "CastingReply",
    "ProposalReply",
    "ReconcileCheckReply",
    "ReconcileScenesReply",
    "ReconcileSynopsisReply",
    "WORLD_REPLIES",
]
