# core/infra/store/production_report_store.py
"""
制作報告書と基本情報の固定項目(core.schema.formats.production_report)のJSONのファイルの読み書き。
置き場所は<プロジェクト>/reports/<作品のid>/(report_001.json…・profile.json)。書き込みは一時ファイルから置き換える。
"""

import json
import os
import re
from typing import Optional

from core.infra.store.change_log_store import change_log_path
from core.project.project import ProjectLayout
from core.schema.formats.production_report import ProductionReport, ReportProfile

PROFILE_FILENAME = "profile.json"
_REPORT_FILE = re.compile(r"report_(\d{3,})\.json")


def _dir(layout: ProjectLayout, dramaturgy_id: str) -> str:
    return os.path.dirname(change_log_path(layout, dramaturgy_id))  # 作品の識別子の検査も兼ねる


def _write(path: str, data: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".part"
    with open(temp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(temp, path)


def report_numbers(layout: ProjectLayout, dramaturgy_id: str) -> list[int]:
    folder = _dir(layout, dramaturgy_id)
    if not os.path.isdir(folder):
        return []
    return sorted(int(m.group(1)) for name in os.listdir(folder) if (m := _REPORT_FILE.fullmatch(name)))


def _report_path(layout: ProjectLayout, dramaturgy_id: str, number: int) -> str:
    return os.path.join(_dir(layout, dramaturgy_id), f"report_{number:03d}.json")


def read_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> Optional[ProductionReport]:
    path = _report_path(layout, dramaturgy_id, number)
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return ProductionReport.model_validate(json.load(f))


def write_report(layout: ProjectLayout, report: ProductionReport) -> None:
    _write(_report_path(layout, report.dramaturgy_id, report.number), report.model_dump())


def delete_report(layout: ProjectLayout, dramaturgy_id: str, number: int) -> None:
    os.remove(_report_path(layout, dramaturgy_id, number))


def read_profile(layout: ProjectLayout, dramaturgy_id: str) -> ReportProfile:
    path = os.path.join(_dir(layout, dramaturgy_id), PROFILE_FILENAME)
    if not os.path.exists(path):
        return ReportProfile(dramaturgy_id=dramaturgy_id)
    with open(path, encoding="utf-8") as f:
        return ReportProfile.model_validate(json.load(f))


def write_profile(layout: ProjectLayout, profile: ReportProfile) -> None:
    _write(os.path.join(_dir(layout, profile.dramaturgy_id), PROFILE_FILENAME), profile.model_dump())
