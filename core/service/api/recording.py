# core/service/api/recording.py
"""
音声の生成(Dramaturgy EditorのRecordingタブ)の公開API。原稿は編集用の下書き(draft_id)から読む(画面に出ている内容)。
音声はシーンごとに作り、<プロジェクト>/recordings/<作品のid>/<言語>/<シーンのid>.mp3に置く(生成し直すと上書き)。
音声の共通設定(全シーンに同じ文で渡す声の指示。無くてもよい)は<プロジェクト>/recordings/<作品のid>.yamlに置く。

エラーは例外で返す: project_idが未登録ならProjectNotFoundError、下書きが無ければDraftNotFoundError、音声が無ければKeyError、
作品・シーン・言語の誤り・足りないもの・音声合成の未設定はValueError。音声合成の呼び出しの失敗はその例外のまま。
"""

import os
import re
import tempfile
from typing import Optional

from core.infra.io.model_definition_reader import ModelDefinition
from core.infra.io.recording_archive_writer import write_recording_archive
from core.infra.store import recording_setting_store, recording_store
from core.infra.store.project_file_store import read_project
from core.infra.store.project_registry_store import resolve_layout
from core.infra.store.recording_store import EXTENSION
from core.infra.store.recording_store import (
    MEDIA_TYPE as MEDIA_TYPE,  # 音声の種類(インターフェースが応答に付ける)
)
from core.model.drama import Act, Dramaturgy, Scene
from core.project.project import ProjectLayout
from core.prompt.recording import check_english
from core.schema.api.recording import (
    CastVoiceProfileInfo,
    RecordingCreateRequest,
    RecordingLanguageInfo,
    RecordingListResult,
    RecordingResetResult,
    RecordingSceneInfo,
    RecordingSettingInfo,
    RecordingSettingSuggestRequest,
    RecordingSettingSuggestResult,
)
from core.schema.formats.recording_setting import CastVoiceProfile, RecordingSetting
from core.service.process.edit import drama_draft_editor
from core.service.process.edit.term_reading_finder import ReadingFinder
from core.service.process.genai import recording_setting_suggester
from core.service.process.production import scene_recorder

_UNSAFE_IN_FILENAME = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')
_MAX_TITLE_LENGTH = 60  # ファイル名の上限(255バイト)に、日本語の題でも収まる長さ


def _dramaturgy(layout: ProjectLayout, draft_id: str, dramaturgy_id: str) -> Dramaturgy:
    model: ModelDefinition = drama_draft_editor.load_draft_model(layout.project_db_path, draft_id)
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError(f"作品が見つかりません: {dramaturgy_id}")
    return dramaturgy


def _scenes(dramaturgy: Dramaturgy) -> list[tuple[int, int, Act, Scene]]:
    """作品のすべてのシーン((幕の番号, シーンの番号, 幕, シーン)。どちらの番号も1から)。"""
    return [
        (act_number, scene_number, act, scene)
        for act_number, act in enumerate(sorted(dramaturgy.acts, key=lambda a: a.order), start=1)
        for scene_number, scene in enumerate(sorted(act.scenes, key=lambda s: s.order), start=1)
    ]


def _download_name(dramaturgy: Dramaturgy, scene: Scene) -> str:
    """ダウンロードするときの名前(scene-01-題.mp3)。番号は作品を通した並び(幕が変わっても続ける。1から)。"""
    ids = [s.id for _, _, _, s in _scenes(dramaturgy)]
    digits = max(2, len(str(len(ids))))
    title = _UNSAFE_IN_FILENAME.sub("_", (scene.title or "").strip())[:_MAX_TITLE_LENGTH].strip(" .")
    return f"scene-{ids.index(scene.id) + 1:0{digits}d}" + (f"-{title}" if title else "") + EXTENSION


def _scene_info(
    layout: ProjectLayout,
    dramaturgy: Dramaturgy,
    language: scene_recorder.RecordingLanguage,
    act_number: int,
    scene_number: int,
    scene: Scene,
    finder: Optional[ReadingFinder] = None,
) -> RecordingSceneInfo:
    recording = recording_store.find_recording(layout, dramaturgy.id, language.code, scene.id)
    return RecordingSceneInfo(
        scene_id=scene.id,
        act_number=act_number,
        scene_number=scene_number,
        title=scene.title,
        line_count=len(scene.script.lines),
        problems=scene_recorder.scene_problems(dramaturgy, scene, language),
        notices=scene_recorder.scene_notices(dramaturgy, scene, language),
        readings=scene_recorder.scene_readings(dramaturgy, scene, language, finder),
        recorded=recording is not None,
        recorded_at=recording.recorded_at if recording else None,
        size=recording.size if recording else None,
        download_name=_download_name(dramaturgy, scene),
    )


def list_recordings(project_id: str, draft_id: str, dramaturgy_id: str, language: str = "") -> RecordingListResult:
    """作品で作れる言語と、シーンごとの足りないもの・音声の有無。languageが空なら最初の言語。"""
    layout = resolve_layout(project_id)
    dramaturgy = _dramaturgy(layout, draft_id, dramaturgy_id)
    languages = scene_recorder.recording_languages(dramaturgy)
    infos = [RecordingLanguageInfo(code=lang.code, source=lang.source) for lang in languages]
    total = recording_store.count_recordings(layout, dramaturgy.id)
    if not languages:
        return RecordingListResult(languages=[], language=None, scenes=[], recorded_total=total)
    selected = scene_recorder.find_language(dramaturgy, language) if language else languages[0]
    finder = scene_recorder.reading_finder(layout.project_db_path, selected)
    return RecordingListResult(
        languages=infos,
        language=selected.code,
        scenes=[
            _scene_info(layout, dramaturgy, selected, act_number, scene_number, scene, finder)
            for act_number, scene_number, _, scene in _scenes(dramaturgy)
        ],
        recorded_total=total,
    )


