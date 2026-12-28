# core/service/process/genai/proposal_comparator.py
"""
企画書と今の作品を、生成AI(Researcher)に段階的に比べさせる処理(docs/architecture.md 12節)。作品も企画書も書き換えない。

- start: 段階の並び(シーンを1つずつ → 作品のあらすじ → 幕を1つずつ → 登場人物 → サマリ)を作って保存する(生成AIは呼ばない)
- run_stage: 段階を1つ比べ、結果を途中経過に書く。サマリは、ほかの段階がすべて済んでから、その結果だけを渡して整理させる
- 途中経過は一時的なもの(proposal_comparison_store。作品ごとに1つ)。全体の進行・中断・続きは画面が1段階ずつ呼んで決める
- 比べる作品は始めたときの最新の確定版。基準の企画書は、企画書の入った最初の確定版か、最新の確定版のもの
- 利用者がサマリから選んだ違いだけを、変更の記録に足す(record)
"""

from datetime import datetime
from typing import Any, Optional

from core.genai import Message, TextConfig
from core.infra.io.model_definition_reader import ModelDefinition, build_model_definition_from_yaml
from core.infra.store import change_log_store, proposal_comparison_store
from core.model.drama import Dramaturgy, Scene
from core.model.drama.proposal import Proposal
from core.model.identifier import new_id
from core.project.project import Project, ProjectLayout
from core.prompt import proposal_comparison as prompts
from core.prompt.ai_build.synopsis import ordered_acts
from core.prompt.script_reconcile import scene_entries
from core.schema.formats.change_log import ChangeLogEntry
from core.schema.formats.proposal_comparison import (
    ComparisonDifference,
    ComparisonRun,
    ComparisonStage,
)
from core.service.process.edit import (
    change_log_editor,
    drama_draft_editor,
    production_report_editor,
)
from core.service.process.genai.ai_builder import role_agent
from core.service.process.genai.generator_builder import build_task_text_generator
from core.service.process.genai.usage_recorder import recorded_usage

# 応答の長さの上限。Geminiは推論も出力の上限に数え、比較は推論が長い(8192では推論だけで使い切って切れた。2026-12-16)。
# DirectionのDIRECTION_MAX_OUTPUT_TOKENSと同じ値にする
MAX_OUTPUT_TOKENS = 16384


class Baseline:
    """選べる基準の企画書。keyはfirst(最初の確定版)かcurrent(最新の確定版)。"""

    def __init__(self, key: str, version: int, date: str):
        self.key: str = key
        self.version: int = version
        self.date: str = date


class SceneOption:
    def __init__(self, scene_id: str, act: int, scene: int, title: str, has_synopsis: bool, lines: int):
        self.scene_id: str = scene_id
        self.act: int = act
        self.scene: int = scene
        self.title: str = title
        self.has_synopsis: bool = has_synopsis
        self.lines: int = lines


class ComparisonOptions:
    def __init__(self, version: int, baselines: list[Baseline], scenes: list[SceneOption], act_count: int):
        self.version: int = version
        self.baselines: list[Baseline] = baselines
        self.scenes: list[SceneOption] = scenes
        self.act_count: int = act_count  # あらすじのある幕の数


def _find(model: ModelDefinition, dramaturgy_id: str) -> Dramaturgy:
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError("作品が確定した版にありません。先にSave Versionで確定してください。")
    return dramaturgy


def _load_version(layout: ProjectLayout, version: int) -> ModelDefinition:
    return build_model_definition_from_yaml(drama_draft_editor.version_yaml(layout.project_db_path, version))


def _has_text(value: Optional[str]) -> bool:
    return bool((value or "").strip())


def _is_blank(proposal: Proposal) -> bool:
    texts = (proposal.title, proposal.catchphrase, proposal.logline, proposal.intent, proposal.target_area, proposal.synopsis)
    return not proposal.characters and not any(_has_text(t) for t in texts)


def _baselines(layout: ProjectLayout, dramaturgy: Dramaturgy) -> list[Baseline]:
    db_path = layout.project_db_path
    result: list[Baseline] = []
    version, created_at, _ = production_report_editor.baseline_proposal(db_path, dramaturgy.id)
    if version is not None:
        result.append(Baseline("first", version, (created_at or "")[:10]))
    if not _is_blank(dramaturgy.proposal):
        latest = drama_draft_editor.list_versions(db_path)[-1]
        result.append(Baseline("current", latest.version, latest.created_at[:10]))
    return result


def _comparable_scenes(dramaturgy: Dramaturgy) -> list[tuple[int, int, Scene]]:
    """あらすじか台詞のあるシーン((幕の番号, シーンの番号, シーン))。"""
    return [e for e in scene_entries(dramaturgy) if e[2].script.lines or _has_text(e[2].synopsis)]


