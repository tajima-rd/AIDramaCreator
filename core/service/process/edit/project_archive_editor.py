# core/service/process/edit/project_archive_editor.py
"""
プロジェクトの持ち運び(zipの書き出し・取り込み。docs/architecture.md 8節)。

取り込みの規則:
- zipの中のproject.yamlは、zipの直下か、ただ1つのフォルダの直下にあること
- 展開先は基準フォルダの下。名前はzipの中のフォルダ名(無ければプロジェクトの名前)で、同じ名前があれば「名前 (2)」等にする
- 同じproject_idが別の場所(project.yamlが在る所)で登録済みなら、modeで選んでもらう(無ければProjectConflictError):
  replace=登録を取り込んだほうに付け替える(元のフォルダは消さない。一覧から外れるだけ)、copy=新しいproject_idの別のプロジェクトにする
- 展開は基準フォルダの中の一時フォルダで行い、済んでから名前を付ける(途中で失敗しても半端なプロジェクトを残さない)
"""

import os
import re
import shutil
import sqlite3
import tempfile
from typing import BinaryIO, Literal, Optional

from core.infra.io.project_archive_converter import extract_project_archive, write_project_archive
from core.infra.store import project_registry_store
from core.infra.store.project_file_store import read_project, write_project
from core.model.identifier import new_id
from core.project.project import (
    PROJECT_DB_FILENAME,
    PROJECT_YAML_FILENAME,
    Project,
    ProjectConflictError,
    ProjectLayout,
)

ImportMode = Literal["replace", "copy"]


class ImportOutcome:
    """取り込んだプロジェクト。replaced_pathは登録を付け替える前の場所(付け替えていなければNone)。"""

    def __init__(self, project: Project, replaced_path: Optional[str] = None, copied: bool = False):
        self.project: Project = project
        self.replaced_path: Optional[str] = replaced_path
        self.copied: bool = copied


def export_project_archive(layout: ProjectLayout) -> str:
    """プロジェクトの一式のzipを一時ファイルに書き、そのパスを返す(消すのは呼び出し側)。"""
    fd, zip_path = tempfile.mkstemp(prefix="aidc-export-", suffix=".zip")
    snapshot = None
    try:
        if os.path.isfile(layout.project_db_path):
            snapshot = zip_path + ".db"
            source = sqlite3.connect(layout.project_db_path)
            target = sqlite3.connect(snapshot)
            try:
                source.backup(target)  # 書き込みの途中を写さない
            finally:
                target.close()
                source.close()
        with os.fdopen(fd, "wb") as out:
            top = os.path.basename(os.path.normpath(layout.root_dir)) or "project"
            write_project_archive(layout.root_dir, out, top, PROJECT_DB_FILENAME, snapshot)
    except BaseException:
        os.remove(zip_path)
        raise
    finally:
        if snapshot and os.path.exists(snapshot):
            os.remove(snapshot)
    return zip_path


def registered_path(project_id: str) -> Optional[str]:
    """project_idが登録済みで、その場所にプロジェクトが実在すればその場所。"""
    entry = project_registry_store.load_registry().get(project_id)
    if entry and os.path.isfile(os.path.join(entry["path"], PROJECT_YAML_FILENAME)):
        return entry["path"]
    return None


def registered_elsewhere(project_id: str, path: str) -> Optional[str]:
    """project_idが、pathとは別の、実在するプロジェクトの場所で登録済みならその場所。"""
    existing = registered_path(project_id)
    return existing if existing and os.path.abspath(existing) != os.path.abspath(path) else None


def import_project_archive(source: BinaryIO, base_dir: str, mode: Optional[ImportMode] = None) -> ImportOutcome:
    """zipを基準フォルダの下に展開して登録する。zipの誤りはValueError、同じプロジェクトの登録はProjectConflictError。"""
    os.makedirs(base_dir, exist_ok=True)
    staging = tempfile.mkdtemp(prefix=".aidc-import-", dir=base_dir)
    try:
        extract_project_archive(source, staging)
        root, folder_name = _project_root(staging)
        try:
            project = read_project(root)
        except Exception as exc:
            raise ValueError(f"zipの中のproject.yamlを読めません: {exc}") from exc
        existing = registered_path(project.project_id)  # 展開先は必ず新しいフォルダなので、登録済みなら別の場所
        if existing and mode is None:
            raise ProjectConflictError(project.project_id, project.name, existing)
        dest = _unique_dir(base_dir, folder_name or _safe_name(project.name))
        os.rename(root, dest)
        project = read_project(dest)
        copied = bool(existing) and mode == "copy"
        if copied:
            project.project_id = new_id()
            write_project(project)
        project_registry_store.register_project(project.project_id, dest)
        return ImportOutcome(project, existing if existing and mode == "replace" else None, copied)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def _project_root(staging: str) -> tuple[str, Optional[str]]:
    """展開したzipの中のプロジェクトのフォルダと、zipの中のフォルダ名(直下にあったならNone)。"""
    if os.path.isfile(os.path.join(staging, PROJECT_YAML_FILENAME)):
        return staging, None
    names = [n for n in os.listdir(staging) if not n.startswith(".")]
    if len(names) == 1 and os.path.isfile(os.path.join(staging, names[0], PROJECT_YAML_FILENAME)):
        return os.path.join(staging, names[0]), names[0]
    raise ValueError("zipの中にプロジェクト(project.yaml)が見つかりません。プロジェクトのフォルダをまるごとzipにしたものを選んでください。")


def _safe_name(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(" .") or "project"


def _unique_dir(base_dir: str, name: str) -> str:
    candidate = os.path.join(base_dir, name)
    number = 2
    while os.path.exists(candidate):
        candidate = os.path.join(base_dir, f"{name} ({number})")
        number += 1
    return candidate
