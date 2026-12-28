# tests/api/test_dramaturgy_copy.py
"""
作品のコピー(POST .../drama-drafts/{draft_id}/copy-dramaturgy。core.service.process.edit.dramaturgy_copier)の結合テスト。
台詞・原稿・訳文・シーンのあらすじだけが消え、ほかは残ること。元の作品は変わらず、確定して読み直せること。
"""

import copy

from tests.conftest import parse_yaml
from tests.core.test_drama_draft_editor import PROJECT_MODEL

EXTRA = """
site_flows:
  - {key: path, name: 坂道, direction: forward, origin: {ref: location_001}, destination: {ref: location_002}}
dramaturgies:
  - key: dramaturgy_001
    synopsis: 作品のあらすじ
    locations: [{ref: location_001}, {ref: location_002}]
    site_flows: [{ref: path}]
    translation_notes: [{language: en, text: 地名は訳さない}]
    acts:
      - key: act_001
        synopsis: 幕のあらすじ
        scenes: [{key: scene_001, synopsis: シーンのあらすじ, expected_minutes: 3}]
"""


def _draft(client, project):
    drafts = f"/projects/{project.project_id}/drama-drafts"
    base = f"{drafts}/{parse_yaml(client.post(drafts, content='{}'))['draft_id']}"
    assert client.post(f"{base}/import", content=PROJECT_MODEL).status_code == 200
    assert client.post(f"{base}/edit", content=EXTRA).status_code == 200
    return base


def _ids(value):
    if isinstance(value, dict):
        return {value["id"]} - {None} | _ids(list(value.values())) if "id" in value else _ids(list(value.values()))
    if isinstance(value, list):
        return set().union(*map(_ids, value))
    return set()


def _resolved(value, by_key):
    """idとkeyを除き、参照を参照先の名前等に替えたもの(写す前後の比較用)。"""
    if isinstance(value, dict):
        if "ref" in value:
            target = by_key[value["ref"]]
            return target.get("name") or target.get("label") or _resolved(target, by_key)
        return {k: _resolved(v, by_key) for k, v in value.items() if k not in ("id", "key")}
    return [_resolved(v, by_key) for v in value] if isinstance(value, list) else value


def _by_key(value):
    found = {}
    if isinstance(value, dict):
        if "key" in value:
            found[value["key"]] = value
        value = list(value.values())
    if isinstance(value, list):
        for child in value:
            found |= _by_key(child)
    return found


def test_copy_drops_only_the_four_kinds_and_keeps_the_source(client, project):
    base = _draft(client, project)
    before = parse_yaml(client.get(f"{base}/content"))
    source = before["dramaturgies"][0]
    resp = client.post(f"{base}/copy-dramaturgy", content=f"dramaturgy_id: {source['id']}\ntitle: ' 別のガイドの旅 '\n")
    assert resp.status_code == 200
    new_id = parse_yaml(resp)["dramaturgy_id"]
    after = parse_yaml(client.get(f"{base}/content"))
    assert [d["title"] for d in after["dramaturgies"]] == ["港町の灯", "港町の灯(続編)", "別のガイドの旅"]
    work = after["dramaturgies"][2]
    assert work["id"] == new_id

    # 残すもの: 題と、消す4つ以外のすべて(参照は参照先の名前等で比べる)
    expected = copy.deepcopy(source)
    expected["title"] = "別のガイドの旅"
    scene = expected["acts"][0]["scenes"][0]
    assert scene["synopsis"] and scene["script"]["lines"] and scene["elements"]
    for name in ("synopsis", "script", "elements"):
        del scene[name]
    assert _resolved(work, _by_key(after)) == _resolved(expected, _by_key(before))
    assert work["acts"][0]["scenes"][0]["location"]

    # 元の作品・プロジェクトの要素は変わらない
    keys_before, keys_after = _by_key(before), _by_key(after)
    assert _resolved(after["dramaturgies"][:2], keys_after) == _resolved(before["dramaturgies"], keys_before)
    assert _ids(before) <= _ids(after)
    # 作品が所有するものは新しい識別子。人物・人物関係は共有し、場所・移動は複製する
    assert not _ids(work) & _ids(before)
    assert work["characters"] == source["characters"] and work["relationships"] == source["relationships"]
    places = {p["key"]: p for p in after["locations"]}
    own = [places[r["ref"]] for r in work["locations"]]
    assert [p["name"] for p in own] == ["灯台", "港"]
    assert not {p["id"] for p in own} & _ids(before)
    assert work["acts"][0]["scenes"][0]["location"] == work["locations"][0]
    flow = next(f for f in after["site_flows"] if f["key"] == work["site_flows"][0]["ref"])
    assert [flow["origin"], flow["destination"]] == work["locations"]
    assert (len(after["locations"]), len(after["site_flows"])) == (len(before["locations"]) + 2, 2)

    # 写したものをさらに写せて、確定して読み直せる
    again = client.post(f"{base}/copy-dramaturgy", content=f"dramaturgy_id: {new_id}\ntitle: 三つ目\n")
    assert again.status_code == 200
    assert client.post(f"{base}/confirm", content="{}").status_code == 200
    model = parse_yaml(client.get(f"/projects/{project.project_id}/drama-model"))
    assert len(model["dramaturgies"]) == 4


def test_copy_needs_a_title_and_an_existing_work(client, project):
    base = _draft(client, project)
    source = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    assert client.post(f"{base}/copy-dramaturgy", content=f"dramaturgy_id: {source['id']}\ntitle: ' '\n").status_code == 400
    assert client.post(f"{base}/copy-dramaturgy", content="dramaturgy_id: nothing\ntitle: 題\n").status_code == 400
    assert len(parse_yaml(client.get(f"{base}/content"))["dramaturgies"]) == 2
