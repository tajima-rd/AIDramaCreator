# core/service/process/genai/script_reconciler.py
"""
台本からの遡り修正(Tools > Reconcile from Script...。docs/architecture.md 11節)の処理。

- 工程ごとに、エージェントに今の台本へ合わせた提案を作らせる(propose)。提案は記録しない(進み具合は保存しない決定)。
  画面は提案を見せ、利用者がそのまま、または手で直してApplyする(apply)。Applyは、画面から戻った提案から部分YAMLを作り直して
  編集用の下書きに重ねる(AI Editorの各工程と同じ部分YAMLの作り方。ai_build_patch)。
- 提案を作ったときの下書きの履歴の番号(base_revision)を返し、Applyで比べる。その間に下書きが変わっていれば断る(台詞・配役を
  番号やkeyで指すため、古い提案を重ねると別の所に入る)。
- checkはResearcherが上の工程(配役・人物系・企画書)に直す所があるかを確かめるだけで、提案は無い。
"""

from collections.abc import Callable
from typing import Any, Optional, get_origin

import yaml
from pydantic import BaseModel

from core.genai import Message, TextConfig
from core.infra.io.model_definition_reader import ModelDefinition
from core.model.drama import Dramaturgy
from core.model.drama.script_element import Dialogue
from core.project.project import Project
from core.prompt import script_reconcile as prompts
from core.prompt.ai_build import characters as world_prompts
from core.prompt.ai_build.common import BuildMode
from core.prompt.ai_build.direction import bare_text
from core.service.process.edit import drama_draft_editor
from core.service.process.genai.ai_build_patch import (
    PatchOutcome,
    cast_patch,
    proposal_patch,
    scene_synopsis_patch,
    synopsis_patch,
    world_patch,
)
from core.service.process.genai.ai_builder import (
    MAX_OUTPUT_TOKENS,
    _draft_content,
    role_agent,
)
from core.service.process.genai.generator_builder import build_task_text_generator

STAGE_KEYS = ["scenes", "synopsis", "check", "casting", "characters", "groups", "relationships", "proposal"]
# 人物系はプロジェクト全体のもの(ほかの作品も使う)なので、画面は利用者が明示して選んだときだけApplyする
WORLD_STAGES = {"characters": "create_character", "groups": "create_character_group", "relationships": "create_relationship"}


class Stage:
    """工程。role_nameは担当の職能、task_codeは生成AIの使い分け(llm_role)に使うタスク。checkはpatchが無い。"""

    def __init__(
        self,
        role_name: str,
        task_code: str,
        schema: type[BaseModel],
        prompt: Callable,
        context: Callable[[Project, ModelDefinition, Dramaturgy, list[str]], str],
        patch: Optional[Callable[[Project, dict[str, Any], Dramaturgy, list[str], Any], PatchOutcome]] = None,
        display: Optional[Callable[[Any], dict[str, Any]]] = None,
    ):
        self.role_name = role_name
        self.task_code = task_code
        self.schema = schema
        self.prompt = prompt
        self.context = context
        self.patch = patch
        self.display = display


class ReconcileProposal:
    """生成AIの提案。proposalは画面に出す提案(Applyで戻す)、changesは変わる所、findingsはcheckの結果。"""

    def __init__(
        self,
        stage: str,
        message: str,
        proposal: Optional[dict[str, Any]],
        changes: list[str],
        warnings: list[str],
        questions: list[str],
        upstream_note: str,
        findings: list[dict[str, Any]],
        direction_stale: list[str],
        base_revision: int,
    ):
        self.stage = stage
        self.message = message
        self.proposal = proposal
        self.changes = changes
        self.warnings = warnings
        self.questions = questions
        self.upstream_note = upstream_note
        self.findings = findings
        self.direction_stale = direction_stale
        self.base_revision = base_revision


class ReconcileApplied:
    def __init__(self, revision: int, changes: list[str], warnings: list[str]):
        self.revision = revision
        self.changes = changes
        self.warnings = warnings


def _scene_numbers(dramaturgy: Dramaturgy, scene_ids: list[str]) -> set[tuple[int, int]]:
    return {(a, s) for a, s, scene in prompts.scene_entries(dramaturgy) if scene.id in scene_ids}


def _scenes_patch(project, content, dramaturgy, scene_ids, reply) -> PatchOutcome:
    targets = _scene_numbers(dramaturgy, scene_ids)
    kept = [s for s in reply.scenes if (s.act, s.scene) in targets]
    dropped = [s for s in reply.scenes if (s.act, s.scene) not in targets]
    outcome = scene_synopsis_patch(dramaturgy, reply.model_copy(update={"scenes": kept}))
    outcome.warnings += [f"第{s.act}幕のシーン{s.scene}は対象のシーンではないので、外しました。" for s in dropped]
    shown = (outcome.shown or {}).get("scenes")
    outcome.shown = {"scenes": shown if shown is not None else [s.model_dump() for s in kept]}
    return outcome


