# core/service/process/genai/report_writer.py
"""
制作報告書の章の文章を、生成AI(Researcherのwrite_report)に書かせる(docs/architecture.md 12節)。
利用者が選んだ章だけを1回の送信でまとめて書かせ、書けた文章を報告書の下書きに入れる(書き手をaiにする)。
"""

from typing import Optional

from core.genai import Message, TextConfig
from core.infra.io.production_report_writer import fact_blocks, section_title, to_markdown
from core.project.project import Project
from core.prompt import production_report as prompts
from core.schema.formats.production_report import SECTION_KEYS, STAGES, ProductionReport
from core.service.process.edit import drama_draft_editor, production_report_editor
from core.service.process.genai.ai_builder import MAX_OUTPUT_TOKENS, role_agent
from core.service.process.genai.generator_builder import build_task_text_generator
from core.service.process.genai.usage_recorder import recorded_usage


class WriteOutcome:
    def __init__(self, report: ProductionReport, warnings: list[str]):
        self.report = report
        self.warnings = warnings


def write_sections(project: Project, dramaturgy_id: str, number: int, keys: list[str]) -> WriteOutcome:
    layout = project.layout
    report = production_report_editor.get_report(layout, dramaturgy_id, number)
    if report.status != "draft":
        raise ValueError(f"第{number}報は発行済みなので、直せません。")
    keys = [k for k in SECTION_KEYS if k in keys]
    if not keys:
        raise ValueError("生成AIに書かせる章を選んでください。")
    model = drama_draft_editor.load_model(layout.project_db_path)
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError("作品が確定した版にありません。先にSave Versionで確定してください。")
    agent = role_agent(project, dramaturgy, "researcher")
    header = [f"* 第{report.number}報 / 段階: {STAGES.get(report.stage, report.stage)}" + ("(最終報告)" if report.final else ""),
              f"* 作品: {report.facts.get('overview', {}).get('title', '')} / 報告日: {report.report_date}"]  # fmt: skip
    sections = [(k, section_title(k, report), to_markdown(fact_blocks(k, report))) for k in keys]
    generator = build_task_text_generator(project, prompts.TASK, TextConfig(max_output_tokens=MAX_OUTPUT_TOKENS))
    with recorded_usage(layout.project_db_path, dramaturgy_id, prompts.TASK):
        reply = generator.generate_structured(
            [Message(role="user", text=prompts.report_request(header, sections))],
            prompts.ReportReply,
            system_instruction=prompts.report_prompt(agent),
        )
    texts: dict[str, str] = {s.key: s.text.strip() for s in reply.sections if s.key in keys and s.text.strip()}
    warnings = [w for w in reply.warnings if w.strip()]
    missing = [section_title(k, report) for k in keys if k not in texts]
    if missing:
        warnings.append(f"書けなかった章があります: {'、'.join(missing)}")
    updated: Optional[ProductionReport] = (
        production_report_editor.set_section_texts(layout, dramaturgy_id, number, texts) if texts else report
    )
    return WriteOutcome(updated, warnings)
