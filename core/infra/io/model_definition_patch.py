# core/infra/io/model_definition_patch.py
"""
部分YAML(モデル定義YAMLの形で、変えたい部分だけを書いたもの)を、モデル定義(重ね合わせた後の対応表)に重ねる
(docs/database_design.md「部分YAMLの重ね合わせ」)。下書きのApply・直接編集・取り込みが使う。

- 一覧の要素は、idがあればidで、無ければkeyで同じ要素を探して重ねる。無ければ末尾に追加する。
- 同じ場所の値は上書きする。nullを書くと、その属性を消す。
- idもkeyも持たない一覧(_REPLACED_LISTS。作品の中ではcharacters・relationships・locations・site_flows、企画書の中ではcharactersも)は、
  書いた一覧で丸ごと置き換える。
- {id: …, delete: true}(keyでも可)で要素を消す。所有している子も一緒に消える。
- dramaturgy(単数)は、dramaturgiesの1要素として扱う。

ここでは対応表を重ねるだけで、形の検証と参照の解決はしない(重ねた後にmodel_definition_readerで組み立てる)。

取り込み(Import > Model Definition YAML...)のkeyの衝突(key_conflicts・resolve_key_conflicts。2026-12-12ユーザー決定):
重ねる先のkeyは書き出すたびに種類と通し番号(act_001等)で振られるので、別の作品のYAMLのkeyと重なることがある。
- idが重ねる先の要素と同じなら同じ要素。keyは重ねる先のものに合わせる(YAMLの中の参照も)。利用者には聞かない
- idが違う(または無い)のにkeyが同じなら衝突。利用者が要素ごとに選ぶ:
  YAML優先(yaml)=YAMLの要素で、同じkeyの既存の要素を上書きする(既存のidを保つ)。
  DB優先(db)=既存の要素はそのまま。YAMLの要素はkeyを付け替えて別の要素として足す(YAMLの中の参照も付け替える)
- 種類は要素を持つ一覧の名前で見分ける(エージェントは職能をまとめてagents)。Apply・直接編集には使わない
  (画面・生成AIは今の中身のkeyで要素を指すため)
"""

import copy
from typing import Any, Optional

# idもkeyも持たない要素の一覧(書いた一覧で丸ごと置き換える)。rules・prohibitions・tasksはエージェントとそのタスクの
# 一覧(タスクはcodeで特定するが、一覧ごと送る)。translationsは原稿の台詞の言語ごとの訳文、translation_notesは作品の言語ごとの翻訳の方針、voicesは演者の言語ごとの声(どちらも言語で特定するが、一覧ごと送る)。speech_sharesはシーンの配役ごとの話す割合
_REPLACED_LISTS = frozenset(
    {
        "members",
        "involved_relationships",
        "characteristics",
        "features",
        "endings",
        "examples",
        "rules",
        "prohibitions",
        "tasks",
        "translations",
        "translation_notes",
        "voices",
        "speech_shares",
    }
)
# 区画ごとに、丸ごと置き換える一覧(区画の名前→一覧の名前)。作品(dramaturgy)の中のcharacters・relationships・locations・
# site_flowsは参照の一覧(最上位では人物・人物関係・場所・移動そのものの一覧)。企画書(proposal)のcharactersは識別子の無い仮の登場人物
_REPLACED_IN_SECTION = {
    "dramaturgy": frozenset({"characters", "relationships", "locations", "site_flows"}),
    "proposal": frozenset({"characters"}),
}

DELETE = "delete"


def patch_spec(base: dict[str, Any], documents: list[Optional[dict[str, Any]]]) -> dict[str, Any]:
    """baseに部分YAMLの文書を順に重ねた、新しい対応表を返す(baseは変えない。後の文書が上書きする)。"""
    result = _with_dramaturgies(copy.deepcopy(base or {}), "重ねる先")
    for document in documents:
        if document is None:
            continue
        if not isinstance(document, dict):
            raise ValueError("部分YAMLの文書は、区画名をキーにした対応表でなければなりません")
        _patch_map(result, _with_dramaturgies(copy.deepcopy(document), "部分YAML"), "", None)
    return result


def _with_dramaturgies(spec: dict[str, Any], where: str) -> dict[str, Any]:
    """dramaturgy(単数)を、dramaturgiesの先頭の要素にする。"""
    if spec.get("dramaturgy") is not None:
        dramaturgies = spec.get("dramaturgies") or []
        if not isinstance(dramaturgies, list):
            raise ValueError(f"{where}のdramaturgiesは一覧でなければなりません")
        spec["dramaturgies"] = [spec.pop("dramaturgy"), *dramaturgies]
    else:
        spec.pop("dramaturgy", None)
    return spec