def _casting_patch(project, content, dramaturgy, scene_ids, reply) -> PatchOutcome:
    """遡り修正では声を変えない(声の一覧を取りに行かない。声はCastsタブで選ぶ)。"""
    tts = project.tts
    language = dramaturgy.output_language or dramaturgy.input_language
    casts = [c.model_copy(update={"voice_id": "", "voice_reason": ""}) for c in reply.casts]
    return cast_patch(content, dramaturgy.id, casts, [], language, tts.client if tts else "", tts.model if tts else "")


def _world_stage(task_code: str) -> Stage:
    def patch(project, content, dramaturgy, scene_ids, reply) -> PatchOutcome:
        return world_patch(
            content,
            dramaturgy.id,
            task_code,
            getattr(reply, "characters", []),
            getattr(reply, "groups", []),
            getattr(reply, "relationships", []),
        )

    keys = ("characters", "groups", "relationships")
    return Stage(
        "scriptwriter",
        prompts.RECONCILE_TASK,
        world_prompts.REPLIES[task_code],
        lambda agent: prompts.world_prompt(agent, task_code),
        lambda project, model, dramaturgy, scene_ids: prompts.world_reconcile_context(
            dramaturgy, model.characters, model.character_groups, model.relationships
        ),
        patch,
        lambda reply: {k: [i.model_dump() for i in getattr(reply, k)] for k in keys if hasattr(reply, k)},
    )


STAGES: dict[str, Stage] = {
    "scenes": Stage(
        "scriptwriter",
        prompts.RECONCILE_TASK,
        prompts.ReconcileScenesReply,
        prompts.scenes_prompt,
        lambda project, model, dramaturgy, scene_ids: prompts.scenes_context(dramaturgy, scene_ids),
        _scenes_patch,
        lambda reply: {"scenes": [s.model_dump() for s in reply.scenes]},
    ),
    "synopsis": Stage(
        "scriptwriter",
        prompts.RECONCILE_TASK,
        prompts.ReconcileSynopsisReply,
        prompts.synopsis_prompt,
        lambda project, model, dramaturgy, scene_ids: prompts.synopsis_reconcile_context(dramaturgy),
        lambda project, content, dramaturgy, scene_ids, reply: synopsis_patch(dramaturgy, reply),
        lambda reply: {"synopsis": reply.synopsis, "acts": [a.model_dump() for a in reply.acts]},
    ),
    "check": Stage(
        "researcher",
        prompts.CHECK_TASK,
        prompts.ReconcileCheckReply,
        prompts.check_prompt,
        lambda project, model, dramaturgy, scene_ids: prompts.check_context(
            dramaturgy, model.characters, model.character_groups, model.relationships
        ),
    ),
    "casting": Stage(
        "casting_director",
        prompts.RECONCILE_CASTING_TASK,
        prompts.CastingReply,
        prompts.casting_prompt,
        lambda project, model, dramaturgy, scene_ids: prompts.casting_reconcile_context(dramaturgy),
        _casting_patch,
        lambda reply: {"casts": [c.model_dump() for c in reply.casts]},
    ),
    **{key: _world_stage(task) for key, task in WORLD_STAGES.items()},
    "proposal": Stage(
        "scriptwriter",
        prompts.RECONCILE_TASK,
        prompts.ProposalReply,
        prompts.proposal_prompt,
        lambda project, model, dramaturgy, scene_ids: prompts.proposal_reconcile_context(dramaturgy),
        lambda project, content, dramaturgy, scene_ids, reply: proposal_patch(dramaturgy, reply, BuildMode.DIALOGUE),
        lambda reply: {"proposal": reply.proposal.model_dump()},
    ),
}


def _stage(key: str) -> Stage:
    stage = STAGES.get(key)
    if stage is None:
        raise ValueError(f"工程 '{key}' はありません(使えるのは{', '.join(STAGE_KEYS)})。")
    return stage


def _load(project: Project, draft_id: str, dramaturgy_id: str) -> tuple[ModelDefinition, Dramaturgy]:
    model = drama_draft_editor.load_draft_model(project.layout.project_db_path, draft_id)
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError(f"作品が見つかりません: {dramaturgy_id}")
    return model, dramaturgy


def _revision(project: Project, draft_id: str) -> int:
    revisions = drama_draft_editor.list_revisions(project.layout.project_db_path, draft_id)
    return revisions[-1].revision if revisions else 0


def _scene_ids(dramaturgy: Dramaturgy, scene_ids: list[str]) -> list[str]:
    known = {scene.id for _, _, scene in prompts.scene_entries(dramaturgy)}
    unknown = [s for s in scene_ids if s not in known]
    if unknown:
        raise ValueError(f"シーンが見つかりません: {', '.join(unknown)}")
    return scene_ids


