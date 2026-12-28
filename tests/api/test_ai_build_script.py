# tests/api/test_ai_build_script.py
"""
AI Editorの読み上げ台本の工程(Script)の結合テスト。生成AIは偽物に差し替える(提供元を呼ばない)。

- 選んだシーンの台詞の全体を置き換える(今の行を順に書き換え、余った行は消し、足りない行は足す)。話者は配役の人物だけ
  (配役にいない人物の行・空の行は外して注意)
- 会話はシーンごとに分ける(送る・見せる・消すにはシーンが要る)
- 生成AIには、シーンの設定・前後のシーン・話せる人物と配役・今の台詞を渡す。配役が無い・演出付きの原稿があるシーンは断る
"""

import pytest
import yaml

from core.prompt.ai_build import script as script_prompts
from core.prompt.ai_build.script import LineDraft, ScriptReply
from core.service.process.edit import script_pdf_exporter
from core.service.process.genai import ai_builder
from core.service.process.genai.ai_build_patch import _rewrite_warnings, split_long_line
from tests.api.test_ai_build import _action, _FakeGenerator
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷, speech_style: {first_person: わし}}
  - {key: guest, name: 客}
  - {key: father, name: 父}
locations:
  - {key: lift, name: 第1リフト, instruction: リフト券の買い方を案内する}
dramaturgy:
  title: ハチ北
  input_language: ja
  synopsis: 西谷が客を山頂へ案内する
  characters: [{ref: nishitani}, {ref: guest}, {ref: father}]
  locations: [{ref: lift}]
  casts:
    - {key: nishitani_cast, character: {ref: nishitani}, performance: {title: 頼れる案内役}}
    - {key: guest_cast, character: {ref: guest}}
  acts:
    - order: 0
      synopsis: 出会いの幕
      scenes:
        - order: 0
          title: 駅
          synopsis: 客が駅に着く
          script:
            lines:
              - {order: 0, cast: {ref: guest_cast}, text: 着いた}
        - order: 1
          title: リフト乗り場
          synopsis: 西谷が客を迎える
          location: {ref: lift}
          script:
            lines:
              - {order: 0, cast: {ref: nishitani_cast}, text: 古い台詞1}
              - {order: 1, cast: {ref: guest_cast}, text: 古い台詞2}
              - {order: 2, cast: {ref: nishitani_cast}, text: 古い台詞3}
        - {order: 2, title: 山頂, synopsis: 山頂で景色を見る}
        - order: 3
          title: 演出済み
          elements:
            - {type: sound_effect, order: 0}
