# core/service/process/edit/workspace_editor.py
"""
プロジェクトを置く場所を、ブラウザから選ぶための手順(docs/architecture.md 8節)。

ブラウザは選んだフォルダのパスをページに教えないので、サーバーのPCのフォルダをサーバーが一覧にして返す。
一覧はサーバーのPCのもの(ブラウザを別のPCで開いても、そのPCのフォルダ・USBは見えない。持ち運びはzipの取り込み)。
起点(shortcuts)は、基準フォルダ・ホーム・リポジトリのProject/(実験用)・USB等の取り外せる媒体。
"""

import os
import string
import sys
from typing import Optional

from core.infra.store import workspace_store
from core.project.project import PROJECT_YAML_FILENAME

_REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
REPO_PROJECT_DIR = os.path.join(_REPO_ROOT, "Project")


class FolderEntry:
    def __init__(self, name: str, path: str, is_project: bool):
        self.name: str = name
        self.path: str = path
        self.is_project: bool = is_project


class FolderListing:
    """pathの中のフォルダ(隠しフォルダは除く)。parentは1つ上(根ならNone)。"""

    def __init__(self, path: str, parent: Optional[str], is_project: bool, entries: list[FolderEntry]):
        self.path: str = path
        self.parent: Optional[str] = parent
        self.is_project: bool = is_project
        self.entries: list[FolderEntry] = entries


def is_project_dir(path: str) -> bool:
    return os.path.isfile(os.path.join(path, PROJECT_YAML_FILENAME))


def set_base_dir(base_dir: Optional[str]) -> str:
    """基準フォルダを変える(空なら既定に戻す)。無ければ作る。"""
    path = os.path.abspath(os.path.expanduser(base_dir.strip())) if base_dir and base_dir.strip() else None
    target = path or workspace_store.DEFAULT_BASE_DIR
    if os.path.exists(target) and not os.path.isdir(target):
        raise ValueError(f"フォルダではありません: {target}")
    try:
        os.makedirs(target, exist_ok=True)
    except OSError as exc:
        raise ValueError(f"フォルダを作れません: {target}({exc.strerror})") from exc
    workspace_store.save_base_dir(path)
    return target


def list_folder(path: Optional[str]) -> FolderListing:
    """pathの中のフォルダ。pathが空なら基準フォルダ(無ければ作る)。"""
    if not path or not path.strip():
        path = workspace_store.load_base_dir()
        os.makedirs(path, exist_ok=True)
    path = os.path.abspath(os.path.expanduser(path.strip()))
    if not os.path.isdir(path):
        raise ValueError(f"フォルダが見つかりません: {path}")
    try:
        names = os.listdir(path)
    except OSError as exc:
        raise ValueError(f"フォルダを読めません: {path}({exc.strerror})") from exc
    entries = []
    for name in sorted(names, key=str.casefold):
        full = os.path.join(path, name)
        if name.startswith(".") or not os.path.isdir(full):
            continue
        entries.append(FolderEntry(name, full, is_project_dir(full)))
    parent = os.path.dirname(path)
    return FolderListing(path, parent if parent != path else None, is_project_dir(path), entries)


def shortcuts(base_dir: str) -> list[tuple[str, str]]:
    """フォルダの一覧の起点(表示名, パス)。在るものだけ。"""
    home = os.path.expanduser("~")
    items = [("基準フォルダ", base_dir), ("ホーム", home)]
    if os.path.isdir(REPO_PROJECT_DIR):
        items.append(("実験用(リポジトリのProject/)", REPO_PROJECT_DIR))
    for label, path in _removable_media():
        items.append((f"USB等: {label}", path))
    seen: set[str] = set()
    result = []
    for label, path in items:
        if path not in seen and (os.path.isdir(path) or path == base_dir):
            seen.add(path)
            result.append((label, path))
    return result


def _removable_media() -> list[tuple[str, str]]:
    """取り外せる媒体(USBメモリ等)のフォルダ。Linuxは/media・/run/media・/mntの下にマウントされている所。"""
    if sys.platform == "win32":
        return [(f"{d}:", f"{d}:\\") for d in string.ascii_uppercase if d not in "AC" and os.path.isdir(f"{d}:\\")]
    if sys.platform == "darwin":
        try:
            names = sorted(os.listdir("/Volumes"))
        except OSError:
            return []
        paths = [os.path.join("/Volumes", n) for n in names if not n.startswith(".")]
        return [(os.path.basename(p), p) for p in paths if os.path.isdir(p) and os.path.realpath(p) != "/"]
    try:
        with open("/proc/mounts", encoding="utf-8") as f:
            points = [line.split()[1].encode().decode("unicode_escape").encode("latin-1").decode("utf-8", "replace") for line in f]
    except OSError:
        return []
    prefixes = ("/media/", "/run/media/", "/mnt/")
    return [(os.path.basename(p), p) for p in sorted(set(points)) if p.startswith(prefixes) and os.path.isdir(p)]
