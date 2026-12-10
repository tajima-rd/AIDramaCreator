# core/schema/api/project.py
from typing import Optional

from pydantic import BaseModel


class ProjectCreateRequest(BaseModel):
    path: str
    name: str

class ProjectOpenRequest(BaseModel):
    path: str
    replace: bool = False  # 同じproject_idが別の場所で登録済みでも、登録をこちらに付け替えて開く

class ProjectUpdatePathRequest(BaseModel):
    path: str

class ProjectPropertiesUpdateRequest(BaseModel):
    name: str
    server_base_url: str

class ProjectSaveAsRequest(BaseModel):
    path: str
    name: Optional[str] = None

class ProjectInfo(BaseModel):
    protocol_version: str
    project_id: str
    name: str
    created_at: str
    modified_at: str
    server_base_url: str
    path: str

class ProjectListResult(BaseModel):
    projects: list[ProjectInfo]


class ProjectImportResult(BaseModel):
    project: ProjectInfo
    replaced_path: Optional[str] = None  # 登録を付け替える前の場所(そのフォルダは消していない)
    copied: bool = False  # 同じプロジェクトが登録済みだったので、新しいproject_idの別のプロジェクトにした