def _patch_map(
    target: dict[str, Any], patch: dict[str, Any], path: str, section: Optional[str]
) -> None:
    """sectionは対応表が属する区画("dramaturgy"・"proposal"。それ以外はNone)。"""
    for key, value in patch.items():
        where = f"{path}.{key}" if path else str(key)
        if value is None:
            target.pop(key, None)
        elif isinstance(value, list) and (
            key in _REPLACED_LISTS or key in _REPLACED_IN_SECTION.get(section, frozenset())
        ):
            target[key] = value
        elif isinstance(value, list) and isinstance(target.get(key), list):
            _patch_list(target[key], value, where, key == "dramaturgies")
        elif isinstance(value, list):
            target[key] = []
            _patch_list(target[key], value, where, key == "dramaturgies")
        elif isinstance(value, dict) and isinstance(target.get(key), dict):
            inner = "proposal" if section == "dramaturgy" and key == "proposal" else None
            _patch_map(target[key], value, where, inner)
        else:
            _check_no_delete(value, where)
            target[key] = value


def _patch_list(target: list[Any], items: list[Any], path: str, dramaturgies: bool) -> None:
    """idかkeyで要素を特定して重ねる。特定できなければ末尾に足す。"""
    for item in items:
        if not isinstance(item, dict):
            raise ValueError(f"'{path}' の要素は対応表でなければなりません")
        name = item.get("id") or item.get("key")
        where = f"{path}[{name}]" if name else path
        same = _find(target, item)
        if item.get(DELETE) is True:
            if same is None:
                raise ValueError(f"'{where}' を消そうとしましたが、その要素がありません")
            target.remove(same)
            continue
        item = {key: value for key, value in item.items() if key != DELETE}
        if same is None:
            _check_no_delete(item, where)
            target.append(item)
        else:
            _patch_map(same, item, where, "dramaturgy" if dramaturgies else None)


def _find(items: list[Any], item: dict[str, Any]) -> Optional[dict[str, Any]]:
    """idがあればidで、無ければkeyで同じ要素を探す。"""
    name = "id" if item.get("id") is not None else "key"
    if item.get(name) is None:
        return None
    for existing in items:
        if isinstance(existing, dict) and existing.get(name) == item[name]:
            return existing
    return None


def _check_no_delete(value: Any, where: str) -> None:
    """新しく足す部分の中に、削除の印があってはならない(消す相手がいない)。"""
    if isinstance(value, dict):
        if value.get(DELETE) is True:
            raise ValueError(f"'{where}' の中に削除の印がありますが、消す要素がありません")
        for key, child in value.items():
            _check_no_delete(child, f"{where}.{key}")
    elif isinstance(value, list):
        for child in value:
            _check_no_delete(child, where)


# ---------------------------------------------------------------------------
# 取り込みのkeyの衝突
# ---------------------------------------------------------------------------

PREFER_YAML = "yaml"
PREFER_DB = "db"


class KeyConflict:
    """取り込むYAMLの要素と、重ねる先の別の要素が、同じ種類で同じkeyを持つ。labelは画面に出す名前(題・名前・台詞)。"""

    def __init__(self, kind: str, key: str, existing_id: Optional[str], existing_label: str, imported_id: Optional[str], imported_label: str):
        self.kind: str = kind
        self.key: str = key
        self.existing_id: Optional[str] = existing_id
        self.existing_label: str = existing_label
        self.imported_id: Optional[str] = imported_id
        self.imported_label: str = imported_label


class ImportKeyConflictError(Exception):
    """取り込むYAMLのkeyが重ねる先と衝突し、どちらを優先するかが選ばれていない(選ばれていない衝突を持つ)。"""

    def __init__(self, conflicts: list[KeyConflict]):
        super().__init__(
            "取り込むYAMLのkeyが、下書きの既存の要素と重なっています: "
            + "、".join(f"{c.kind} '{c.key}'" for c in conflicts)
            + "。要素ごとにYAML優先かDB優先かを選んでください"
        )
        self.conflicts: list[KeyConflict] = conflicts


def _label(node: dict[str, Any]) -> str:
    for name in ("title", "name", "label", "text", "synopsis"):
        if isinstance(node.get(name), str) and node[name].strip():
            text = node[name].strip()
            return text if len(text) <= 40 else text[:40] + "…"
    return ""