def direction_stale(dramaturgy: Dramaturgy, scene_ids: list[str]) -> list[str]:
    """演出付きの原稿があり、台詞と食い違う(原稿の無い台詞・文言の違う原稿がある)対象のシーン。"""
    stale = []
    for act_number, scene_number, scene in prompts.scene_entries(dramaturgy):
        if scene.id not in scene_ids or not scene.elements:
            continue
        dialogues = {e.line_id: e for e in scene.elements if isinstance(e, Dialogue)}
        if any(line.id not in dialogues or bare_text(dialogues[line.id].text or "") != line.text for line in scene.script.lines):
            stale.append(f"第{act_number}幕のシーン{scene_number} {scene.title or ''}".strip())
    return stale


def propose(
    project: Project,
    draft_id: str,
    dramaturgy_id: str,
    stage_key: str,
    scene_ids: list[str],
    intent: str,
    notes: list[str],
    points: list[str],
) -> ReconcileProposal:
    """工程の提案を作る(下書きは変えない)。"""
    stage = _stage(stage_key)
    model, dramaturgy = _load(project, draft_id, dramaturgy_id)
    scene_ids = _scene_ids(dramaturgy, scene_ids)
    if stage_key == "scenes" and not scene_ids:
        raise ValueError("対象のシーンを選んでください。")
    base_revision = _revision(project, draft_id)
    agent = role_agent(project, dramaturgy, stage.role_name)
    generator = build_task_text_generator(project, stage.task_code, TextConfig(max_output_tokens=MAX_OUTPUT_TOKENS))
    request = "\n".join(
        [*prompts.request_header(intent, notes, points), stage.context(project, model, dramaturgy, scene_ids)]
    )
    reply = generator.generate_structured(
        [Message(role="user", text=request)], stage.schema, system_instruction=stage.prompt(agent)
    )
    warnings = [w for w in reply.warnings if w.strip()]
    if stage.patch is None:  # check
        findings = [f.model_dump() for f in reply.findings]
        return ReconcileProposal(
            stage_key, reply.message.strip(), None, [], warnings, [], "", findings,
            direction_stale(dramaturgy, scene_ids), base_revision,
        )  # fmt: skip
    outcome = (
        stage.patch(project, _draft_content(project.layout.project_db_path, draft_id), dramaturgy, scene_ids, reply)
        if reply.has_proposal
        else PatchOutcome(None, [], [])
    )
    return ReconcileProposal(
        stage_key,
        reply.message.strip(),
        (outcome.shown or stage.display(reply)) if outcome.patch else None,
        outcome.changes,
        warnings + outcome.warnings,
        [q for q in reply.questions if q.strip()],
        (getattr(reply, "upstream_note", "") or "").strip(),
        [],
        [],
        base_revision,
    )


def _rebuild(schema: type[BaseModel], proposal: dict[str, Any]) -> BaseModel:
    """画面から戻った提案(displayの形)を応答の型に戻す。提案に無い項目は空にする。"""
    values: dict[str, Any] = {}
    for name, field in schema.model_fields.items():
        if name in proposal:
            values[name] = proposal[name]
        elif field.annotation is bool:
            values[name] = True
        elif get_origin(field.annotation) is list:
            values[name] = []
        elif field.annotation is str:
            values[name] = ""
    try:
        return schema.model_validate(values)
    except Exception as exc:
        raise ValueError(f"提案の形が正しくありません: {exc}") from exc


def apply(
    project: Project,
    draft_id: str,
    dramaturgy_id: str,
    stage_key: str,
    scene_ids: list[str],
    proposal: dict[str, Any],
    base_revision: int,
) -> ReconcileApplied:
    """画面から戻った提案(手で直したものでもよい)を、編集用の下書きに重ねる。"""
    stage = _stage(stage_key)
    if stage.patch is None:
        raise ValueError("この工程には反映する提案がありません。")
    if _revision(project, draft_id) != base_revision:
        raise ValueError("提案を作った後に作品の下書きが変わったので、反映できません。もう一度、提案を作らせてください。")
    _, dramaturgy = _load(project, draft_id, dramaturgy_id)
    reply = _rebuild(stage.schema, proposal)
    db_path = project.layout.project_db_path
    outcome = stage.patch(project, _draft_content(db_path, draft_id), dramaturgy, _scene_ids(dramaturgy, scene_ids), reply)
    if not outcome.patch:
        raise ValueError("今の内容から変わる所がありません。")
    revision = drama_draft_editor.apply_to_draft(
        db_path, draft_id, yaml.safe_dump(outcome.patch, allow_unicode=True, sort_keys=False)
    )
    return ReconcileApplied(revision, outcome.changes, outcome.warnings)