def options(project: Project, dramaturgy_id: str) -> ComparisonOptions:
    dramaturgy = _find(drama_draft_editor.load_model(project.layout.project_db_path), dramaturgy_id)
    scenes = [
        SceneOption(s.id, act, number, s.title or "", _has_text(s.synopsis), len(s.script.lines))
        for act, number, s in _comparable_scenes(dramaturgy)
    ]
    version = drama_draft_editor.list_versions(project.layout.project_db_path)[-1].version
    act_count = sum(1 for a in dramaturgy.acts if _has_text(a.synopsis))
    return ComparisonOptions(version, _baselines(project.layout, dramaturgy), scenes, act_count)


def current_run(project: Project, dramaturgy_id: str) -> Optional[ComparisonRun]:
    return proposal_comparison_store.read_run(project.layout, dramaturgy_id)


def discard(project: Project, dramaturgy_id: str) -> None:
    proposal_comparison_store.delete_run(project.layout, dramaturgy_id)


def start(
    project: Project,
    dramaturgy_id: str,
    baseline_key: str,
    scene_ids: list[str],
    with_script: bool,
    work: bool,
    acts: bool,
    characters: bool,
) -> ComparisonRun:
    """段階の並びを作って保存する(前の途中経過は置き換える)。内容の無い段階(あらすじの無い幕等)は入れない。"""
    layout = project.layout
    dramaturgy = _find(drama_draft_editor.load_model(layout.project_db_path), dramaturgy_id)
    baseline = next((b for b in _baselines(layout, dramaturgy) if b.key == baseline_key), None)
    if baseline is None:
        raise ValueError("比べる企画書がありません。企画書を書いて、Save Versionで確定してください。")
    comparable = _comparable_scenes(dramaturgy)
    unknown = set(scene_ids) - {s.id for _, _, s in comparable}
    if unknown:
        raise ValueError("比べられないシーンがあります(確定した版に無いか、あらすじも台詞もありません)。")
    stages = [
        ComparisonStage(
            kind="scene", scene_id=s.id, act_number=act, scene_number=number, title=s.title or "",
            with_script=bool(s.script.lines) and (with_script or not _has_text(s.synopsis)),
        )
        for act, number, s in comparable if s.id in scene_ids
    ]  # fmt: skip
    if work and _has_text(dramaturgy.synopsis):
        stages.append(ComparisonStage(kind="work"))
    if acts:
        stages += [
            ComparisonStage(kind="act", act_number=number, title=act.title or "")
            for number, act in enumerate(ordered_acts(dramaturgy), start=1) if _has_text(act.synopsis)
        ]  # fmt: skip
    if characters:
        stages.append(ComparisonStage(kind="characters"))
    if not stages:
        raise ValueError("比べる内容がありません。比べる対象を選んでください。")
    stages.append(ComparisonStage(kind="summary"))
    run = ComparisonRun(
        id=new_id(),
        dramaturgy_id=dramaturgy_id,
        created_at=datetime.now().astimezone().isoformat(timespec="seconds"),
        work_version=drama_draft_editor.list_versions(layout.project_db_path)[-1].version,
        baseline_key=baseline.key,
        baseline_version=baseline.version,
        baseline_date=baseline.date,
        all_scenes=len(scene_ids) > 0 and len(set(scene_ids)) == len(comparable),
        stages=stages,
    )
    proposal_comparison_store.write_run(layout, run)
    return run


def _require_run(layout: ProjectLayout, dramaturgy_id: str, run_id: str) -> ComparisonRun:
    run = proposal_comparison_store.read_run(layout, dramaturgy_id)
    if run is None or run.id != run_id:
        raise ValueError("この比較はもうありません(捨てたか、新しい比較を始めました)。")
    return run


def _stage_label(stage: ComparisonStage) -> str:
    if stage.kind == "scene":
        return f"第{stage.act_number}幕のシーン{stage.scene_number} {stage.title}".strip()
    if stage.kind == "act":
        return f"第{stage.act_number}幕 {stage.title}".strip()
    return {"work": "作品のあらすじ", "characters": "登場人物", "summary": "サマリ"}[stage.kind]


def _stage_context(run: ComparisonRun, stage: ComparisonStage, proposal: Proposal, model: ModelDefinition) -> str:
    dramaturgy = _find(model, run.dramaturgy_id)
    if stage.kind == "scene":
        scene = next(s for _, _, s in scene_entries(dramaturgy) if s.id == stage.scene_id)
        return prompts.scene_context(proposal, _stage_label(stage), scene, stage.with_script)
    if stage.kind == "work":
        return prompts.work_context(proposal, dramaturgy)
    if stage.kind == "act":
        return prompts.act_context(proposal, _stage_label(stage), ordered_acts(dramaturgy)[(stage.act_number or 1) - 1])
    return prompts.characters_context(proposal, dramaturgy, model.character_groups, model.relationships)


