# core/service/api/production_report.py
"""
制作報告書(第1報・第2報…。処理はcore.service.process.edit.production_report_editor、章の文章を生成AIに書かせるのは
core.service.process.genai.report_writer)と、基本情報の固定項目の公開API。出力はMarkdownとPDF(発行の前は下書き)。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、報告書が無ければKeyError、入力・状態の誤りはValueError。
生成AIの呼び出しの失敗はそのほかの例外。
"""

from core.infra.io import production_report_writer as writer
from core.infra.store import production_report_store
from core.infra.store.project_file_store import read_project
from core.infra.store.project_registry_store import resolve_layout
from core.schema import (
    ProductionReportCreateRequest,
    ProductionReportDeleteResult,
    ProductionReportGenerateRequest,
    ProductionReportGenerateResult,
    ProductionReportInfo,
    ProductionReportListResult,
    ProductionReportSectionInfo,
    ProductionReportSummary,
    ProductionReportUpdateRequest,
    ReportProfileInfo,
    ReportProfileUpdateRequest,
)
from core.schema.formats.production_report import STAGES, ProductionReport
from core.service.process.edit import production_report_editor as editor
from core.service.process.genai import report_writer


def _info(layout, report: ProductionReport) -> ProductionReportInfo:
    profile = editor.report_profile(layout, report)
    blocks = writer.report_blocks(report, profile)
    basic_end = next(i for i, b in enumerate(blocks) if b[0] == "h2" and not b[1].startswith("1."))
    return ProductionReportInfo(
        number=report.number,
        stage=report.stage,
        stage_label=STAGES.get(report.stage, report.stage),
        final=report.final,
        status=report.status,
        report_date=report.report_date,
        created_at=report.created_at,
        updated_at=report.updated_at,
        issued_at=report.issued_at,
        collected_at=report.facts.get("collected_at", ""),
        basic_markdown=writer.to_markdown(blocks[2:basic_end]),
        sections=[
            ProductionReportSectionInfo(
                key=s.key,
                title=writer.section_title(s.key, report),
                source=s.source,
                text=s.text,
                facts_markdown=writer.to_markdown(writer.fact_blocks(s.key, report)),
            )
            for s in report.sections
        ],
        consultation=report.consultation,
        facts=report.facts,
    )


def list_reports(project_id: str, dramaturgy_id: str) -> ProductionReportListResult:
    reports = editor.list_reports(resolve_layout(project_id), dramaturgy_id)
    return ProductionReportListResult(
        reports=[
            ProductionReportSummary(
                number=r.number, stage=r.stage, stage_label=STAGES.get(r.stage, r.stage), status=r.status,
                report_date=r.report_date, created_at=r.created_at, issued_at=r.issued_at,
            )  # fmt: skip
            for r in reports
        ],
        stages=STAGES,
    )


def get_report(project_id: str, dramaturgy_id: str, number: int) -> ProductionReportInfo:
    layout = resolve_layout(project_id)
    return _info(layout, editor.get_report(layout, dramaturgy_id, number))


def create_report(project_id: str, request: ProductionReportCreateRequest) -> ProductionReportInfo:
    layout = resolve_layout(project_id)
    return _info(layout, editor.create_report(layout, request.dramaturgy_id, request.stage))


def update_report(project_id: str, number: int, request: ProductionReportUpdateRequest) -> ProductionReportInfo:
    layout = resolve_layout(project_id)
    sections = [s.model_dump() for s in request.sections] if request.sections is not None else None
    report = editor.update_report(
        layout, request.dramaturgy_id, number, request.stage, request.report_date, sections, request.consultation
    )
    return _info(layout, report)


def refresh_report(project_id: str, dramaturgy_id: str, number: int) -> ProductionReportInfo:
    layout = resolve_layout(project_id)
    return _info(layout, editor.refresh_report(layout, dramaturgy_id, number))


def issue_report(project_id: str, dramaturgy_id: str, number: int) -> ProductionReportInfo:
    layout = resolve_layout(project_id)
    return _info(layout, editor.issue_report(layout, dramaturgy_id, number))


def delete_report(project_id: str, dramaturgy_id: str, number: int) -> ProductionReportDeleteResult:
    editor.delete_report(resolve_layout(project_id), dramaturgy_id, number)
    return ProductionReportDeleteResult(deleted=number)


def generate_sections(project_id: str, number: int, request: ProductionReportGenerateRequest) -> ProductionReportGenerateResult:
    layout = resolve_layout(project_id)
    outcome = report_writer.write_sections(read_project(layout.root_dir), request.dramaturgy_id, number, request.sections)
    return ProductionReportGenerateResult(report=_info(layout, outcome.report), warnings=outcome.warnings)


def _blocks(project_id: str, dramaturgy_id: str, number: int) -> tuple[ProductionReport, list]:
    layout = resolve_layout(project_id)
    report = editor.get_report(layout, dramaturgy_id, number)
    return report, writer.report_blocks(report, editor.report_profile(layout, report))


def export_markdown(project_id: str, dramaturgy_id: str, number: int) -> str:
    return writer.to_markdown(_blocks(project_id, dramaturgy_id, number)[1])


def export_pdf(project_id: str, dramaturgy_id: str, number: int) -> bytes:
    report, blocks = _blocks(project_id, dramaturgy_id, number)
    return writer.to_pdf(blocks, writer.report_title(report), draft=report.status == "draft")


def get_profile(project_id: str, dramaturgy_id: str) -> ReportProfileInfo:
    profile = production_report_store.read_profile(resolve_layout(project_id), dramaturgy_id)
    return ReportProfileInfo(**profile.model_dump(include=set(editor.PROFILE_FIELDS)))


def update_profile(project_id: str, request: ReportProfileUpdateRequest) -> ReportProfileInfo:
    values = request.model_dump(include=set(editor.PROFILE_FIELDS), exclude_none=True)
    profile = editor.update_profile(resolve_layout(project_id), request.dramaturgy_id, values)
    return ReportProfileInfo(**profile.model_dump(include=set(editor.PROFILE_FIELDS)))
