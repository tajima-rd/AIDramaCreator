# core/service/process/edit/production_report_editor.py
"""
制作報告書(docs/architecture.md 12節)の作成・事実の集め直し・文章の保存・発行・削除と、基本情報の固定項目の保存。

- 事実は**確定した正本**(最新の版)から集める(未確定の下書きの変更は入れない。入っていることを示すだけ)
- 企画書との整合性の基準は、企画書の入った最初の確定版の企画書
- 前回からの差分は、直前の発行済みの報告書の事実と比べる
- 発行(issue)した報告書は直さない(下書きだけを直せる)。下書きは1つだけ(番号の飛びを作らないため)
"""

import re
from datetime import date, datetime
from typing import Any, Optional

from core.infra.io.model_definition_reader import load_documents
from core.infra.store import change_log_store, production_report_store, recording_store
from core.infra.store.project_file_store import read_project
from core.model.agent.actor import Actor
from core.model.drama import Dramaturgy
from core.model.drama.script_element import Dialogue
from core.project.project import ProjectLayout
from core.schema.formats.production_report import (
    SECTION_KEYS,
    STAGES,
    ProductionReport,
    ReportProfile,
    ReportSection,
)
from core.service.process.edit import drama_draft_editor
from core.service.process.production.scene_recorder import recording_languages

CHARS_PER_MINUTE = 350  # 台本のPDF・画面の文字数の目安と同じ
PROPOSAL_FIELDS = [
    ("title", "題"),
    ("catchphrase", "キャッチコピー"),
    ("logline", "ログライン"),
    ("intent", "企画意図"),
    ("target_area", "対象地域"),
    ("synopsis", "あらすじ"),
]
PROFILE_FIELDS = ("business_name", "client", "contractor", "contract_period", "person_in_charge")


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _length(text: str) -> int:
    return len(re.sub(r"\s", "", text or ""))


def _ordered_scenes(dramaturgy: Dramaturgy) -> list:
    return [s for a in sorted(dramaturgy.acts, key=lambda a: a.order) for s in sorted(a.scenes, key=lambda s: s.order)]


# ---------------------------------------------------------------------------
# 事実を集める
# ---------------------------------------------------------------------------


def _dramaturgy(model, dramaturgy_id: str) -> Dramaturgy:
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError("作品が確定した版にありません。先にSave Versionで確定してください。")
    return dramaturgy


def _proposal_dict(proposal: Any) -> dict[str, Any]:
    """企画書(モデルの企画書か、版の写しの対応表)を、項目→値と登場人物の名前の対応表にする。"""
    get = proposal.get if isinstance(proposal, dict) else (lambda k, d=None: getattr(proposal, k, d))
    characters = get("characters") or []
    names = [(c.get("name") if isinstance(c, dict) else c.name) or "" for c in characters]
    return {**{key: (get(key) or "").strip() for key, _ in PROPOSAL_FIELDS}, "characters": [n for n in names if n]}


def baseline_proposal(db_path: str, dramaturgy_id: str) -> tuple[Optional[int], Optional[str], Optional[dict[str, Any]]]:
    """企画書の入った最初の確定版(版の番号・確定した日時・版の写しのままの企画書)。無ければすべてNone。"""
    for version in drama_draft_editor.list_versions(db_path):
        documents = load_documents(drama_draft_editor.version_yaml(db_path, version.version))
        content = documents[0] if documents else {}
        spec = next((d for d in content.get("dramaturgies", []) if d.get("id") == dramaturgy_id), None)
        raw = (spec or {}).get("proposal") or {}
        proposal = _proposal_dict(raw)
        if any(proposal[key] for key, _ in PROPOSAL_FIELDS) or proposal["characters"]:
            return version.version, version.created_at, raw
    return None, None, None


