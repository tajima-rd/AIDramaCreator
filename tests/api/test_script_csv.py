# tests/api/test_script_csv.py
"""
シーンと台詞のCSV(script-csv)の結合テスト。書き出し・確かめるだけの取り込み・下書きへの取り込みと、誤りの断り方。
"""

import base64
import csv
import io

import pytest
import yaml

from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷}
  - {key: guest, name: 客}
locations:
  - {key: lift, name: 第1リフト}
dramaturgy:
  title: ハチ北
  characters: [{ref: nishitani}, {ref: guest}]
  locations: [{ref: lift}]
  casts:
    - {key: nishitani_cast, character: {ref: nishitani}}
    - {key: guest_cast, character: {ref: guest}}
  acts:
    - order: 0
      scenes:
        - order: 0
          title: 駅
          synopsis: "客が駅に着く\\n雪が降る"
          script:
            lines:
              - {key: l1, order: 0, cast: {ref: guest_cast}, text: "着いた、\\"雪\\"だ"}
              - {key: l2, order: 1, cast: {ref: nishitani_cast}, text: ようこそ}
              - {key: l3, order: 2, cast: {ref: guest_cast}, text: どうも}
          elements:
            - {type: dialogue, order: 0, line: {ref: l1}, cast: {ref: guest_cast}, text: "着いた、\\"雪\\"だ"}
            - {type: dialogue, order: 1, line: {ref: l2}, cast: {ref: nishitani_cast}, text: ようこそ}
            - {type: dialogue, order: 2, line: {ref: l3}, cast: {ref: guest_cast}, text: どうも}
        - {order: 1, title: リフト, location: {ref: lift}}
    - order: 1
      scenes:
        - {order: 0, title: 山頂, synopsis: 景色を見る}