def _elements(value: Any, field: Optional[str] = None, in_agents: bool = False):
    """keyを持つ要素を(種類, 要素)で返す。種類は要素を持つ一覧・属性の名前(agentsの下はまとめてagents)。"""
    if isinstance(value, dict):
        if field is not None and isinstance(value.get("key"), str):
            yield ("agents" if in_agents else field), value
        for name, child in value.items():
            yield from _elements(child, name, in_agents or name == "agents")
    elif isinstance(value, list):
        for child in value:
            if isinstance(child, dict):
                yield from _elements(child, field, in_agents)


def _refs(value: Any):
    """参照({ref: key})を返す。"""
    if isinstance(value, dict):
        if isinstance(value.get("ref"), str) and "key" not in value:
            yield value
        for child in value.values():
            yield from _refs(child)
    elif isinstance(value, list):
        for child in value:
            yield from _refs(child)


def _index(base: dict[str, Any]) -> tuple[dict[tuple[str, str], dict], dict[tuple[str, str], dict]]:
    by_key: dict[tuple[str, str], dict] = {}
    by_id: dict[tuple[str, str], dict] = {}
    for kind, node in _elements(base):
        by_key[(kind, node["key"])] = node
        if node.get("id"):
            by_id[(kind, str(node["id"]))] = node
    return by_key, by_id


def key_conflicts(base: dict[str, Any], patch: dict[str, Any]) -> list[KeyConflict]:
    """取り込むYAML(patch)を重ねる先(base)に重ねたときの、keyの衝突(YAMLの中の並び順)。"""
    base = _with_dramaturgies(copy.deepcopy(base or {}), "重ねる先")
    patch = _with_dramaturgies(copy.deepcopy(patch or {}), "取り込むYAML")
    by_key, by_id = _index(base)
    conflicts: list[KeyConflict] = []
    for kind, node in _elements(patch):
        same = by_key.get((kind, node["key"]))
        if same is None:
            continue
        imported_id = str(node["id"]) if node.get("id") else None
        if imported_id and (imported_id == str(same.get("id")) or (kind, imported_id) in by_id):
            continue  # idで同じ要素と分かる(keyは重ねる先に合わせる)
        conflicts.append(KeyConflict(kind, node["key"], same.get("id"), _label(same), imported_id, _label(node)))
    return conflicts


def resolve_key_conflicts(base: dict[str, Any], patch: dict[str, Any], choices: dict[tuple[str, str], str]) -> dict[str, Any]:
    """
    取り込むYAML(patch)のkeyを、重ねる先(base)に合わせて直したものを返す(patch_specに渡す前に使う)。
    choicesは(種類, key)→yaml/db。選ばれていない衝突があればImportKeyConflictError(何も変えない)。
    """
    conflicts = key_conflicts(base, patch)
    missing = [c for c in conflicts if choices.get((c.kind, c.key)) not in (PREFER_YAML, PREFER_DB)]
    if missing:
        raise ImportKeyConflictError(missing)
    base = _with_dramaturgies(copy.deepcopy(base or {}), "重ねる先")
    patch = _with_dramaturgies(copy.deepcopy(patch or {}), "取り込むYAML")
    by_key, by_id = _index(base)
    taken = {(kind, key) for kind, key in by_key} | {(kind, node["key"]) for kind, node in _elements(patch)}
    renamed: dict[str, tuple[str, str]] = {}  # YAMLの中の古いkey→(種類, 新しいkey)

    def rename(kind: str, node: dict[str, Any], new_key: str) -> None:
        old = node["key"]
        if old in renamed and renamed[old] != (kind, new_key):
            raise ValueError(f"取り込むYAMLでkey '{old}' が複数の種類に使われているため、付け替えられません。YAMLのkeyを直してください")
        renamed[old] = (kind, new_key)
        node["key"] = new_key

    for kind, node in list(_elements(patch)):
        key = node["key"]
        imported_id = str(node["id"]) if node.get("id") else None
        known = by_id.get((kind, imported_id)) if imported_id else None
        if known is not None:
            if known["key"] != key:
                rename(kind, node, known["key"])  # 同じ要素。keyを重ねる先に合わせる
            continue
        same = by_key.get((kind, key))
        if same is None:
            continue
        if choices[(kind, key)] == PREFER_YAML:
            if same.get("id"):
                node["id"] = same["id"]  # 既存の要素に重ねる(既存のidを保つ)
            else:
                node.pop("id", None)
        else:
            number = 2
            while (kind, f"{key}_{number}") in taken:
                number += 1
            taken.add((kind, f"{key}_{number}"))
            rename(kind, node, f"{key}_{number}")
    for ref in _refs(patch):
        if ref["ref"] in renamed:
            ref["ref"] = renamed[ref["ref"]][1]
    return patch