def _progress(layout: ProjectLayout, dramaturgy: Dramaturgy) -> dict[str, Any]:
    scenes = _ordered_scenes(dramaturgy)
    total = len(scenes)
    proposal = _proposal_dict(dramaturgy.proposal)
    with_lines = [s for s in scenes if s.script.lines]

    def directed(scene) -> bool:
        lines = {d.line_id for d in scene.elements if isinstance(d, Dialogue)}
        return bool(scene.script.lines) and all(line.id in lines for line in scene.script.lines)

    items = [
        {"label": "企画書(項目)", "done": sum(1 for k, _ in PROPOSAL_FIELDS if proposal[k]), "total": len(PROPOSAL_FIELDS)},
        {"label": "登場人物", "done": len(dramaturgy.characters), "total": None},
        {"label": "配役", "done": len(dramaturgy.casts), "total": None},
        {"label": "シーンのあらすじ", "done": sum(1 for s in scenes if (s.synopsis or "").strip()), "total": total},
        {"label": "台本", "done": len(with_lines), "total": total},
        {"label": "演出", "done": sum(1 for s in scenes if directed(s)), "total": total},
    ]
    translated = sorted(
        {t.language for s in scenes for e in s.elements if isinstance(e, Dialogue) for t in e.translations}
        - {dramaturgy.input_language}
    )
    for language in translated:
        done = sum(
            1 for s in with_lines
            if all(any(t.language == language and t.text.strip() for t in e.translations)
                   for e in s.elements if isinstance(e, Dialogue))
            and any(isinstance(e, Dialogue) for e in s.elements)
        )  # fmt: skip
        items.append({"label": f"翻訳({language})", "done": done, "total": total})
    for language in recording_languages(dramaturgy):
        done = sum(1 for s in scenes if recording_store.find_recording(layout, dramaturgy.id, language.code, s.id))
        items.append({"label": f"録音({language.code})", "done": done, "total": total})
    return {"items": items}


def collect_facts(layout: ProjectLayout, dramaturgy_id: str, previous: Optional[ProductionReport]) -> dict[str, Any]:
    """作品の今(確定した正本)の事実。previousは直前の発行済みの報告書(差分の比較元)。"""
    db_path = layout.project_db_path
    model = drama_draft_editor.load_model(db_path)
    dramaturgy = _dramaturgy(model, dramaturgy_id)
    scenes = _ordered_scenes(dramaturgy)
    chars = sum(_length(line.text) for s in scenes for line in s.script.lines)
    proposal = _proposal_dict(dramaturgy.proposal)
    versions = drama_draft_editor.list_versions(db_path)
    log = change_log_store.read_change_log(layout, dramaturgy_id)
    baseline_version, baseline_date, baseline_raw = baseline_proposal(db_path, dramaturgy_id)
    baseline = _proposal_dict(baseline_raw) if baseline_raw is not None else None

    overview = {
        "title": dramaturgy.title,
        **{key: proposal[key] for key in ("catchphrase", "logline", "intent", "target_area")},
        "synopsis": (dramaturgy.synopsis or "").strip(),
        "acts": len(dramaturgy.acts),
        "scenes": len(scenes),
        "chars": chars,
        "minutes": round(chars / CHARS_PER_MINUTE, 1),
        "characters": [c.name for c in dramaturgy.characters],
        "casts": [
            {
                "name": c.character.name,
                "billing": getattr(c.billing, "value", c.billing) or "",
                "voice": next((a.voice_name or "" for a in dramaturgy.agents if isinstance(a, Actor) and a.casting_id == c.id), ""),
            }
            for c in dramaturgy.casts
        ],
    }
    consistency: dict[str, Any] = {"baseline_version": baseline_version, "baseline_date": baseline_date, "fields": [], "characters": {}}
    if baseline is not None:
        consistency["fields"] = [
            {"label": label, "baseline": baseline[key], "current": proposal[key], "changed": baseline[key] != proposal[key]}
            for key, label in PROPOSAL_FIELDS
        ]
        consistency["characters"] = {
            "added": [n for n in proposal["characters"] if n not in baseline["characters"]],
            "removed": [n for n in baseline["characters"] if n not in proposal["characters"]],
        }
    work_names = {c.name for c in dramaturgy.characters}
    consistency["proposal_characters_not_in_work"] = [n for n in proposal["characters"] if n not in work_names]
    consistency["changes"] = [
        {"date": e.created_at[:10], "title": e.title, "intent": e.intent, "proposal_points": e.proposal_points}
        for e in log.entries if e.proposal_points or e.intent
    ]  # fmt: skip

    facts: dict[str, Any] = {
        "collected_at": _now(),
        "project_name": read_project(layout.root_dir).name,
        "model_version": versions[-1].version if versions else None,
        "overview": overview,
        "progress": _progress(layout, dramaturgy),
        "versions": [{"version": v.version, "date": v.created_at[:10], "note": v.note or ""} for v in versions],
        "change_log": [
            {"date": e.created_at[:10], "title": e.title, "intent": e.intent, "changes": e.changes}
            for e in log.entries
        ],
        "consistency": consistency,
    }
    facts["diff"] = _diff(facts, previous)
    return facts


