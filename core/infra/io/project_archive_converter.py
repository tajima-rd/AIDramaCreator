# core/infra/io/project_archive_converter.py
"""
プロジェクトのディレクトリと、持ち運び用のzip(USB等で別の環境へ移す)との変換。

- 書き出し: zipの中は「<フォルダ名>/」の下にプロジェクトの一式。SQLite(project.db)は、書き込みの途中を写さないよう、
  呼び出し側が作った写し(db_snapshot)を入れる。SQLiteの一時ファイル(-journal・-wal・-shm)は入れない
- 読み込み: 安全に展開する(絶対パス・`..`・シンボリックリンクは断る。展開後の合計の大きさ・ファイル数に上限)。
  macOSの`__MACOSX/`・`.DS_Store`は捨てる。UTF-8の印の無い名前(古いWindowsのzip)はCP932として読む
"""

import os
import shutil
import stat
import zipfile
from typing import BinaryIO, Optional

MAX_EXTRACTED_BYTES = 20 * 1024**3
MAX_ENTRIES = 200_000
SQLITE_SIDE_SUFFIXES = ("-journal", "-wal", "-shm")
JUNK_NAMES = {".DS_Store", "Thumbs.db"}


def write_project_archive(root_dir: str, out: BinaryIO, top_name: str, db_name: str, db_snapshot: Optional[str]) -> None:
    """root_dirの一式をzipにしてoutへ書く。db_nameのファイルはdb_snapshot(写し)で置き換える。"""
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
        for current, dirs, files in os.walk(root_dir):
            dirs.sort()
            rel_dir = os.path.relpath(current, root_dir)
            for filename in sorted(files):
                if filename in JUNK_NAMES or any(filename == db_name + s for s in SQLITE_SIDE_SUFFIXES):
                    continue
                source = os.path.join(current, filename)
                rel = filename if rel_dir == "." else os.path.join(rel_dir, filename)
                if rel == db_name and db_snapshot:
                    source = db_snapshot
                if os.path.islink(source):
                    continue
                archive.write(source, "/".join([top_name, *rel.split(os.sep)]))


def extract_project_archive(source: BinaryIO, dest_dir: str) -> None:
    """zipを空のdest_dirへ展開する。zipでない・危ない中身ならValueError。"""
    if not zipfile.is_zipfile(source):
        raise ValueError("zipファイルではありません。")
    source.seek(0)
    with zipfile.ZipFile(source) as archive:
        infos = archive.infolist()
        if len(infos) > MAX_ENTRIES:
            raise ValueError(f"zipの中のファイルが多すぎます(上限{MAX_ENTRIES}個)。")
        if sum(i.file_size for i in infos) > MAX_EXTRACTED_BYTES:
            raise ValueError(f"zipを展開すると大きすぎます(上限{MAX_EXTRACTED_BYTES // 1024**3}GB)。")
        for info in infos:
            parts = _safe_parts(info)
            if parts is None:
                continue
            target = os.path.join(dest_dir, *parts)
            if info.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with archive.open(info) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)


def _safe_parts(info: zipfile.ZipInfo) -> Optional[list[str]]:
    """展開先の相対パスの部品。捨てる項目はNone、危ない項目はValueError。"""
    name = info.filename
    if not info.flag_bits & 0x800:  # UTF-8の印が無い: 古いWindowsのzip(CP932)のことが多い
        try:
            name = name.encode("cp437").decode("cp932")
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
    name = name.replace("\\", "/")
    if name.startswith("/") or (len(name) > 1 and name[1] == ":"):
        raise ValueError(f"zipに絶対パスの項目があります: {info.filename}")
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if ".." in parts:
        raise ValueError(f"zipに親のフォルダを指す項目があります: {info.filename}")
    if stat.S_ISLNK(info.external_attr >> 16):
        raise ValueError(f"zipにシンボリックリンクがあります: {info.filename}")
    if not parts or parts[0] == "__MACOSX" or parts[-1] in JUNK_NAMES:
        return None
    return parts
