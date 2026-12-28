# core/service/api/drama_analysis.py
"""
作品の分析(処理はcore.service.process.production.drama_analyzer)の公開API。読むだけで、下書きも作らない。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、下書きが無ければDraftNotFoundError、
作品・言語の誤りはValueError。
"""

from typing import Optional

from core.infra.store.project_registry_store import resolve_layout
from core.schema import (
    AnalysisActInfo,
    AnalysisSceneInfo,
    AnalysisTotalsInfo,
    DramaAnalysisResult,
    ProductionTimeInfo,
    ProductionTimeItemInfo,
)
from core.service.process.edit import drama_draft_editor
from core.service.process.edit.script_pdf_exporter import CHARS_PER_MINUTE
from core.service.process.production import (
    drama_analyzer,
    production_time_estimator,
    scene_recorder,
)

_SCENE_FIELDS = list(AnalysisSceneInfo.model_fields)
_TOTAL_FIELDS = list(AnalysisTotalsInfo.model_fields)
_TIME_FIELDS = list(ProductionTimeItemInfo.model_fields)


def _totals(totals: drama_analyzer.Totals) -> AnalysisTotalsInfo:
    return AnalysisTotalsInfo(**{name: getattr(totals, name) for name in _TOTAL_FIELDS})


def _production_time(time: production_time_estimator.ProductionTime) -> ProductionTimeInfo:
    return ProductionTimeInfo(
        measured_since=time.measured_since,
        measured_seconds=time.measured_seconds,
        estimated_seconds=time.estimated_seconds,
        total_seconds=time.total_seconds,
        items=[ProductionTimeItemInfo(**{name: getattr(item, name) for name in _TIME_FIELDS}) for item in time.items],
    )


def analyze(project_id: str, dramaturgy_id: str, draft_id: Optional[str] = None, language: str = "") -> DramaAnalysisResult:
    """draft_idがあれば編集用の下書き、無ければ確定した最新の版を分析する。languageが空なら最初の言語。"""
    layout = resolve_layout(project_id)
    db_path = layout.project_db_path
    model = drama_draft_editor.load_draft_model(db_path, draft_id) if draft_id else drama_draft_editor.load_model(db_path)
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError(f"作品が見つかりません: {dramaturgy_id}")
    languages = [lang.code for lang in scene_recorder.recording_languages(dramaturgy)]
    if language:
        selected: Optional[str] = scene_recorder.find_language(dramaturgy, language).code
    else:
        selected = languages[0] if languages else None
    analysis = drama_analyzer.analyze(layout, dramaturgy, selected)
    return DramaAnalysisResult(
        source="draft" if draft_id else "confirmed",
        chars_per_minute=CHARS_PER_MINUTE,
        languages=languages,
        language=selected,
        acts=[AnalysisActInfo(act_number=a.act_number, title=a.title, totals=_totals(a.totals)) for a in analysis.acts],
        scenes=[
            AnalysisSceneInfo(**{name: getattr(scene, name) for name in _SCENE_FIELDS})
            for act in analysis.acts
            for scene in act.scenes
        ],
        totals=_totals(analysis.totals),
        production_time=_production_time(production_time_estimator.estimate(layout, dramaturgy, languages)),
    )