def _diff(facts: dict[str, Any], previous: Optional[ProductionReport]) -> dict[str, Any]:
    if previous is None:
        return {"previous_number": None}
    before = previous.facts
    old_items = {i["label"]: i for i in before.get("progress", {}).get("items", [])}
    progress = []
    for item in facts["progress"]["items"]:
        old = old_items.get(item["label"])
        if old is None or old["done"] != item["done"]:
            progress.append({"label": item["label"], "before": old["done"] if old else None, "after": item["done"], "total": item["total"]})
    old_overview, new_overview = before.get("overview", {}), facts["overview"]
    old_casts = {c["name"] for c in old_overview.get("casts", [])}
    new_casts = {c["name"] for c in new_overview["casts"]}
    since = (before.get("collected_at") or "")[:10]
    old_fields = {f["label"]: f["current"] for f in before.get("consistency", {}).get("fields", [])}
    return {
        "previous_number": previous.number,
        "previous_date": previous.report_date,
        "progress": progress,
        "structure": [
            {"label": label, "before": old_overview.get(key), "after": new_overview[key]}
            for key, label in (("acts", "幕"), ("scenes", "シーン"), ("chars", "台本の文字数"))
            if old_overview.get(key) != new_overview[key]
        ],
        "casts_added": sorted(new_casts - old_casts),
        "casts_removed": sorted(old_casts - new_casts),
        "proposal_changed": [f["label"] for f in facts["consistency"]["fields"] if f["label"] in old_fields and old_fields[f["label"]] != f["current"]],
        "new_changes": [e["title"] or e["intent"][:40] for e in facts["change_log"] if e["date"] >= since][: 50],
    }


# ---------------------------------------------------------------------------
# 報告書の操作
# ---------------------------------------------------------------------------


def list_reports(layout: ProjectLayout, dramaturgy_id: str) -> list[ProductionReport]:
    return [r for n in production_report_store.report_numbers(layout, dramaturgy_id)
            if (r := production_report_store.read_report(layout, dramaturgy_id, n))]  # fmt: skip


def get_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> ProductionReport:
    report = production_report_store.read_report(layout, dramaturgy_id, number)
    if report is None:
        raise KeyError(f"第{number}報はありません。")
    return report


def _previous_issued(layout: ProjectLayout, dramaturgy_id: str, number: int) -> Optional[ProductionReport]:
    issued = [r for r in list_reports(layout, dramaturgy_id) if r.status == "issued" and r.number < number]
    return issued[-1] if issued else None


