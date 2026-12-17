# core/infra/store/recording_setting_store.py
"""
音声の共通設定(core.schema.formats.recording_setting)のYAMLのファイルの読み書き。置き場所は<プロジェクト>/recordings/<作品のid>.yaml
(音声のフォルダ<作品のid>/の外。音声をすべて消しても設定は残る)。書き込みは一時ファイルに書いてから置き換える。
"""

import os
import re

import yaml

from core.project.project import ProjectLayout
from core.schema.formats.recording_setting import RecordingSetting


def recording_setting_path(layout: ProjectLayout, dramaturgy_id: str) -> str:
    if not re.fullmatch(r"[0-9A-Za-z_-]+", dramaturgy_id):
        raise ValueError(f"作品の識別子が正しくありません: {dramaturgy_id}")
    return os.path.join(layout.recordings_dir, dramaturgy_id + ".yaml")


def read_recording_setting(layout: ProjectLayout, dramaturgy_id: str) -> RecordingSetting:
    """無ければ既定の設定(指示は空、自由度は標準)。手で直したファイルの形が誤っていればValueError。"""
    path = recording_setting_path(layout, dramaturgy_id)
    if not os.path.exists(path):
        return RecordingSetting()
    with open(path, encoding="utf-8") as f:
        try:
            return RecordingSetting.model_validate(yaml.safe_load(f) or {})
        except (yaml.YAMLError, ValueError) as exc:
            raise ValueError(f"音声の共通設定のファイルを読めません({path}): {exc}") from exc


def write_recording_setting(layout: ProjectLayout, dramaturgy_id: str, setting: RecordingSetting) -> None:
    """書き出す(あれば上書き)。既定のままの設定なら、ファイルを消す。"""
    path = recording_setting_path(layout, dramaturgy_id)
    if setting == RecordingSetting():
        if os.path.exists(path):
            os.remove(path)
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".part"
    with open(temp, "w", encoding="utf-8") as f:
        yaml.safe_dump(setting.model_dump(), f, allow_unicode=True, sort_keys=False)
    os.replace(temp, path)