def record_scene(project_id: str, request: RecordingCreateRequest) -> RecordingSceneInfo:
    """シーンの音声を作って保存する(あれば上書き)。足りないものがあれば音声合成を呼ばずにValueError。"""
    layout = resolve_layout(project_id)
    project = read_project(layout.root_dir)
    dramaturgy = _dramaturgy(layout, request.draft_id, request.dramaturgy_id)
    language = scene_recorder.find_language(dramaturgy, request.language)
    entry = next((e for e in _scenes(dramaturgy) if e[3].id == request.scene_id), None)
    if entry is None:
        raise ValueError(f"シーンが見つかりません: {request.scene_id}")
    act_number, scene_number, _, scene = entry
    setting = recording_setting_store.read_recording_setting(layout, dramaturgy.id)
    data = scene_recorder.record_scene(project, dramaturgy, scene, language, setting)
    recording_store.save_recording(layout, dramaturgy.id, language.code, scene.id, data)
    finder = scene_recorder.reading_finder(layout.project_db_path, language)
    return _scene_info(layout, dramaturgy, language, act_number, scene_number, scene, finder)


def recording_file(project_id: str, dramaturgy_id: str, language: str, scene_id: str) -> str:
    """シーンの音声のファイルのパス(無ければKeyError)。"""
    recording = recording_store.find_recording(resolve_layout(project_id), dramaturgy_id, language, scene_id)
    if recording is None:
        raise KeyError(f"音声がありません: {language}/{scene_id}")
    return recording.path


def export_recordings(project_id: str, draft_id: str, dramaturgy_id: str, language: str) -> str:
    """作品の今のシーンの、その言語の音声をまとめたzip(一時ファイルのパス。消すのは呼び出し側)。音声が1つも無ければKeyError。"""
    layout = resolve_layout(project_id)
    dramaturgy = _dramaturgy(layout, draft_id, dramaturgy_id)
    entries: list[tuple[str, str]] = []
    for _, _, _, scene in _scenes(dramaturgy):
        recording = recording_store.find_recording(layout, dramaturgy.id, language, scene.id)
        if recording is not None:
            entries.append((_download_name(dramaturgy, scene), recording.path))
    if not entries:
        raise KeyError(f"音声がありません: {language}")
    fd, zip_path = tempfile.mkstemp(prefix="aidc-recordings-", suffix=".zip")
    try:
        with os.fdopen(fd, "wb") as out:
            write_recording_archive(entries, out)
    except BaseException:
        os.remove(zip_path)
        raise
    return zip_path


def delete_recordings(project_id: str, dramaturgy_id: str) -> RecordingResetResult:
    """作品の音声を、すべての言語の分まで消す(Reset Recordings。取り消せない)。"""
    return RecordingResetResult(deleted=recording_store.delete_recordings(resolve_layout(project_id), dramaturgy_id))


def _setting_info(dramaturgy: Dramaturgy, setting: RecordingSetting) -> RecordingSettingInfo:
    profiles = {c.cast_id: c.profile for c in setting.casts}
    return RecordingSettingInfo(
        common=setting.common,
        casts=[
            CastVoiceProfileInfo(cast_id=c.id, name=c.character.name, profile=profiles.get(c.id, ""))
            for c in dramaturgy.casts
        ],
    )


def get_recording_setting(project_id: str, draft_id: str, dramaturgy_id: str) -> RecordingSettingInfo:
    """作品の音声の共通設定(保存していなければ既定の値)。配役は下書きの今のもの。"""
    layout = resolve_layout(project_id)
    dramaturgy = _dramaturgy(layout, draft_id, dramaturgy_id)
    return _setting_info(dramaturgy, recording_setting_store.read_recording_setting(layout, dramaturgy_id))


def save_recording_setting(project_id: str, dramaturgy_id: str, setting: RecordingSetting) -> RecordingSetting:
    """音声の共通設定を保存する(空の指示は省く。すべて既定なら設定を消す)。英語でない指示はValueError。"""
    layout = resolve_layout(project_id)
    saved = RecordingSetting(
        common=setting.common.strip(),
        casts=[CastVoiceProfile(cast_id=c.cast_id, profile=c.profile.strip()) for c in setting.casts if c.profile.strip()],
    )
    check_english([saved.common, *(c.profile for c in saved.casts)])
    recording_setting_store.write_recording_setting(layout, dramaturgy_id, saved)
    return saved


def suggest_recording_setting(
    project_id: str, dramaturgy_id: str, request: RecordingSettingSuggestRequest
) -> RecordingSettingSuggestResult:
    """配役と、人物の設定のうち声に影響するものから、音声の共通設定を生成AIに提案させる(保存はしない)。"""
    layout = resolve_layout(project_id)
    dramaturgy = _dramaturgy(layout, request.draft_id, dramaturgy_id)
    outcome = recording_setting_suggester.suggest_recording_setting(
        read_project(layout.root_dir), dramaturgy, request.current
    )
    return RecordingSettingSuggestResult(setting=_setting_info(dramaturgy, outcome.setting), warnings=outcome.warnings)
