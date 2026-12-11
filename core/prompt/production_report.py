# core/prompt/production_report.py
"""
制作報告書(docs/architecture.md 12節)の章の文章を、生成AIに書かせる指示と応答の形。担当はResearcher(作品を書き換えない)、タスクはwrite_report。

利用者が「生成AIに書かせる」を選んだ章だけを、1回の送信でまとめて書かせる。材料はシステムが集めた事実(表・一覧をMarkdownにしたもの)だけ。
文体などの好みは、ResearcherのAgentsタブの規則で変えられる。
"""

from typing import Literal, Optional

from pydantic import BaseModel, Field

from core.genai.prompt import BulletInstruction, ForbiddenRule, MandatoryRule, Prompt, Section
from core.model.agent.base_agent import BaseAgent
from core.prompt.agent_instruction import agent_task_sections

TASK = "write_report"

SectionKey = Literal["overview", "progress", "consistency", "diff"]
SECTION_GUIDES = {
    "overview": "案件概要: 案件の目的(企画意図)・対象・作品の内容と規模(構成・分量・登場人物)を要約する。",
    "progress": "業務進捗状況: 報告の段階で、各工程がどこまで進み、何が残っているかを書く。",
    "results": "制作工程の実施実績: 実施した工程と、その経過(版の確定・主な変更)を、時系列に沿って書く。",
    "consistency": "企画書との整合性: 企画書(基準)と今の作品が一致している点と、違う点、その理由(変更の記録の理由)を書く。違いが無ければそう書く。",
    "diff": "前回の報告書からの差分: 前回の報告から進んだ工程と、変わった点を書く。初回の報告なら、そのことを1文で書く。",
}


class SectionText(BaseModel):
    key: SectionKey = Field(description="章の識別子(overview・progress・consistency・diffのどれか。求められた章だけ)")
    text: str = Field(description="章の文章。段落は空行で区切る。見出し・箇条書き・Markdownの記号は使わない")


class ReportReply(BaseModel):
    sections: list[SectionText] = Field(description="求められた章ごとに1つ")
    warnings: list[str] = Field(description="材料が足りない等、利用者が確かめるとよい注意。無ければ空")


def report_prompt(agent: Optional[BaseAgent]) -> Prompt:
    return Prompt(
        components=[
            *agent_task_sections(agent, TASK),
            Section(
                title="制作報告書の章の文章を書く",
                children=[
                    BulletInstruction(
                        items=[
                            "発注者(行政)に提出する制作報告書の、求められた章の文章を書く。",
                            "材料は「集めた事実」だけ。表や一覧の内容を、読み手が要点をつかめる文章にまとめる(表を文章で全部くり返さない)。",
                            "数値・日付・名前は事実のとおりに書く。",
                            "1つの章は200〜500字程度。簡潔な報告書の文体(である調)で書く。",
                        ]
                    ),
                    MandatoryRule(BulletInstruction(items=["求められた章だけを、sectionsに1つずつ入れる。", "材料に無いことは書かず、足りなければwarningsに書く。"])),
                    ForbiddenRule(BulletInstruction(items=["事実に無いことを推測で書かない。誇張・宣伝の言い回しをしない。", "識別子(id・key)を書かない。"])),
                ],
            ),
        ]
    )


def report_request(header: list[str], sections: list[tuple[str, str, str]]) -> str:
    """header=報告書の基本(第N報・段階)、sections=(章の識別子, 章の名前, 集めた事実のMarkdown)。"""
    lines = ["# 報告書", *header, "", "# 書く章"]
    for key, title, facts in sections:
        guide = SECTION_GUIDES["results" if title == "制作工程の実施実績" else key]
        lines += ["", f"## {key}: {title}", f"(書くこと: {guide})", "", "### 集めた事実", facts.strip() or "(無し)"]
    return "\n".join(lines)
