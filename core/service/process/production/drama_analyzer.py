# core/service/process/production/drama_analyzer.py
"""
作品の分析(Tools > Analyze Dramaturgy。docs/architecture.md 14節): シーンごとの台本の文字数・目安の時間・想定再生時間・
生成した音声の実再生時間と、その幕ごと・作品全体の合計。生成AIは呼ばず、作品も変えない。

- 目安の時間: 台本の文字数から(350字=1分。台本のPDF・Scriptタブと同じ)
- 想定再生時間: シーンに利用者が設定した値(Scene.expected_minutes。任意)。合計は設定のあるシーンだけ
- 実再生時間: Recordingタブで生成した、選んだ言語の音声の長さ。合計は音声のあるシーンだけ
"""

from typing import Optional

from core.infra.io.audio_duration_reader import read_audio_seconds
from core.infra.store import recording_store
from core.model.drama import Dramaturgy, Scene
from core.project.project import ProjectLayout
from core.service.process.edit.script_pdf_exporter import CHARS_PER_MINUTE, script_length


class SceneFigures:
    """1シーンの数値。recordedは音声があるか、recorded_secondsはその長さ(読めなければNone)。"""

    def __init__(self, act_number: int, scene_number: int, scene: Scene, recorded: bool, recorded_seconds: Optional[float]):
        self.act_number: int = act_number
        self.scene_number: int = scene_number
        self.scene_id: str = scene.id
        self.title: str = scene.title or ""
        self.line_count: int = len(scene.script.lines)
        self.chars: int = sum(script_length(line.text) for line in scene.script.lines)
        self.expected_seconds: Optional[float] = scene.expected_minutes * 60 if scene.expected_minutes else None
        self.recorded: bool = recorded
        self.recorded_seconds: Optional[float] = recorded_seconds

    @property
    def estimated_seconds(self) -> float:
        return self.chars / CHARS_PER_MINUTE * 60


class Totals:
    """シーンの並びの合計。想定・実再生時間の合計は、値のあるシーンだけ(無ければNone)。"""

    def __init__(self, scenes: list[SceneFigures]):
        expected = [s.expected_seconds for s in scenes if s.expected_seconds is not None]
        recorded = [s.recorded_seconds for s in scenes if s.recorded_seconds is not None]
        self.scene_count: int = len(scenes)
        self.line_count: int = sum(s.line_count for s in scenes)
        self.chars: int = sum(s.chars for s in scenes)
        self.estimated_seconds: float = sum(s.estimated_seconds for s in scenes)
        self.expected_seconds: Optional[float] = sum(expected) if expected else None
        self.expected_count: int = len(expected)
        self.recorded_seconds: Optional[float] = sum(recorded) if recorded else None
        self.recorded_count: int = len(recorded)
        # 台詞があるのに音声の長さが分からないシーンの数(0なら、実再生時間の合計は作品・幕の全体の長さ)
        self.unrecorded_count: int = sum(1 for s in scenes if s.line_count and s.recorded_seconds is None)


class ActFigures:
    def __init__(self, act_number: int, title: str, scenes: list[SceneFigures]):
        self.act_number: int = act_number
        self.title: str = title
        self.scenes: list[SceneFigures] = scenes
        self.totals: Totals = Totals(scenes)


class DramaAnalysis:
    def __init__(self, acts: list[ActFigures]):
        self.acts: list[ActFigures] = acts
        self.totals: Totals = Totals([s for a in acts for s in a.scenes])


def _scene_figures(
    layout: ProjectLayout, dramaturgy_id: str, language: Optional[str], act_number: int, scene_number: int, scene: Scene
) -> SceneFigures:
    recording = recording_store.find_recording(layout, dramaturgy_id, language, scene.id) if language else None
    seconds = read_audio_seconds(recording.path) if recording else None
    return SceneFigures(act_number, scene_number, scene, recording is not None, seconds)


def analyze(layout: ProjectLayout, dramaturgy: Dramaturgy, language: Optional[str]) -> DramaAnalysis:
    """languageは実再生時間を測る音声の言語(作れる言語が無ければNone)。"""
    acts = []
    for act_number, act in enumerate(sorted(dramaturgy.acts, key=lambda a: a.order), start=1):
        scenes = [
            _scene_figures(layout, dramaturgy.id, language, act_number, scene_number, scene)
            for scene_number, scene in enumerate(sorted(act.scenes, key=lambda s: s.order), start=1)
        ]
        acts.append(ActFigures(act_number, act.title or "", scenes))
    return DramaAnalysis(acts)
