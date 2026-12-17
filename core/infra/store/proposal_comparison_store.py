# core/infra/store/proposal_comparison_store.py
"""
企画書との比較の途中経過(core.schema.formats.proposal_comparison)のJSONの読み書き。置き場所は
<プロジェクト>/reports/<作品のid>/proposal_comparison.json。書き込みは一時ファイルに書いてから置き換える。
"""

import json
import os
from typing import Optional

from core.infra.store.change_log_store import change_log_path
from core.project.project import ProjectLayout
from core.schema.formats.proposal_comparison import ComparisonRun

FILENAME = "proposal_comparison.json"


def _path(layout: ProjectLayout, dramaturgy_id: str) -> str:
    """変更の記録と同じフォルダ(作品の識別子の検査も同じ)。"""
    return os.path.join(os.path.dirname(change_log_path(layout, dramaturgy_id)), FILENAME)


def read_run(layout: ProjectLayout, dramaturgy_id: str) -> Optional[ComparisonRun]:
    path = _path(layout, dramaturgy_id)
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return ComparisonRun.model_validate(json.load(f))


def write_run(layout: ProjectLayout, run: ComparisonRun) -> None:
    path = _path(layout, run.dramaturgy_id)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".part"
    with open(temp, "w", encoding="utf-8") as f:
        json.dump(run.model_dump(), f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(temp, path)


def delete_run(layout: ProjectLayout, dramaturgy_id: str) -> None:
    path = _path(layout, dramaturgy_id)
    if os.path.exists(path):
        os.remove(path)
