# core/service/process/genai/recording_setting_suggester.py
"""
音声の共通設定の自動設定(Dramaturgy EditorのRecordingタブ。docs/architecture.md 8節)。

作品の配役と、その人物の設定のうち声に影響するものから、全シーンに共通の声の指示(英語)を生成AIに提案させる。提案を返すだけで、
保存はしない(利用者が画面で確かめて直してから保存する)。
"""

from core.genai import Message, TextConfig
from core.model.drama import Dramaturgy
from core.project.project import Project
from core.prompt import recording_setting as prompts
from core.schema.formats.recording_setting import CastVoiceProfile, RecordingSetting
from core.service.process.genai.generator_builder import build_task_text_generator
from core.service.process.genai.usage_recorder import recorded_usage

MAX_OUTPUT_TOKENS = 8192


class SuggestionOutcome:
    def __init__(self, setting: RecordingSetting, warnings: list[str]):
        self.setting: RecordingSetting = setting
        self.warnings: list[str] = warnings


def suggest_recording_setting(project: Project, dramaturgy: Dramaturgy, current: RecordingSetting) -> SuggestionOutcome:
    """今の設定(current。画面の未保存の入力でもよい)を踏まえた提案。配役が無ければValueError。生成AIの失敗はその例外のまま。"""
    casts = list(dramaturgy.casts)
    if not casts:
        raise ValueError("この作品には配役がありません(AI EditorのCastingで決められます)。")
    generator = build_task_text_generator(project, prompts.TASK, TextConfig(max_output_tokens=MAX_OUTPUT_TOKENS))
    # 提案の無い配役は、今の値を残す
    profiles = {c.cast_id: c.profile for c in current.casts}
    with recorded_usage(project.layout.project_db_path, dramaturgy.id, prompts.TASK):
        reply = generator.generate_structured(
            [Message(role="user", text=prompts.suggestion_context(dramaturgy, casts, current.common, profiles))],
            prompts.RecordingSettingReply,
            system_instruction=prompts.suggestion_prompt(),
        )
    warnings = [w for w in reply.warnings if w.strip()]
    suggested = set()
    for item in reply.casts:
        if 1 <= item.number <= len(casts) and item.profile.strip():
            profiles[casts[item.number - 1].id] = item.profile.strip()
            suggested.add(item.number)
    missing = [c.character.name for n, c in enumerate(casts, start=1) if n not in suggested]
    if missing:
        warnings.append(f"「{'」「'.join(missing)}」の声の基準は提案されませんでした。")
    setting = RecordingSetting(
        common=reply.common.strip(),
        casts=[CastVoiceProfile(cast_id=c.id, profile=profiles.get(c.id, "")) for c in casts],
    )
    return SuggestionOutcome(setting, warnings)
