# core/service/process/production/production_time_estimator.py
"""
作品の制作時間の概算(Tools > Analyze DramaturgyのProduction Timeタブ。docs/architecture.md 14節)。生成AIを呼んだ時間の合計で、
手作業の編集・返事を読む時間は含まない。生成AIは呼ばない。

- 実測: 生成AIを呼んだ時間の記録(genai_usage。上限にかかって待った時間・失敗した送信も含む)
- 推定: 記録を始める前の分。残っているAI Editorの対話の数と、記録の無い音声の台詞の数に、1回あたりの平均の時間を掛ける。
  消した対話・録り直した音声・遡り修正等は跡が無いので数えられず、実際より短めになる
"""

from datetime import datetime
from typing import Optional

from core.infra.store import ai_build_store, genai_usage_store, recording_store
from core.infra.store.genai_usage_store import GenaiUsage
from core.model.drama import Dramaturgy
from core.project.project import ProjectLayout
from core.prompt.ai_build.step import BUILD_STEPS
from core.service.process.genai.usage_recorder import SPEECH_TASK

# 作業の種類(画面に出す順)と、そのタスク。どれにも無いタスクはOTHER
OTHER = "other"
CATEGORIES: dict[str, tuple[str, ...]] = {
    "proposal": ("draft_proposal",),
    "characters": (
        "create_character",
        "create_character_group",
        "create_relationship",
        "import_proposal_character",
        "check_character_conflict",
    ),
    "casting": ("cast_character", "assign_voice"),
    "synopsis": ("write_synopsis",),
    "script": ("write_dialogue",),
    "direction": ("direct_scene",),
    "translation": ("translate",),
    "recording": (SPEECH_TASK, "suggest_recording_setting"),
    "review": ("reconcile_with_script", "reconcile_casting", "check_consistency"),
    "report": ("write_report",),
    "terms": ("extract_terms",),
    OTHER: (),
}

# 1回の送信の平均の時間(秒)。プロジェクトの記録がMIN_SAMPLES回に満たないタスクの推定に使う
# (2026-12-11〜28のserver.logの約1,080回から。gemini-4-hydrogen・gemini-3.8-flash-tts)
DEFAULT_SECONDS: dict[str, float] = {
    "draft_proposal": 26.0,
    "create_character": 21.0,
    "create_relationship": 12.0,
    "cast_character": 19.0,
    "write_synopsis": 16.0,
    "write_dialogue": 24.0,
    "direct_scene": 18.0,
    "translate": 19.0,
    SPEECH_TASK: 6.5,  # 台詞1つ
}
FALLBACK_SECONDS = 20.0
MIN_SAMPLES = 5


class CategoryTime:
    """作業の種類ごとの時間。measuredは記録から、estimatedは記録の無い分の推定。countは送信の数。"""

    def __init__(self, category: str):
        self.category: str = category
        self.measured_count: int = 0
        self.measured_seconds: float = 0.0
        self.estimated_count: int = 0
        self.estimated_seconds: float = 0.0

    @property
    def total_seconds(self) -> float:
        return self.measured_seconds + self.estimated_seconds


class ProductionTime:
    """measured_sinceは、プロジェクトで記録を始めた日時(まだ無ければNone)。itemsは時間のある種類だけ。"""

    def __init__(self, items: list[CategoryTime], measured_since: Optional[str]):
        self.items: list[CategoryTime] = items
        self.measured_since: Optional[str] = measured_since
        self.measured_seconds: float = sum(i.measured_seconds for i in items)
        self.estimated_seconds: float = sum(i.estimated_seconds for i in items)
        self.total_seconds: float = self.measured_seconds + self.estimated_seconds


def _category(task: str) -> str:
    return next((name for name, tasks in CATEGORIES.items() if task in tasks), OTHER)


def _average_seconds(usages: list[GenaiUsage], task: str) -> float:
    samples = [u for u in usages if u.task == task and u.succeeded]
    calls = sum(u.calls for u in samples)
    if calls >= MIN_SAMPLES:
        return sum(u.seconds for u in samples) / calls
    return DEFAULT_SECONDS.get(task, FALLBACK_SECONDS)


def _unmeasured_calls(
    layout: ProjectLayout, dramaturgy: Dramaturgy, languages: list[str], usages: list[GenaiUsage]
) -> dict[str, int]:
    """記録の無い送信の数(タスクごと)。"""
    calls: dict[str, int] = {}
    tasks = {step.key: step.task_code for step in BUILD_STEPS}
    # 対話は、プロジェクトで最初に記録した時より前のもの
    since = datetime.fromisoformat(usages[0].created_at) if usages else None
    for step_key, created_at in ai_build_store.list_reply_times(layout.project_db_path, dramaturgy.id):
        if since is None or datetime.fromisoformat(created_at) < since:
            task = tasks.get(step_key.split(":")[0], OTHER)  # 言語ごとの工程の記録の名前は「key:言語」
            calls[task] = calls.get(task, 0) + 1
    # 音声は、そのシーンと言語の(成功した)記録が1つも無いもの
    recorded = {
        (u.scene_id, u.language)
        for u in usages
        if u.task == SPEECH_TASK and u.succeeded and u.dramaturgy_id == dramaturgy.id
    }
    lines = sum(
        len(scene.script.lines)
        for act in dramaturgy.acts
        for scene in act.scenes
        for language in languages
        if (scene.id, language) not in recorded
        and recording_store.find_recording(layout, dramaturgy.id, language, scene.id) is not None
    )
    if lines:
        calls[SPEECH_TASK] = lines
    return calls


def estimate(layout: ProjectLayout, dramaturgy: Dramaturgy, languages: list[str]) -> ProductionTime:
    """languagesは、作品で音声を作れる言語。"""
    usages = genai_usage_store.list_usages(layout.project_db_path)
    times = {name: CategoryTime(name) for name in CATEGORIES}
    for usage in usages:
        if usage.dramaturgy_id == dramaturgy.id:
            item = times[_category(usage.task)]
            item.measured_count += usage.calls
            item.measured_seconds += usage.seconds
    for task, calls in _unmeasured_calls(layout, dramaturgy, languages, usages).items():
        item = times[_category(task)]
        item.estimated_count += calls
        item.estimated_seconds += calls * _average_seconds(usages, task)
    items = [item for item in times.values() if item.measured_count or item.estimated_count]
    return ProductionTime(items, usages[0].created_at if usages else None)
