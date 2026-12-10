# core/infra/store/workspace_store.py
"""
プロジェクトを置く基準フォルダ(プロジェクトに属さない、利用者の環境の設定)の読み書き。

~/.aidc/workspace.yaml(AIDC_WORKSPACE_PATHで変更可)に`base_dir`を持つ。無ければ既定(~/AIDC_Projects)。
テストはWORKSPACE_PATH・DEFAULT_BASE_DIRをtmp_path配下へ差し替える(tests/conftest.py)。
"""

import os
from typing import Optional

import yaml

WORKSPACE_PATH = os.environ.get(
    "AIDC_WORKSPACE_PATH",
    os.path.join(os.path.expanduser("~"), ".aidc", "workspace.yaml"),
)
DEFAULT_BASE_DIR = os.path.join(os.path.expanduser("~"), "AIDC_Projects")


def _load() -> dict:
    if not os.path.exists(WORKSPACE_PATH):
        return {}
    with open(WORKSPACE_PATH, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def load_base_dir() -> str:
    return _load().get("base_dir") or DEFAULT_BASE_DIR


def save_base_dir(base_dir: Optional[str]) -> None:
    """基準フォルダを保存する(Noneなら既定に戻す)。"""
    data = _load()
    if base_dir:
        data["base_dir"] = os.path.abspath(base_dir)
    else:
        data.pop("base_dir", None)
    os.makedirs(os.path.dirname(WORKSPACE_PATH), exist_ok=True)
    with open(WORKSPACE_PATH, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, allow_unicode=True, sort_keys=False, default_flow_style=False)
