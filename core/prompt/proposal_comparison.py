# core/prompt/proposal_comparison.py
"""
企画書と今の作品の比較(Report EditorのChange LogのCompare with Proposal...。docs/architecture.md 12節)のプロンプトと応答の形。
担当はResearcher(作品を書き換えない)、タスクはcheck_consistency。

- 段階: scene(1シーンずつ)→ work(作品のあらすじ)→ act(1幕ずつ)→ characters(登場人物)→ summary(それまでの結果の整理)
- 各段階には、その段階で比べる内容と、企画書の関係する項目だけを渡す(ほかの段階の内容は付けない)
- 各段階は作品の一部しか見ないので「企画にあるが作品に無い」(missing)を判断しない。代わりに、企画書の内容のうちそこで描かれているもの
  (covered)を返させ、summaryがすべての段階のcoveredを合わせて判断する
- summaryには作品の中身を送らず、各段階の結果だけを渡す。変えた理由は推測させない(利用者が書く)
"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.agent.base_agent import BaseAgent
from core.model.drama import Act, CharacterGroup, Dramaturgy, Relationship, Scene
from core.model.drama.proposal import Proposal
from core.prompt.agent_instruction import agent_task_sections
from core.prompt.ai_build.casting import cast_text
from core.prompt.ai_build.characters import world_settings
from core.prompt.character_import import proposal_text
from core.prompt.script_reconcile import scene_lines

TASK = "check_consistency"


class _DifferenceBase(BaseModel):
    title: str = Field(description="違いの短い見出し(30字程度)")
    proposal_text: str = Field(description="企画書ではどうなっているか(1〜2文)。企画書に無ければ空文字")
    work_text: str = Field(description="今の作品ではどうなっているか(1〜2文)。作品に無ければ空文字")


class StageDifference(_DifferenceBase):
    """段階の違い。すべての段階の分をサマリに渡すので、短く書かせる。"""

    title: str = Field(description="違いの短い見出し(20字程度)")
    proposal_text: str = Field(description="企画書ではどうなっているか(60字以内の1文)。企画書に無ければ空文字")
    work_text: str = Field(description="今の作品ではどうなっているか(60字以内の1文)")
    kind: Literal["differs", "added"] = Field(description="differs=企画書の内容と違う、added=企画書に無いものが作品で加わった")


class StageReply(BaseModel):
    message: str = Field(description="比べた結果の要点(1文)")
    covered: list[str] = Field(
        description="企画書の内容(出来事・人物・主題)のうち、渡した部分に描かれているもの(形が違っていてもよい)。1つ20字以内、多くて3つ。無ければ空"
    )
    differences: list[StageDifference] = Field(description="企画書との違い。1つずつ、大事なものから多くて3つ。無ければ空")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意。無ければ空")


class SummaryDifference(_DifferenceBase):
    kind: Literal["differs", "missing", "added"] = Field(
        description="differs=企画書の内容と違う、missing=企画書にあるが作品に無い、added=企画書に無いものが作品で加わった"
    )
    places: list[str] = Field(description="該当箇所。渡した段階の見出し(「第1幕のシーン2 題」等)をそのまま書く。missingなら空")


class SummaryReply(BaseModel):
    message: str = Field(description="企画書と今の作品の違いの全体のまとめ(3〜5文)")
    differences: list[SummaryDifference] = Field(description="整理した違い。大事なものから順に。無ければ空")
    warnings: list[str] = Field(description="利用者が確かめるとよい注意。無ければ空")


STAGE_GUIDES = {
    "scene": [
        "企画書と、1つのシーン(あらすじ。台詞があれば台詞も)を比べる。",
        "出来事・人物の言動・関係が企画書と違う所と、企画書に無い大きな要素が加わった所を挙げる。",
    ],
    "work": [
        "企画書と、作品の題・作品全体のあらすじを比べる。",
        "筋の運び・結末・主題・舞台が企画書と違う所と、企画書に無い大きな要素が加わった所を挙げる。",
    ],
    "act": ["企画書と、1つの幕のあらすじを比べる。", "筋の運び・主題が企画書と違う所と、企画書に無い大きな要素が加わった所を挙げる。"],
    "characters": [
        "企画書の登場人物と、今の作品の登場人物の設定・人物関係・配役を比べる。筋(あらすじ)の違いは挙げない。",
        "人物の役割・人物像・関係・役の重さの違いと、作品で加わった人物を挙げる。名前だけが変わった同じ人物はdiffersの1件にする。",
        "coveredには、今の作品にいる企画書の登場人物の名前を書く。",
    ],
}

COMMON_PROHIBITIONS = [
    "企画書に書いていないことを作品で詳しくしただけのものを、違いとして挙げない。言い回しの違いも挙げない。",
    "変えた理由を推測で書かない(理由は利用者が書く)。良し悪しの評価や、直し方の提案をしない。",
    "識別子(id・key)を書かない。",
]


def _prompt(agent: Optional[BaseAgent], title: str, guide: list[str], rules: list[str], prohibitions: list[str]) -> Prompt:
    return Prompt(
        components=[
            *agent_task_sections(agent, TASK),
            Section(
                title=title,
                children=[
                    BulletInstruction(items=guide),
                    MandatoryRule(BulletInstruction(items=[*rules, "企画書の言語(無ければ利用者の言語)で書く。"])),
                    ForbiddenRule(BulletInstruction(items=[*prohibitions, *COMMON_PROHIBITIONS])),
                ],
            ),
        ]
    )


def stage_prompt(agent: Optional[BaseAgent], kind: str) -> Prompt:
    return _prompt(
        agent,
        "企画書と今の作品の一部を比べ、企画からの違いを挙げる",
        STAGE_GUIDES[kind],
        [
            "1つの違いは1件にする。企画書と作品のそれぞれに書かれている事実だけを書く。",
            "違いが無ければdifferencesを空にする。coveredは違いの有無にかかわらず書く。",
        ],
        ["渡したのは作品の一部だけで、ほかの部分は見えない。企画書の内容がここに無いことを、違いとして挙げない。"],
    )


def summary_prompt(agent: Optional[BaseAgent], all_scenes: bool) -> Prompt:
    missing = (
        "企画書の主な内容のうち、どの段階の「描かれている企画書の内容」にも違いにも出てこないものを、missingとして挙げる。"
        if all_scenes
        else "一部のシーンを比べていないので、missingは挙げない。"
    )
    return _prompt(
        agent,
        "段階ごとの比較の結果を整理し、企画からの違いをまとめる",
        [
            "企画書と作品を段階(シーン・作品・幕・登場人物)ごとに比べた結果を渡す。これを整理して、企画からの違いの一覧にする。",
            "複数の段階に出てくる同じ違いは1件にまとめ、placesに該当箇所をすべて入れる。段階の間で食い違うときは、シーンの結果を優先する。",
            missing,
            "違いは、企画からの変更の記録として制作報告書に載る。発注者に説明する価値のある違いだけを残し、細部の違いは省くかまとめる。",
        ],
        ["渡した結果と企画書に書かれていることだけを使う。", "「記録済みの変更」と同じ違いは挙げない。"],
        [],
    )


# ---------------------------------------------------------------------------
# 渡す内容
# ---------------------------------------------------------------------------


def _proposal_part(proposal: Proposal, *names: str) -> str:
    """企画書のうち、その段階で比べる項目だけ。"""
    return proposal_text(Proposal(**{name: getattr(proposal, name) for name in names}))


def _synopsis(text: Optional[str]) -> str:
    return (text or "").strip() or "(あらすじはまだ無い)"


def scene_context(proposal: Proposal, label: str, scene: Scene, with_script: bool) -> str:
    lines = [_proposal_part(proposal, "logline", "intent", "synopsis", "characters")]
    lines += ["", f"# 今の作品のシーン({label})", "", "## あらすじ", _synopsis(scene.synopsis)]
    if with_script:
        lines += ["", "## 台詞", *scene_lines(scene)]
    return "\n".join(lines)


def work_context(proposal: Proposal, dramaturgy: Dramaturgy) -> str:
    """作品の題と、作品全体のあらすじだけ(幕・シーンのあらすじは別の段階)。"""
    part = _proposal_part(proposal, "title", "catchphrase", "logline", "intent", "target_area", "synopsis")
    return "\n".join([part, "", f"# 今の作品: {dramaturgy.title}", "", "## 作品全体のあらすじ", _synopsis(dramaturgy.synopsis)])


def act_context(proposal: Proposal, label: str, act: Act) -> str:
    part = _proposal_part(proposal, "logline", "intent", "synopsis")
    return "\n".join([part, "", f"# 今の作品の幕({label})", "", "## 幕のあらすじ", _synopsis(act.synopsis)])


def characters_context(
    proposal: Proposal, dramaturgy: Dramaturgy, character_groups: list[CharacterGroup], relationships: list[Relationship]
) -> str:
    """作品の登場人物の設定と、登場人物どうしの関係・まとまりだけ(プロジェクトのほかの人物は送らない)。"""
    members = list(dramaturgy.characters)
    ids = {c.id for c in members}
    groups = [g for g in character_groups if any(m.id in ids for m in g.members)]
    relations = [r for r in relationships if r.source.id in ids and r.target.id in ids]
    return "\n".join(
        [
            _proposal_part(proposal, "logline", "synopsis", "characters"),
            *world_settings(dramaturgy, members, groups, relations),
            "",
            "# 配役",
            *([cast_text(c) for c in dramaturgy.casts] or ["(まだ無い)"]),
        ]
    )


class StageResult:
    """サマリに渡す、1つの段階の結果。differencesは(種類, 見出し, 今の作品では)。企画書の側の文は、企画書そのものを渡すので入れない。"""

    def __init__(self, label: str, covered: list[str], differences: list[tuple[str, str, str]]):
        self.label: str = label
        self.covered: list[str] = covered
        self.differences: list[tuple[str, str, str]] = differences


def summary_context(proposal: Proposal, recorded: list[str], results: list[StageResult]) -> str:
    """企画書と、各段階の結果だけ(作品のあらすじ・台詞は送らない)。"""
    lines = [proposal_text(proposal)]
    if recorded:
        lines += ["", "# 記録済みの変更", *[f"* {t}" for t in recorded]]
    lines += ["", "# 段階ごとの比較の結果"]
    for result in results:
        lines += ["", f"## {result.label}", f"描かれている企画書の内容: {'、'.join(result.covered) or '(無し)'}"]
        lines += [
            f"* ({kind}) {title}: {after}" for kind, title, after in result.differences
        ] or ["(違いは無い)"]
    return "\n".join(lines)
