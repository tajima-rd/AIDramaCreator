# core/service/api/workspace.py
"""
プロジェクトを置く基準フォルダと、サーバーのPCのフォルダの一覧(ブラウザからプロジェクトの場所を選ぶため)の公開API。
処理はcore.service.process.edit.workspace_editor。プロジェクトに属さない(~/.aidc/workspace.yaml)。

エラーは例外で返す: 一覧にできない・作れないフォルダはValueError。
"""

import os
from typing import Optional

from core.infra.store import workspace_store
from core.schema import (
    FolderEntryInfo,
    FolderListResult,
    FolderShortcut,
    WorkspaceInfo,
    WorkspaceUpdateRequest,
)
from core.service.process.edit import workspace_editor


def get_workspace() -> WorkspaceInfo:
    base_dir = workspace_store.load_base_dir()
    return WorkspaceInfo(
        base_dir=base_dir,
        default_base_dir=workspace_store.DEFAULT_BASE_DIR,
        separator=os.sep,
        shortcuts=[FolderShortcut(label=label, path=path) for label, path in workspace_editor.shortcuts(base_dir)],
    )


def update_workspace(request: WorkspaceUpdateRequest) -> WorkspaceInfo:
    workspace_editor.set_base_dir(request.base_dir)
    return get_workspace()


def list_folders(path: Optional[str] = None) -> FolderListResult:
    listing = workspace_editor.list_folder(path)
    return FolderListResult(
        path=listing.path,
        parent=listing.parent,
        is_project=listing.is_project,
        entries=[FolderEntryInfo(name=e.name, path=e.path, is_project=e.is_project) for e in listing.entries],
    )
