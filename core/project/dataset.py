# core/project/dataset.py
"""
プロジェクト内のDataset(datasets/配下のデータ本体(CSV・PDF)と、サイドカーの「データメタデータYAML」)の定義。

データ本体の形式(file_format)はファイル名の拡張子から決まる(FILE_FORMATS)。CSVは表のデータで
分析に使い、PDF・DOCX・XLSXと、テキスト・Markdown・HTML・JSON・XMLは参考資料(生成AIでモデルを作る元になる)。

Datasetはfile_id(filenameに依存しない不変の識別子、project.dbのdataset_registry)で追跡し、
実体はdatasets/配下にfilenameで存在する。データメタデータYAMLは「{CSVファイル名}.yaml」
(拡張子を置き換えず追加する)で、CSVと同じディレクトリに置く。
"""

import os
from typing import Optional

from core.project.project import ProjectLayout

METADATA_SUFFIX = ".yaml"

# 拡張子 → データ本体の形式。ここに無い拡張子は"other"(一覧には出るが、表示・分析はできない)
# (YAMLは、サイドカーのデータメタデータYAMLと見分けられないので扱わない)
FILE_FORMATS = {
    ".csv": "csv",
    ".pdf": "pdf",
    ".docx": "docx",
    ".xlsx": "xlsx",
    ".txt": "txt",
    ".text": "txt",
    ".md": "md",
    ".markdown": "md",
    ".html": "html",
    ".htm": "html",
    ".json": "json",
    ".xml": "xml",
    ".gpkg": "gpkg",
}
MEDIA_TYPES = {
    "csv": "text/csv",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "txt": "text/plain",
    "md": "text/markdown",
    "html": "text/html",
    "json": "application/json",
    "xml": "application/xml",
    "gpkg": "application/geopackage+sqlite3",  # 場所の地図の補助情報(地図の取り込みが作る。2026-10-02)
}
# ブラウザの中で表示できる形式(それ以外はダウンロードさせる)。HTML・XMLは、中のスクリプトがAPIと同じオリジンで動かないよう、
# 必ずダウンロードにする(画面での表示は、Data Viewerが中身の文字列から行う)
INLINE_FORMATS = ("csv", "pdf")


def file_format(filename: str) -> str:
    """ファイル名の拡張子から、データ本体の形式("csv"・"pdf"・"txt"等。無ければ"other")を決める。"""
    return FILE_FORMATS.get(os.path.splitext(filename)[1].lower(), "other")


class DatasetNotFoundError(LookupError):
    """指定したfile_id/filenameのDatasetが見つからない。"""


class DatasetMetadataNotFoundError(LookupError):
    """Dataset本体はあるが、サイドカーのデータメタデータYAMLがまだ無い。"""


def metadata_filename(filename: str) -> str:
    """CSVファイル名から、サイドカーのデータメタデータYAMLのファイル名を決める規則。"""
    return f"{filename}{METADATA_SUFFIX}"


class Dataset:
    """プロジェクト内の1つのDataset。"""

    def __init__(self, filename: str, layout: ProjectLayout, file_id: Optional[str] = None, drama_id: Optional[str] = None):
        self.filename: str = filename
        self.layout: ProjectLayout = layout
        self.file_id: Optional[str] = file_id
        self.drama_id: Optional[str] = drama_id

    @property
    def file_format(self) -> str:
        return file_format(self.filename)

    @property
    def path(self) -> str:
        return os.path.join(self.layout.datasets_dir, self.filename)

    @property
    def metadata_path(self) -> str:
        return os.path.join(self.layout.datasets_dir, metadata_filename(self.filename))