def create_report(layout: ProjectLayout, dramaturgy_id: str, stage: str) -> ProductionReport:
    if stage not in STAGES:
        raise ValueError(f"段階 '{stage}' はありません。")
    reports = list_reports(layout, dramaturgy_id)
    if any(r.status == "draft" for r in reports):
        raise ValueError("発行していない報告書があります。先にFinalizeするか、削除してください。")
    number = (reports[-1].number if reports else 0) + 1
    now = _now()
    report = ProductionReport(
        dramaturgy_id=dramaturgy_id,
        number=number,
        stage=stage,
        created_at=now,
        updated_at=now,
        report_date=date.today().isoformat(),
        facts=collect_facts(layout, dramaturgy_id, _previous_issued(layout, dramaturgy_id, number)),
        sections=[ReportSection(key=key) for key in SECTION_KEYS],
    )
    production_report_store.write_report(layout, report)
    return report


def _draft(layout: ProjectLayout, dramaturgy_id: str, number: int) -> ProductionReport:
    report = get_report(layout, dramaturgy_id, number)
    if report.status != "draft":
        raise ValueError(f"第{number}報は発行済みなので、直せません。")
    return report


def refresh_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> ProductionReport:
    """事実を今の作品から集め直す(文章は残す)。"""
    report = _draft(layout, dramaturgy_id, number)
    report.facts = collect_facts(layout, dramaturgy_id, _previous_issued(layout, dramaturgy_id, number))
    report.updated_at = _now()
    production_report_store.write_report(layout, report)
    return report


def update_report(
    layout: ProjectLayout,
    dramaturgy_id: str,
    number: int,
    stage: Optional[str] = None,
    report_date: Optional[str] = None,
    sections: Optional[list[dict[str, Any]]] = None,
    consultation: Optional[list[str]] = None,
) -> ProductionReport:
    report = _draft(layout, dramaturgy_id, number)
    if stage is not None:
        if stage not in STAGES:
            raise ValueError(f"段階 '{stage}' はありません。")
        report.stage = stage
    if report_date is not None:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", report_date.strip()):
            raise ValueError("報告日はYYYY-MM-DDの形で入れてください。")
        report.report_date = report_date.strip()
    for values in sections or []:
        section = next((s for s in report.sections if s.key == values.get("key")), None)
        if section is None:
            raise ValueError(f"章 '{values.get('key')}' はありません。")
        if values.get("source") in ("manual", "ai"):
            section.source = values["source"]
        if values.get("text") is not None:
            section.text = str(values["text"])
    if consultation is not None:
        report.consultation = [c.strip() for c in consultation if c and c.strip()]
    report.updated_at = _now()
    production_report_store.write_report(layout, report)
    return report


def set_section_texts(layout: ProjectLayout, dramaturgy_id: str, number: int, texts: dict[str, str]) -> ProductionReport:
    """生成AIが書いた文章を入れる(書き手をaiにする)。"""
    return update_report(
        layout, dramaturgy_id, number, sections=[{"key": k, "text": v, "source": "ai"} for k, v in texts.items()]
    )


def issue_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> ProductionReport:
    report = _draft(layout, dramaturgy_id, number)
    report.status = "issued"
    report.issued_at = _now()
    report.profile = production_report_store.read_profile(layout, dramaturgy_id)
    report.updated_at = report.issued_at
    production_report_store.write_report(layout, report)
    return report


def delete_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> None:
    _draft(layout, dramaturgy_id, number)
    production_report_store.delete_report(layout, dramaturgy_id, number)


def report_profile(layout: ProjectLayout, report: ProductionReport) -> ReportProfile:
    """報告書に載せる基本情報(発行済みなら発行したときの写し、下書きなら今の固定項目)。"""
    return report.profile or production_report_store.read_profile(layout, report.dramaturgy_id)


def update_profile(layout: ProjectLayout, dramaturgy_id: str, values: dict[str, Any]) -> ReportProfile:
    profile = production_report_store.read_profile(layout, dramaturgy_id)
    updated = profile.model_copy(update={k: str(values[k]).strip() for k in PROFILE_FIELDS if values.get(k) is not None})
    production_report_store.write_profile(layout, updated)
    return updated