"""


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=WORLD)
    assert resp.status_code == 200, resp.text
    content = parse_yaml(client.get(f"{base}/content"))
    dramaturgy = content["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {
        "pid": pid,
        "draft_id": created["draft_id"],
        "base": base,
        "dramaturgy_id": dramaturgy["id"],
        "scene_ids": [s["id"] for s in scenes],
        "ai": f"/projects/{pid}/ai-build",
    }


def _reply(lines=(), has_proposal=True):
    return ScriptReply(
        message="書きました", has_proposal=has_proposal, lines=list(lines), evidence=[], questions=[], warnings=[]
    )


def _send_scene(client, ctx, mode, scene_index, text=""):
    body = {
        "draft_id": ctx["draft_id"],
        "dramaturgy_id": ctx["dramaturgy_id"],
        "scene_id": ctx["scene_ids"][scene_index],
        "mode": mode,
        "text": text,
        "reference_file_ids": [],
    }
    return client.post(f"{ctx['ai']}/script/messages", content=yaml.safe_dump(body, allow_unicode=True))


def _lines(client, ctx, scene_index):
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    names = {c["key"]: c["name"] for c in content["characters"]}
    dramaturgy = content["dramaturgies"][0]
    casts = {c["key"]: names[c["character"]["ref"]] for c in dramaturgy["casts"]}
    scene = next(s for s in dramaturgy["acts"][0]["scenes"] if s["id"] == ctx["scene_ids"][scene_index])
    lines = sorted((scene.get("script") or {}).get("lines") or [], key=lambda line: line["order"])
    return [(line["id"], casts[line["cast"]["ref"]], line["text"]) for line in lines]


def test_one_shot_replaces_scene_script(client, ctx, fake):
    before = _lines(client, ctx, 1)
    fake["generator"] = _FakeGenerator(
        _reply(
            [
                LineDraft(speaker="西谷", text="ようこそ"),
                LineDraft(speaker="父", text="配役が無い"),
                LineDraft(speaker="客", text=""),
                LineDraft(speaker="客", text="リフト券はどこで?"),
            ]
        )
    )
    resp = _send_scene(client, ctx, "one_shot", 1)
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    assert fake["tasks"] == ["write_dialogue"]
    assert message["scene_id"] == ctx["scene_ids"][1]
    assert message["changed_fields"] == ["台詞を2行にする(今は3行)"]
    assert "「父」は配役にいない" in " ".join(message["warnings"])
    # 画面に出す提案は、反映する行だけ
    assert message["proposal"] == {"lines": [{"speaker": "西谷", "text": "ようこそ"}, {"speaker": "客", "text": "リフト券はどこで?"}]}
    # 生成AIには前後のシーン・シーンの場所の案内・話せる人物と配役・今の台詞を渡す
    request = fake["generator"].calls[0]["messages"][-1].text
    for text in ("客が駅に着く", "客: 着いた", "山頂で景色を見る", "リフト券の買い方を案内する", "頼れる案内役", "わし", "西谷: 古い台詞1"):
        assert text in request
    assert "# 話せる人物の設定" in request and "# 父" not in request.split("# 話せる人物の設定")[1]

    assert _action(client, ctx, message["id"], "apply").status_code == 200
    after = _lines(client, ctx, 1)
    assert [(speaker, text) for _, speaker, text in after] == [("西谷", "ようこそ"), ("客", "リフト券はどこで?")]
    # 今の行は識別子を保って書き換え、余った行は消す
    assert [line_id for line_id, _, _ in after] == [line_id for line_id, _, _ in before[:2]]
    # ほかのシーンは変わらない
    assert [(s, t) for _, s, t in _lines(client, ctx, 0)] == [("客", "着いた")]

    assert _action(client, ctx, message["id"], "undo").status_code == 200
    assert _lines(client, ctx, 1) == before


def test_new_lines_are_added_to_empty_scene(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _reply([LineDraft(speaker="西谷", text="山頂だ"), LineDraft(speaker="客", text="きれい")])
    )
    message = parse_yaml(_send_scene(client, ctx, "one_shot", 2))
    assert message["changed_fields"] == ["台詞を2行にする"]
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    assert [(s, t) for _, s, t in _lines(client, ctx, 2)] == [("西谷", "山頂だ"), ("客", "きれい")]


def test_messages_are_separated_by_scene(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply(has_proposal=False))
    assert _send_scene(client, ctx, "dialogue", 1, text="どう始める?").status_code == 200
    assert _send_scene(client, ctx, "dialogue", 2, text="山頂は?").status_code == 200
    # 2回目の生成AIには、そのシーンの履歴だけを渡す
    assert len(fake["generator"].calls[1]["messages"]) == 1

    def listed(index):
        params = {"dramaturgy_id": ctx["dramaturgy_id"], "scene_id": ctx["scene_ids"][index]}
        return parse_yaml(client.get(f"{ctx['ai']}/script/messages", params=params))["messages"]

    assert [m["text"] for m in listed(1)] == ["どう始める?", "書きました"]
    assert [m["text"] for m in listed(2)] == ["山頂は?", "書きました"]
    params = {"dramaturgy_id": ctx["dramaturgy_id"], "scene_id": ctx["scene_ids"][1]}
    assert parse_yaml(client.delete(f"{ctx['ai']}/script/messages", params=params))["deleted"] == 2
    assert listed(1) == [] and len(listed(2)) == 2
    # シーンを選ばなければ断る
    resp = client.get(f"{ctx['ai']}/script/messages", params={"dramaturgy_id": ctx["dramaturgy_id"]})
    assert resp.status_code == 400


def test_scene_with_elements_or_without_casts_is_refused(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply([LineDraft(speaker="西谷", text="使わない")]))
    resp = _send_scene(client, ctx, "one_shot", 3)
    assert resp.status_code == 400 and "演出付きの原稿" in resp.text
    # 配役が無ければ断る
    dramaturgy = parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]
    casts = [{"id": c["id"], "delete": True} for c in dramaturgy["casts"]]
    lines = [
        {"id": s["id"], "script": {"lines": [{"id": line["id"], "delete": True} for line in s["script"]["lines"]]}}
        for s in dramaturgy["acts"][0]["scenes"]
        if (s.get("script") or {}).get("lines")
    ]
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": dramaturgy["acts"][0]["id"], "scenes": lines}], "casts": casts}]}
    assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch, allow_unicode=True)).status_code == 200
    resp = _send_scene(client, ctx, "one_shot", 2)
    assert resp.status_code == 400 and "配役がありません" in resp.text
    # どちらも生成AIを呼ばない
    assert fake["generator"].calls == []


def test_proposal_is_refused_after_the_scene_changed(client, ctx, fake):
    # 提案はkeyで台詞・配役を指すので、作った後にシーンの台詞が変わったら(挿入でkeyがずれる等)反映しない
    fake["generator"] = _FakeGenerator(_reply([LineDraft(speaker="西谷", text="ようこそ")]))
    message = parse_yaml(_send_scene(client, ctx, "one_shot", 1))
    other = parse_yaml(_send_scene(client, ctx, "one_shot", 2))
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    act = content["dramaturgies"][0]["acts"][0]
    cast = content["dramaturgies"][0]["casts"][0]["key"]  # keyは書き出すたびに振り直される
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": act["id"], "scenes": [
        {"id": ctx["scene_ids"][1], "script": {"lines": [{"order": 3, "cast": {"ref": cast}, "text": "足した"}]}},
    ]}]}]}  # fmt: skip
    assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch, allow_unicode=True)).status_code == 200
    resp = _action(client, ctx, message["id"], "apply")
    assert resp.status_code == 400 and "変わったので" in resp.text
    assert parse_yaml(client.get(f"{ctx['ai']}/script/messages", params={
        "dramaturgy_id": ctx["dramaturgy_id"], "scene_id": ctx["scene_ids"][1]}))["messages"][-1]["proposal_status"] == "pending"  # fmt: skip
    # 変わっていないシーンの提案は反映できる
    assert _action(client, ctx, other["id"], "apply").status_code == 200


def test_dialogue_revises_current_lines(client, ctx, fake):
    """対話では、今の台詞を原文として直させる(あらすじから書き起こさせない)。元の行が残っていなければ注意を返す。"""
    fake["generator"] = _FakeGenerator(
        _reply(
            [
                LineDraft(speaker="西谷", text="古い台詞1です"),
                LineDraft(speaker="客", text="まったく別の話"),
                LineDraft(speaker="西谷", text="古い台詞3"),
            ]
        )
    )
    message = parse_yaml(_send_scene(client, ctx, "dialogue", 1, "口調を直して"))
    assert message["warnings"] == ["提案の2行目は、元の台詞に無い内容です。"]
    call = fake["generator"].calls[0]
    assert "今の台詞を直すとき" in call["system"] and "台詞を新しく書くとき" in call["system"]
    assert "1. 西谷: 古い台詞1" in call["messages"][-1].text

    # ワンショットは新しく書く工程なので、直すときの決まりは渡さず、注意もしない
    message = parse_yaml(_send_scene(client, ctx, "one_shot", 1))
    assert message["warnings"] == []
    assert "今の台詞を直すとき" not in fake["generator"].calls[1]["system"]


def test_rewrite_warnings_point_at_lost_and_added_lines():
    before = ["リフト乗り場に到着ですね〜！", "温泉が一杯あるんです！一番有名なのは城崎温泉！"]
    assert _rewrite_warnings(before, ["リフト乗り場に到着ですね。", "温泉がたくさんあるんです。一番有名なのは城崎温泉ですよ。"]) == []
    warnings = _rewrite_warnings(before, ["リフト乗り場に到着ですね。", "春から秋は草原でキャンプやハイキングを楽しめます。"])
    assert "2行のうち、2行目" in warnings[0] and "提案の2行目" in warnings[1]
    assert _rewrite_warnings([], ["新しい台詞"]) == []  # まだ台詞の無いシーン


@pytest.mark.parametrize("mode", ["one_shot", "dialogue"])
def test_scene_without_lines_is_written_from_synopsis(client, ctx, fake, mode):
    """台詞の無いシーンは、どちらのモードでもあらすじから新しく書ける(直すときの注意は出ない)。"""
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    act = content["dramaturgies"][0]["acts"][0]
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": act["id"], "scenes": [
        {"id": ctx["scene_ids"][1], "script": {"lines": [{"id": line[0], "delete": True} for line in _lines(client, ctx, 1)]}}
    ]}]}]}  # fmt: skip
    assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch, allow_unicode=True)).status_code == 200
    assert _lines(client, ctx, 1) == []
    fake["generator"] = _FakeGenerator(_reply([LineDraft(speaker="西谷", text="新しく書いた台詞")]))
    message = parse_yaml(_send_scene(client, ctx, mode, 1, "台詞を書いて"))
    assert message["warnings"] == []
    call = fake["generator"].calls[0]
    assert "このシーンの台詞は新しく書く" in call["messages"][-1].text
    assert "シーンのあらすじに従って書く" in call["system"]
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    assert [line[2] for line in _lines(client, ctx, 1)] == ["新しく書いた台詞"]


def test_length_follows_expected_minutes(client, ctx, fake, monkeypatch):
    """想定再生時間があれば1分350字で文字数の目安を渡し、無ければ既定。長いシーンは応答の上限も増やす。"""
    limits = []

    def build(project, task_code, config=None):
        limits.append(config.max_output_tokens)
        return fake["generator"]

    monkeypatch.setattr(ai_builder, "build_task_text_generator", build)
    fake["generator"] = _FakeGenerator(_reply(has_proposal=False))
    assert script_prompts.CHARS_PER_MINUTE == script_pdf_exporter.CHARS_PER_MINUTE

    def request_text(minutes):
        act = parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]["acts"][0]
        scene = {"id": ctx["scene_ids"][1], "expected_minutes": minutes}
        patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": act["id"], "scenes": [scene]}]}]}
        assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch)).status_code == 200
        assert _send_scene(client, ctx, "one_shot", 1).status_code == 200
        return fake["generator"].calls[-1]["messages"][-1].text

    assert "台詞全体で350字程度(想定再生時間の指定は無い)" in request_text(None)
    assert "台詞全体で175字程度(想定再生時間 0.5分" in request_text(0.5)
    assert "台詞全体で1050字程度(想定再生時間 3分" in request_text(3)
    assert limits == [8192, 8192, 8192 + 1400]


def test_long_lines_are_split_at_sentences(client, ctx, fake):
    """新しく書いた台詞の長い行は、文の切れ目で140字ほどに分ける(同じ人物の行が続く)。今の台詞を直すときは分けない。"""
    sentence = "あ" * 59 + "。"
    text = sentence * 6  # 360字
    pieces = split_long_line(text)
    assert "".join(pieces) == text and [len(p) for p in pieces] == [120, 120, 120]
    assert split_long_line(sentence * 3) == [sentence * 3]  # 少し長いだけなら分けない
    assert split_long_line("い" * 400) == ["い" * 400]  # 文の途中では分けない
    quoted = "「" + "う" * 98 + "！」" + "え" * 99 + "!?" + "お" * 99 + "。"
    assert split_long_line(quoted)[0].endswith("！」") and "".join(split_long_line(quoted)) == quoted

    fake["generator"] = _FakeGenerator(_reply([LineDraft(speaker="西谷", text=text), LineDraft(speaker="客", text="はい。")]))
    message = parse_yaml(_send_scene(client, ctx, "dialogue", 1, "直して"))
    assert len(message["proposal"]["lines"]) == 2
    message = parse_yaml(_send_scene(client, ctx, "one_shot", 1))
    assert [line["speaker"] for line in message["proposal"]["lines"]] == ["西谷", "西谷", "西谷", "客"]
    assert "140字程度を単位" in fake["generator"].calls[-1]["system"]
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    assert [line[1] for line in _lines(client, ctx, 1)] == ["西谷", "西谷", "西谷", "客"]


def _set_shares(client, ctx, scene_index, shares):
    """シーンの話す割合を、人物の名前→%で決める。"""
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    names = {c["key"]: c["name"] for c in content["characters"]}
    dramaturgy = content["dramaturgies"][0]
    keys = {names[c["character"]["ref"]]: c["key"] for c in dramaturgy["casts"]}
    value = [{"cast": {"ref": keys[name]}, "percent": percent} for name, percent in shares.items()]
    scene = {"id": ctx["scene_ids"][scene_index], "speech_shares": value}
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": dramaturgy["acts"][0]["id"], "scenes": [scene]}]}]}
    resp = client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch))
    assert resp.status_code == 200, resp.text


def test_speech_shares_in_request(client, ctx, fake):
    """話す割合を文字数に換算して渡す。空欄はおまかせ、話せる人物が1人なら100%。全員0%は断る。"""
    fake["generator"] = _FakeGenerator(_reply(has_proposal=False))

    def request_text(shares):
        _set_shares(client, ctx, 1, shares)
        assert _send_scene(client, ctx, "one_shot", 1).status_code == 200
        return fake["generator"].calls[-1]["messages"][-1].text

    assert "話す割合の目安" not in request_text({})
    text = request_text({"西谷": 70, "客": 30})
    assert "* 西谷: 70%(約245字)" in text and "* 客: 30%(約105字)" in text
    text = request_text({"西谷": 70})
    assert "* 客: おまかせ" in text and "残りの30%" in text
    text = request_text({"西谷": 20, "客": 0})  # 1人だけなら、指定にかかわらず100%
    assert "* 西谷: 100%(約350字)" in text
    assert "* このシーンに登場しない人物: 客" in text
    speakers = text.split("# 話せる人物(配役)")[1].split("# このシーンの今の台詞")[0]
    assert "西谷" in speakers and "客" not in speakers
    text = request_text({"西谷": 30, "客": 30})  # 合計が100%に満たなければ、比を保って直す
    assert "* 西谷: 50%" in text and "* 客: 50%" in text

    _set_shares(client, ctx, 1, {"西谷": 0, "客": 0})
    resp = _send_scene(client, ctx, "one_shot", 1)
    assert resp.status_code == 400 and "話せる人物がいません" in resp.text


def test_absent_character_lines_are_removed(client, ctx, fake):
    """0%の人物の新しい台詞は外す。今ある台詞は、対話でそのまま返ってくれば残す。"""
    _set_shares(client, ctx, 1, {"客": 0})
    fake["generator"] = _FakeGenerator(_reply([LineDraft(speaker="西谷", text="ようこそ"), LineDraft(speaker="客", text="はい")]))
    message = parse_yaml(_send_scene(client, ctx, "one_shot", 1))
    assert [line["speaker"] for line in message["proposal"]["lines"]] == ["西谷"]
    assert any("登場しない" in warning for warning in message["warnings"])

    fake["generator"] = _FakeGenerator(
        _reply(
            [
                LineDraft(speaker="西谷", text="古い台詞1!"),
                LineDraft(speaker="客", text="古い台詞2"),
                LineDraft(speaker="客", text="新しい台詞"),
            ]
        )
    )
    message = parse_yaml(_send_scene(client, ctx, "dialogue", 1, "直して"))
    assert [line["text"] for line in message["proposal"]["lines"]] == ["古い台詞1!", "古い台詞2"]

    # 提案を作った後に割合が変わったら、反映を断る
    _set_shares(client, ctx, 1, {"西谷": 0})
    assert _action(client, ctx, message["id"], "apply").status_code == 400


def test_single_cast_is_always_100_percent(client, ctx, fake):
    """配役が1人だけの作品では、割合の指定(0%でも)にかかわらず100%。"""
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    dramaturgy = content["dramaturgies"][0]
    guest = dramaturgy["casts"][1]
    scenes = [
        {"id": s["id"], "script": {"lines": [{"id": line["id"], "delete": True} for line in s["script"]["lines"] if line["cast"]["ref"] == guest["key"]]}}
        for s in dramaturgy["acts"][0]["scenes"]
        if s.get("script")
    ]
    patch = {"id": ctx["dramaturgy_id"], "casts": [{"id": guest["id"], "delete": True}], "acts": [{"id": dramaturgy["acts"][0]["id"], "scenes": scenes}]}
    assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump({"dramaturgies": [patch]})).status_code == 200
    fake["generator"] = _FakeGenerator(_reply(has_proposal=False))
    for shares in ({}, {"西谷": 0}, {"西谷": 40}):
        _set_shares(client, ctx, 1, shares)
        assert _send_scene(client, ctx, "one_shot", 1).status_code == 200
        text = fake["generator"].calls[-1]["messages"][-1].text
        assert "* 西谷: 100%(約350字)" in text and "登場しない人物" not in text
