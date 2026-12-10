# core/schema/api/workspace.py
"""プロジェクトを置く基準フォルダと、サーバーのPCのフォルダの一覧(core.service.api.workspace)のDTO。"""

from typing import Optional

from pydantic import BaseModel


class FolderShortcut(BaseModel):
    label: str  # 基準フォルダ・ホーム・USB等
    path: str


class WorkspaceInfo(BaseModel):
    base_dir: str  # プロジェクトを置く基準フォルダ(作成・取り込みの既定の場所)
    default_base_dir: str
    separator: str  # サーバーのPCのパスの区切り(フォルダ名をつなぐため)
    shortcuts: list[FolderShortcut]


class WorkspaceUpdateRequest(BaseModel):
    base_dir: Optional[str] = None  # 空なら既定に戻す


class FolderEntryInfo(BaseModel):
    name: str
    path: str
    is_project: bool  # project.yamlがある


class FolderListResult(BaseModel):
    path: str
    parent: Optional[str] = None  # 1つ上(根なら無し)
    is_project: bool
    entries: list[FolderEntryInfo]
