# core/service/process/edit/dramaturgy_copier.py
"""
作品(Dramaturgy)のコピー(2026-12-17ユーザー指示)。同じ企画・前提・指示・事実のまま、登場する人物を替えた別の作品を作るためのもの。
下書きの作品を写し、別の作品として同じ下書きに足す(元の作品は変えない)。

- 写さないもの: 台詞(script)・演出付きの原稿(elements。言語ごとの訳文も原稿が持つ)・シーンのあらすじ。どれも人物の語り口に
  依存するので、新しい人物で作り直す。
- 残すもの: それ以外のすべて。シーンは殻(題・順番・場所・時期・状況・想定再生時間)として残る。
- 作品が所有するもの(幕・シーン・配役・エージェント等)には新しい識別子が付く。人物・人物関係・時点は、プロジェクトのものを元の作品と
  共有する。場所と移動は、他の作品からの場所の取り込みと同じく複製する(作品ごとに案内すること等を変えられる)。
- 作品モデルの外にあるもの(音声とその共通設定・AI Editorの会話・制作報告書と変更の記録・地図の補助情報のDataset)は写さない。
"""

import copy
from collections.abc import Iterator
from typing import Any

import yaml

from core.model.identifier import new_id
from core.service.process.edit import drama_draft_editor
from core.service.process.edit.geodata_importer import load_dramaturgy

_KEY_PREFIX = "copy_"  # 下書きのkeyは種類と通し番号(act_001等)で振られるので、これを付ければ重ならない
_DROPPED_FROM_SCENE = ("synopsis", "script", "elements")
_DUPLICATED_SECTIONS = ("locations", "site_flows")  # 参照を共有せず、複製するもの


class DramaturgyCopyResult:
    """revisionは下書きの履歴の番号、dramaturgy_idは新しい作品の識別子。"""

    def __init__(self, revision: int, dramaturgy_id: str):
        self.revision: int = revision
        self.dramaturgy_id: str = dramaturgy_id


def copy_dramaturgy(db_path: str, draft_id: str, dramaturgy_id: str, title: str) -> DramaturgyCopyResult:
    """下書きの作品dramaturgy_idを写した、題がtitleの作品を下書きに足す。題が空・作品が無ければValueError。"""
    title = title.strip()
    if not title:
        raise ValueError("新しい作品の題がありません")
    content, source = load_dramaturgy(db_path, draft_id, dramaturgy_id)
    patch = build_copy_patch(content, source, title)
    revision = drama_draft_editor.edit_draft(
        db_path, draft_id, yaml.safe_dump(patch, allow_unicode=True, sort_keys=False)
    )
    return DramaturgyCopyResult(revision, patch["dramaturgies"][0]["id"])


def build_copy_patch(content: dict[str, Any], source: dict[str, Any], title: str) -> dict[str, Any]:
    """作品sourceの写しと、その場所・移動の複製を足す部分YAML。"""
    work = copy.deepcopy(source)
    for act in work.get("acts", []):
        for scene in act.get("scenes", []):
            for name in _DROPPED_FROM_SCENE:
                scene.pop(name, None)
    patch: dict[str, Any] = {"dramaturgies": [work]}
    for section in _DUPLICATED_SECTIONS:
        used = {ref["ref"] for ref in source.get(section, [])}
        patch[section] = [copy.deepcopy(item) for item in content.get(section, []) if item["key"] in used]

    # 写した要素のkeyを付け替え、識別子を外す(読み込むときに新しいものが付く)。写した要素への参照も付け替え、
    # 写していないもの(人物・人物関係・時点)への参照はそのままにする
    copied_keys: set[str] = set()
    for node in _nodes(patch):
        node.pop("id", None)
        if "key" in node:
            copied_keys.add(node["key"])
            node["key"] = _KEY_PREFIX + node["key"]
    for node in _nodes(patch):
        if node.get("ref") in copied_keys:
            node["ref"] = _KEY_PREFIX + node["ref"]
    work["id"] = new_id()
    work["title"] = title
    return patch


def _nodes(value: Any) -> Iterator[dict[str, Any]]:
    """中にあるすべての対応表。"""
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from _nodes(child)
