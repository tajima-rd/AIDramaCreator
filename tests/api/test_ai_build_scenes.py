# tests/api/test_ai_build_scenes.py
"""
AI Editorのシーンのあらすじの工程(Scenes)の結合テスト。生成AIは偽物に差し替える(提供元を呼ばない)。

- 選んだ1つのシーンの題・あらすじを更新する(シーンは幕とシーンの番号で指す)。ほかのシーン・無い番号は外して注意。会話はシーンごと。
  場所は変えない。空の値では既存の値を消さない
- 生成AIには作品と幕のあらすじ・シーンの場所(住所・案内すること・事実)・状況を渡し、会話の履歴には過去の提案の中身を添える
"""

import pytest
import yaml

from core.prompt.ai_build.scene_synopsis import SceneSynopsisDraft, SceneSynopsisReply
from tests.api.test_ai_build import _action, _FakeGenerator
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷}
locations:
  - {key: lift, name: 第1リフト, address: 香美町村岡区大笹, instruction: リフト券の買い方を案内する, description: 山頂へ向かうリフト}
dramaturgy:
  title: ハチ北
  input_language: ja
  synopsis: 西谷が客を山頂へ案内する
  characters: [{ref: nishitani}]
  locations: [{ref: lift}]
  acts:
    - order: 0
      synopsis: 出会いの幕
      scenes:
        - {order: 0, title: リフト乗り場, synopsis: 古いシーンのあらすじ, location: {ref: lift}, situation: {time_of_day: 朝}}
        - {order: 1}
    - order: 1
"""


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    content = parse_yaml(client.get(f"{base}/content"))
    return {
        "pid": pid,
        "draft_id": created["draft_id"],
        "base": base,
        "dramaturgy_id": content["dramaturgies"][0]["id"],
        "ai": f"/projects/{pid}/ai-build",
        "scene_ids": [
            s["id"]
            for a in sorted(content["dramaturgies"][0]["acts"], key=lambda a: a["order"])
            for s in sorted(a.get("scenes", []), key=lambda s: s["order"])
        ],
    }


def _send(client, ctx, mode, scene_index=None, text=""):
    body = {"draft_id": ctx["draft_id"], "dramaturgy_id": ctx["dramaturgy_id"], "mode": mode, "text": text}
    if scene_index is not None:
        body["scene_id"] = ctx["scene_ids"][scene_index]
    return client.post(f"{ctx['ai']}/scenes/messages", content=yaml.safe_dump(body, allow_unicode=True))


def _reply(scenes=(), has_proposal=True):
    return SceneSynopsisReply(
        message="書きました", has_proposal=has_proposal, scenes=list(scenes), evidence=[], questions=[], warnings=[]
    )


def _scenes(client, ctx):
    acts = parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]["acts"]
    act = next(a for a in acts if a["order"] == 0)
    return sorted(act["scenes"], key=lambda s: s["order"]), acts


def test_one_shot_updates_only_the_chosen_scene(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _reply(
            [
                SceneSynopsisDraft(act=1, scene=1, title="", synopsis="新しいシーンのあらすじ"),
                SceneSynopsisDraft(act=1, scene=2, title="山頂", synopsis="選んでいないシーン"),
                SceneSynopsisDraft(act=5, scene=1, title="無い幕", synopsis="作らない"),
            ]
        )
    )
    resp = _send(client, ctx, "one_shot", 0)
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    assert fake["tasks"] == ["write_synopsis"]
    assert message["scene_id"] == ctx["scene_ids"][0]
    assert message["changed_fields"] == ["第1幕のシーン1のあらすじ"]
    assert [(s["act"], s["scene"]) for s in message["proposal"]["scenes"]] == [(1, 1)]  # 画面に出す提案も選んだシーンだけ
    warnings = " ".join(message["warnings"])
    assert "第1幕のシーン2は対象のシーンではない" in warnings and "第5幕のシーン1は対象のシーンではない" in warnings
    # 生成AIには作品と幕のあらすじ・シーンの場所と状況と、書くシーンを渡す
    request = fake["generator"].calls[0]["messages"][-1].text
    for text in ("西谷が客を山頂へ案内する", "出会いの幕", "時間帯: 朝", "# 題・あらすじを書くシーン(第1幕のシーン1)"):
        assert text in request
    assert "古いシーンのあらすじ" in request.split("# 題・あらすじを書くシーン")[1]
    # シーンの場所の住所・案内すること・事実も渡す。「作品で使う場所」に1回だけ書き、シーンでは名前だけ(送る量を減らす)
    scene_part = request.split("# 今のシーン")[1]
    for text in ("住所: 香美町村岡区大笹", "この場所で案内すること: リフト券の買い方を案内する", "この場所の事実: 山頂へ向かうリフト"):
        assert request.count(text) == 1 and text not in scene_part
    assert "* 場所: 第1リフト" in scene_part

    assert _action(client, ctx, message["id"], "apply").status_code == 200
    scenes, acts = _scenes(client, ctx)
    assert len(scenes) == 2 and not any(a.get("scenes") for a in acts if a["order"] == 1)  # シーンは増えない
    # 空で返した題は変えず、場所はそのまま。ほかのシーンは変わらない
    assert (scenes[0]["title"], scenes[0]["synopsis"]) == ("リフト乗り場", "新しいシーンのあらすじ")
    locations = {l["key"]: l["name"] for l in parse_yaml(client.get(f"{ctx['base']}/content"))["locations"]}
    assert locations[scenes[0]["location"]["ref"]] == "第1リフト"
    assert not scenes[1].get("title") and not scenes[1].get("synopsis")

    assert _action(client, ctx, message["id"], "undo").status_code == 200
    assert _scenes(client, ctx)[0][0]["synopsis"] == "古いシーンのあらすじ"


def test_scene_is_required(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply())
    assert _send(client, ctx, "one_shot").status_code == 400
    assert fake["generator"].calls == []


def test_next_scene_sees_applied_synopsis(client, ctx, fake):
    """1シーンずつ順に書いて反映すると、次のシーンに前のシーンの新しいあらすじが渡る(Draft All Scenes)。"""
    fake["generator"] = _FakeGenerator(_reply([SceneSynopsisDraft(act=1, scene=1, title="", synopsis="先に書いたあらすじ")]))
    message = parse_yaml(_send(client, ctx, "one_shot", 0))
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    assert _send(client, ctx, "one_shot", 1).status_code == 200
    messages = fake["generator"].calls[1]["messages"]
    assert len(messages) == 1  # 会話はシーンごとなので、前のシーンの履歴は付かない
    assert "先に書いたあらすじ" in messages[0].text
    assert "# 題・あらすじを書くシーン(第1幕のシーン2)" in messages[0].text


def test_dialogue_without_proposal_changes_nothing(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply(has_proposal=False))
    resp = _send(client, ctx, "dialogue", 1, "シーン2はどうする?")
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    assert message["proposal"] is None and message["proposal_status"] is None


def test_history_includes_previous_scene_proposal(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply([SceneSynopsisDraft(act=1, scene=2, title="山頂", synopsis="提案したあらすじ")]))
    assert _send(client, ctx, "dialogue", 1, "案を出して").status_code == 200
    assert _send(client, ctx, "dialogue", 1, "もう少し短く").status_code == 200
    assistant = next(m for m in fake["generator"].calls[1]["messages"] if m.role == "assistant")
    assert "第1幕のシーン2: 山頂" in assistant.text and "提案したあらすじ" in assistant.text