"""


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=WORLD)
    assert resp.status_code == 200, resp.text
    return {"base": base, "id": parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]["id"]}


def _export(client, ctx):
    resp = client.get(f"{ctx['base']}/script-csv", params={"dramaturgy_id": ctx["id"]})
    assert resp.status_code == 200, resp.text
    assert resp.content.startswith(b"\xef\xbb\xbf")  # Excelが文字化けしないBOM
    return list(csv.DictReader(io.StringIO(resp.content.decode("utf-8-sig"), newline="")))


def _csv(rows, encoding="utf-8-sig"):
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), restval="")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode(encoding)


def _import(client, ctx, data, apply=True):
    body = {"dramaturgy_id": ctx["id"], "content_base64": base64.b64encode(data).decode(), "apply": apply}
    return client.post(f"{ctx['base']}/script-csv", content=yaml.safe_dump(body))


def _scenes(client, ctx):
    acts = parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]["acts"]
    return [s for a in sorted(acts, key=lambda a: a["order"]) for s in sorted(a["scenes"], key=lambda s: s["order"])]


def _texts(scene):
    return [line["text"] for line in sorted(scene["script"]["lines"], key=lambda line: line["order"])]


def _revisions(client, ctx):
    return len(parse_yaml(client.get(f"{ctx['base']}/revisions"))["revisions"])


def test_export_and_unchanged_import(client, ctx):
    rows = _export(client, ctx)
    assert [(r["type"], r["act"], r["scene"]) for r in rows] == [
        ("scene", "1", "1"), ("line", "1", "1"), ("line", "1", "1"), ("line", "1", "1"),
        ("scene", "1", "2"), ("scene", "2", "1"),
    ]  # fmt: skip
    assert rows[0]["synopsis"] == "客が駅に着く\n雪が降る"
    assert (rows[1]["speaker"], rows[1]["text"]) == ("客", '着いた、"雪"だ')
    assert rows[4]["location"] == "第1リフト"
    # そのまま戻しても何も変わらない(履歴も増えない)
    before = _revisions(client, ctx)
    assert parse_yaml(_import(client, ctx, _csv(rows)))["changes"] == []
    assert _revisions(client, ctx) == before


def test_import_previews_then_applies(client, ctx):
    rows = _export(client, ctx)
    before = _scenes(client, ctx)
    ids = {line["text"]: line["id"] for line in before[0]["script"]["lines"]}
    scene, l1, l2, l3, lift, summit = rows
    summit["title"], summit["synopsis"] = "頂上", ""
    l2["text"] = "よう来たな"
    l1["speaker"] = "西谷"
    # l3を消し、l2とl1を入れ替え、間にscene_idの無い行と、l2を複製した行を足す
    edited = [scene, l2, {"speaker": "客", "text": "寒い"}, {**l2, "text": "複製"}, l1, lift]
    edited += [{"type": "line", "act": "1.0", "scene": "2", "speaker": "客", "text": "乗ろう"}, summit]
    data = _csv([{**dict.fromkeys(scene, ""), **r} for r in edited], "cp932")  # ExcelのCSV保存(Shift_JIS)

    preview = parse_yaml(_import(client, ctx, data, apply=False))
    assert preview["changes"] == [
        "Act 1 · Scene 1 駅: 台詞を追加2行・変更2行・削除1行・並べ替え",
        "Act 1 · Scene 2 リフト: 台詞を追加1行",
        "Act 2 · Scene 1 山頂: 題を変更、あらすじを削除",
    ]
    warnings = " ".join(preview["warnings"])
    assert "消す台詞1行" in warnings and "文言を変える台詞1行" in warnings and "足す台詞2行" in warnings
    assert preview["revision"] is None and _scenes(client, ctx) == before

    assert parse_yaml(_import(client, ctx, data))["revision"]
    station, lift_scene, top = _scenes(client, ctx)
    assert _texts(station) == ["よう来たな", "寒い", "複製", '着いた、"雪"だ']
    after = {line["text"]: line for line in station["script"]["lines"]}
    assert after["よう来たな"]["id"] == ids["ようこそ"] and after['着いた、"雪"だ']["id"] == ids['着いた、"雪"だ']
    assert station["synopsis"] == before[0]["synopsis"]
    # 消した台詞の原稿は消え、話者を変えた台詞の原稿は配役も変わる
    elements = {e["line"]["ref"]: e for e in station["elements"]}
    assert len(elements) == 2
    changed = after['着いた、"雪"だ']
    assert elements[changed["key"]]["cast"] == changed["cast"]
    assert _texts(lift_scene) == ["乗ろう"]
    assert top["title"] == "頂上" and "synopsis" not in top


def test_scenes_without_rows_are_kept(client, ctx):
    rows = _export(client, ctx)
    before = _scenes(client, ctx)
    rows[5]["title"] = "頂上"
    assert len(parse_yaml(_import(client, ctx, _csv(rows[5:])))["changes"]) == 1
    assert _scenes(client, ctx)[:2] == before[:2]


def test_errors_reject_the_whole_file(client, ctx):
    rows = _export(client, ctx)
    before = _revisions(client, ctx)
    rows[0]["title"] = "新しい題"
    rows[1]["speaker"] = "いない人"
    rows[2]["scene"] = "2"  # scene_idと食い違う
    rows[3]["speaker"] = ""
    rows[4]["type"] = "shot"
    resp = _import(client, ctx, _csv(rows))
    assert resp.status_code == 400
    for text in ("3行目: 話者「いない人」", "4行目: act・scene", "5行目: 話者(speaker)がありません", "6行目: type"):
        assert text in resp.text
    assert _revisions(client, ctx) == before


@pytest.mark.parametrize("data", [b"", b"a,b\n1,2\n", b"\xff\xff\xff", b'type,"act\n'])
def test_unreadable_files_are_rejected(client, ctx, data):
    assert _import(client, ctx, data).status_code == 400


# ---------------------------------------------------------------------------
# 演出付きの原稿のCSV(kind=direction)
# ---------------------------------------------------------------------------


def _export_direction(client, ctx):
    params = {"dramaturgy_id": ctx["id"], "kind": "direction"}
    resp = client.get(f"{ctx['base']}/script-csv", params=params)
    assert resp.status_code == 200, resp.text
    return list(csv.DictReader(io.StringIO(resp.content.decode("utf-8-sig"), newline="")))


def _import_direction(client, ctx, data, apply=True):
    body = {"dramaturgy_id": ctx["id"], "kind": "direction", "content_base64": base64.b64encode(data).decode(), "apply": apply}
    return client.post(f"{ctx['base']}/script-csv", content=yaml.safe_dump(body))


def test_direction_csv_round_trip(client, ctx):
    rows = _export_direction(client, ctx)
    assert [(r["act"], r["scene"], r["number"], r["speaker"]) for r in rows] == [("1", "1", "1", "客"), ("1", "1", "2", "西谷"), ("1", "1", "3", "客")]
    assert rows[1]["line"] == "ようこそ" and rows[1]["text"] == "ようこそ" and rows[1]["style"] == ""
    before = _revisions(client, ctx)
    assert parse_yaml(_import_direction(client, ctx, _csv(rows)))["changes"] == []
    assert _revisions(client, ctx) == before

    rows[1].update(text="[warmly]ようこそ!", action="手を振る", style="warm", emotion="joy")
    rows[2]["line"] = "台詞は取り込まない"
    preview = parse_yaml(_import_direction(client, ctx, _csv(rows[1:]), apply=False))
    assert preview["changes"] == ["Act 1 · Scene 1 駅: 演出を1行変更"]
    assert "取り込みません" in " ".join(preview["warnings"])
    assert parse_yaml(_import_direction(client, ctx, _csv(rows[1:])))["revision"]
    station = _scenes(client, ctx)[0]
    line = next(line for line in station["script"]["lines"] if line["text"] == "ようこそ")
    element = next(e for e in station["elements"] if e["line"]["ref"] == line["key"])
    assert (element["text"], element["action"], element["direction"]) == ("[warmly]ようこそ!", "手を振る", {"style": "warm", "emotion": "joy"})
    assert _texts(station)[2] == "どうも"

    # 空にした欄は消え、音声にする文が空なら台詞の文言
    rows = _export_direction(client, ctx)
    rows[1].update(text="", action="", emotion="")
    assert parse_yaml(_import_direction(client, ctx, _csv(rows)))["changes"] == ["Act 1 · Scene 1 駅: 演出を1行変更"]
    element = next(e for e in _scenes(client, ctx)[0]["elements"] if e["id"] == element["id"])
    assert element["text"] == "ようこそ" and "action" not in element and element["direction"] == {"style": "warm"}


def test_direction_csv_creates_dialogue_for_undirected_line(client, ctx):
    rows = _csv([{"line_id": "", "text": "", "action": "", "style": "", "emotion": "", "pace": "", "dynamics": "", "pause_after": ""}])
    assert _import_direction(client, ctx, rows).status_code == 400  # line_idが無い
    # 原稿の無い台詞(ScriptのCSVで足した行)は、何か書いたときだけ原稿を作る
    script = _export(client, ctx)
    script.insert(5, {"type": "line", "act": "1", "scene": "2", "speaker": "西谷", "text": "乗るぞ"})
    assert _import(client, ctx, _csv([{**dict.fromkeys(script[0], ""), **r} for r in script])).status_code == 200
    rows = _export_direction(client, ctx)
    lift = [r for r in rows if r["scene"] == "2"]
    assert lift[0]["text"] == "" and parse_yaml(_import_direction(client, ctx, _csv(rows)))["changes"] == []
    lift[0]["pace"] = "slow"
    lift[0]["text"] = "違う文"
    result = parse_yaml(_import_direction(client, ctx, _csv(lift)))
    assert result["changes"] == ["Act 1 · Scene 2 リフト: 演出を1行変更(新しく1行)"]
    assert "台詞の文言と違います" in " ".join(result["warnings"])
    scene = _scenes(client, ctx)[1]
    (element,) = scene["elements"]
    assert element["line"]["ref"] == scene["script"]["lines"][0]["key"] and element["direction"] == {"pace": "slow"}
    # 同じ台詞の行が2つ・シーンの食い違いは誤り
    rows = _export_direction(client, ctx)
    resp = _import_direction(client, ctx, _csv([rows[0], rows[0], {**rows[1], "scene_id": rows[3]["scene_id"]}]))
    assert resp.status_code == 400 and "3行目: 同じ台詞" in resp.text and "4行目: scene_id" in resp.text