def _recorded_titles(layout: ProjectLayout, dramaturgy_id: str) -> list[str]:
    """記録済みの変更の見出し(無ければ内容の初め)。同じ違いを二度挙げさせないために、サマリに渡す。"""
    titles = []
    for entry in change_log_store.read_change_log(layout, dramaturgy_id).entries:
        title = entry.title or next(iter(entry.proposal_points + entry.changes), "") or entry.intent
        titles.append(" ".join(title.split())[:80])
    return [t for t in titles if t]


def _summary_context(layout: ProjectLayout, run: ComparisonRun, proposal: Proposal) -> str:
    kinds = change_log_editor.COMPARISON_KINDS
    results = [
        prompts.StageResult(
            _stage_label(s), s.covered, [(kinds[d.kind], d.title, d.work_text) for d in s.differences]
        )
        for s in run.stages if s.kind != "summary"
    ]  # fmt: skip
    return prompts.summary_context(proposal, _recorded_titles(layout, run.dramaturgy_id), results)


def run_stage(project: Project, dramaturgy_id: str, run_id: str, index: int) -> ComparisonRun:
    """index番目の段階を比べて、途中経過に書く。済んでいれば生成AIを呼ばずに今の途中経過を返す。"""
    layout = project.layout
    run = _require_run(layout, dramaturgy_id, run_id)
    if not 0 <= index < len(run.stages):
        raise ValueError("比べる段階がありません。")
    stage = run.stages[index]
    if stage.done:
        return run
    is_summary = stage.kind == "summary"
    if is_summary and not all(s.done for s in run.stages if s.kind != "summary"):
        raise ValueError("サマリは、ほかの比較がすべて済んでから作ります。")
    model = _load_version(layout, run.work_version)
    proposal = _find(_load_version(layout, run.baseline_version), dramaturgy_id).proposal
    agent = role_agent(project, _find(model, dramaturgy_id), "researcher")
    if is_summary:
        context, prompt = _summary_context(layout, run, proposal), prompts.summary_prompt(agent, run.all_scenes)
    else:
        context, prompt = _stage_context(run, stage, proposal, model), prompts.stage_prompt(agent, stage.kind)
    generator = build_task_text_generator(project, prompts.TASK, TextConfig(max_output_tokens=MAX_OUTPUT_TOKENS))
    with recorded_usage(layout.project_db_path, dramaturgy_id, prompts.TASK):
        reply = generator.generate_structured(
            [Message(role="user", text=context)],
            prompts.SummaryReply if is_summary else prompts.StageReply,
            system_instruction=prompt,
        )
    places = [] if stage.kind in ("work", "characters") else [_stage_label(stage)]
    differences = [
        ComparisonDifference(**{"places": places, **d.model_dump()})
        for d in reply.differences
        if run.all_scenes or d.kind != "missing"  # 比べていないシーンがあれば、作品に無いとは言えない
    ]
    # 待つ間に途中経過が捨てられた・置き換わったときは、古い結果で上書きしない
    latest = _require_run(layout, dramaturgy_id, run_id)
    latest.stages[index] = stage.model_copy(
        update={
            "done": True,
            "message": reply.message.strip(),
            "covered": [c.strip() for c in getattr(reply, "covered", []) if c.strip()],
            "differences": differences,
            "warnings": [w for w in reply.warnings if w.strip()],
        }
    )
    proposal_comparison_store.write_run(layout, latest)
    return latest


def record(project: Project, dramaturgy_id: str, run_id: str, items: list[dict[str, Any]]) -> list[ChangeLogEntry]:
    """サマリから選んだ違い(indexはサマリの中の番号。文は画面で直したもの)を変更の記録に足し、記録済みの印を付ける。"""
    layout = project.layout
    run = _require_run(layout, dramaturgy_id, run_id)
    summary = run.stages[-1]
    indexes = [item["index"] for item in items]
    if len(set(indexes)) != len(indexes) or any(not 0 <= i < len(summary.differences) for i in indexes):
        raise ValueError("サマリに無い違いが選ばれています。")
    if any(summary.differences[i].recorded for i in indexes):
        raise ValueError("記録済みの違いが選ばれています。")
    entries = change_log_editor.add_comparison_entries(layout, dramaturgy_id, items)
    for i in indexes:
        summary.differences[i].recorded = True
    proposal_comparison_store.write_run(layout, run)
    return entries
