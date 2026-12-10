# core/infra/store/change_log_store.py
"""
変更の記録(core.schema.formats.change_log)のJSONのファイルの読み書き。置き場所は<プロジェクト>/reports/<作品のid>/change_log.json。
書き込みは一時ファイルに書いてから置き換える(途中で止まっても壊れたファイルを残さない)。
"""

import json
import os
import re

from core.project.project import ProjectLayout
from core.schema.formats.change_log import ChangeLog

FILENAME = "change_log.json"


def change_log_path(layout: ProjectLayout, dramaturgy_id: str) -> str:
    if not re.fullmatch(r"[0-9A-Za-z-]+", dramaturgy_id):
        raise ValueError(f"作品の識別子が正しくありません: {dramaturgy_id}")
    return os.path.join(layout.reports_dir, dramaturgy_id, FILENAME)


def read_change_log(layout: ProjectLayout, dramaturgy_id: str) -> ChangeLog:
    """無ければ空の記録。"""
    path = change_log_path(layout, dramaturgy_id)
    if not os.path.exists(path):
        return ChangeLog(dramaturgy_id=dramaturgy_id)
    with open(path, encoding="utf-8") as f:
        return ChangeLog.model_validate(json.load(f))


def write_change_log(layout: ProjectLayout, log: ChangeLog) -> None:
    path = change_log_path(layout, log.dramaturgy_id)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".part"
    with open(temp, "w", encoding="utf-8") as f:
        json.dump(log.model_dump(), f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(temp, path)
