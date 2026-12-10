# tests/api/test_reconcile.py
"""
台本からの遡り修正(reconcile)と変更の記録(change-log)の結合テスト。生成AIは偽物に差し替える(提供元を呼ばない)。

- 利用者の意図は原文のまま渡り、対象のシーンの今の台詞が渡る。対象外のシーンへの提案は外す
- 提案は記録せず、画面から戻った提案(手で直したものでもよい)をApplyで下書きに入れる。提案の後に下書きが変われば断る
- checkは食い違いと、演出付きの原稿が台詞と食い違うシーンを返す
"""

import os

import pytest
import yaml

from core.genai.rate_limit import RateLimitError
from core.infra.store import project_registry_store
from core.prompt.ai_build.scene_synopsis import SceneSynopsisDraft
from core.prompt.ai_build.synopsis import ActSynopsisDraft
from core.prompt.script_reconcile import (
    AreaFinding,
    ReconcileCheckReply,
    ReconcileScenesReply,
    ReconcileSynopsisReply,
)
from core.service.process.genai import script_reconciler
from tests.api.test_ai_build import _FakeGenerator
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷}
  - {key: guest, name: 客}
dramaturgy:
  title: ハチ北
  input_language: ja
  synopsis: 客が山頂へ行く
  characters: [{ref: nishitani}, {ref: guest}]
  casts:
    - {key: nishitani_cast, character: {ref: nishitani}, billing: lead}
    - {key: guest_cast, character: {ref: guest}}
  acts:
    - order: 0
      synopsis: 出会いの幕
      scenes:
        - order: 0
          title: 駅
          synopsis: 駅で口論になる
          script:
            lines:
              - {key: l1, order: 0, cast: {ref: guest_cast}, text: 着いた}
          elements:
            - {type: dialogue, order: 0, line: {ref: l1}, cast: {ref: guest_cast}, text: 着いたよ}
        - order: 1
          title: リフト
          synopsis: リフトに乗る
          script:
            lines:
              - {key: l2, order: 0, cast: {ref: nishitani_cast}, text: なぜ遅れたのですか}
              - {key: l3, order: 1, cast: {ref: guest_cast}, text: 道が混んでいた}
        - {order: 2, title: 山頂, synopsis: 景色を見る}
"""

INTENT = "駅の口論をリフトのシーンへ移した。駅は到着だけにする。"


@pytest.fixture
def fake(monkeypatch):
    state = {"tasks": [], "generator": None}

    def build(project, task_code, config=None):
        state["tasks"].append(task_code)
        return state["generator"]

    monkeypatch.setattr(script_reconciler, "build_task_text_generator", build)
    return state


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {"pid": pid, "base": base, "id": dramaturgy["id"], "scenes": [s["id"] for s in scenes]}


def _propose(client, ctx, stage, scene_ids=None, **extra):
    body = {"dramaturgy_id": ctx["id"], "stage": stage, "scene_ids": scene_ids or [], "intent": INTENT, **extra}
    return client.post(f"{ctx['base']}/reconcile", content=yaml.safe_dump(body, allow_unicode=True))


def _apply(client, ctx, stage, proposal, base_revision, scene_ids=None):
    body = {"dramaturgy_id": ctx["id"], "stage": stage, "scene_ids": scene_ids or [], "proposal": proposal,
            "base_revision": base_revision}  # fmt: skip
    return client.post(f"{ctx['base']}/reconcile/apply", content=yaml.safe_dump(body, allow_unicode=True))


def _scenes(client, ctx):
    acts = parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]["acts"]
    return sorted(acts[0]["scenes"], key=lambda s: s["order"]), acts[0]


def _scenes_reply(*drafts, has_proposal=True):
    return ReconcileScenesReply(message="直しました", has_proposal=has_proposal, scenes=list(drafts), evidence=[],
                                questions=[], warnings=[], upstream_note="口論はリフトのシーンへ移った")  # fmt: skip


def test_scenes_stage_proposes_then_applies_edited_proposal(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _scenes_reply(
            SceneSynopsisDraft(act=1, scene=1, title="", synopsis="駅に着く"),
            SceneSynopsisDraft(act=1, scene=2, title="", synopsis="リフトで口論になる"),
            SceneSynopsisDraft(act=1, scene=3, title="", synopsis="対象外"),
        )
    )
    resp = _propose(client, ctx, "scenes", ctx["scenes"][:2])
    assert resp.status_code == 200, resp.text
    result = parse_yaml(resp)
    assert fake["tasks"] == ["reconcile_with_script"]
    call = fake["generator"].calls[0]
    request = call["messages"][0].text
    assert INTENT in request  # 意図は原文のまま
    assert "西谷: なぜ遅れたのですか" in request  # 対象のシーンの今の台詞
    assert "台本に合わせて直す" in call["system"]  # 既定のエージェントに足したタスク
    assert [s["scene"] for s in result["proposal"]["scenes"]] == [1, 2]
    assert any("対象のシーンではない" in w for w in result["warnings"])
    assert result["upstream_note"] == "口論はリフトのシーンへ移った"
    assert _scenes(client, ctx)[0][0]["synopsis"] == "駅で口論になる"  # 提案だけでは変わらない

    proposal = result["proposal"]
    proposal["scenes"][1]["synopsis"] = "リフトで遅れた理由を問い詰める"  # 利用者が手で直す
    applied = parse_yaml(_apply(client, ctx, "scenes", proposal, result["base_revision"], ctx["scenes"][:2]))
    assert applied["changes"]
    scenes, _ = _scenes(client, ctx)
    assert [s["synopsis"] for s in scenes] == ["駅に着く", "リフトで遅れた理由を問い詰める", "景色を見る"]

    # 提案の後に下書きが変わったら断る
    again = _apply(client, ctx, "scenes", proposal, result["base_revision"], ctx["scenes"][:2])
    assert again.status_code == 400 and "変わった" in again.json()["detail"]


def test_scenes_stage_without_changes_and_input_errors(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_scenes_reply(has_proposal=False))
    result = parse_yaml(_propose(client, ctx, "scenes", ctx["scenes"][:1]))
    assert result["proposal"] is None and result["message"] == "直しました"
    assert _propose(client, ctx, "scenes", []).status_code == 400  # シーンを選んでいない
    assert _propose(client, ctx, "scenes", ["no-such"]).status_code == 400
    assert _propose(client, ctx, "no-such-stage", ctx["scenes"]).status_code == 400


def test_synopsis_stage_receives_notes(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        ReconcileSynopsisReply(message="直しました", has_proposal=True, synopsis="", evidence=[], questions=[], warnings=[],
                               acts=[ActSynopsisDraft(number=1, title="", synopsis="リフトでぶつかり合う幕")],
                               upstream_note="")  # fmt: skip
    )
    result = parse_yaml(_propose(client, ctx, "synopsis", notes=["口論はリフトのシーンへ移った"]))
    assert "口論はリフトのシーンへ移った" in fake["generator"].calls[0]["messages"][0].text
    assert parse_yaml(_apply(client, ctx, "synopsis", result["proposal"], result["base_revision"]))["changes"]
    assert _scenes(client, ctx)[1]["synopsis"] == "リフトでぶつかり合う幕"


def test_check_stage_returns_findings_and_stale_directions(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        ReconcileCheckReply(
            message="確かめました",
            findings=[AreaFinding(area="casting", needs_change=True, points=["客の台詞が増えた"]),
                      AreaFinding(area="proposal", needs_change=False, points=[])],  # fmt: skip
            warnings=[],
        )
    )
    result = parse_yaml(_propose(client, ctx, "check", ctx["scenes"]))
    assert fake["tasks"] == ["check_consistency"]
    assert result["findings"][0] == {"area": "casting", "needs_change": True, "points": ["客の台詞が増えた"]}
    assert result["direction_stale"] == ["第1幕のシーン1 駅"]  # 原稿の文が台詞と違う
    request = fake["generator"].calls[0]["messages"][0].text
    assert "西谷(主役): 1行" in request  # 台本から数えた台詞の量
    assert request.count("# 企画書") == 1  # 企画書・人物の設定を重ねて送らない
    assert "なぜ遅れたのですか" not in request  # Checkには台詞そのものは送らない


def test_scenes_context_is_one_scene_with_neighbors(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_scenes_reply(has_proposal=False))
    _propose(client, ctx, "scenes", ctx["scenes"][1:2])
    request = fake["generator"].calls[0]["messages"][0].text
    assert "なぜ遅れたのですか" in request and "着いた" not in request  # 対象のシーンの台詞だけ
    assert "前のシーン(第1幕のシーン1): 駅 / 駅で口論になる" in request
    assert "次のシーン(第1幕のシーン3): 山頂 / 景色を見る" in request


def test_change_log_add_list_update_delete(client, ctx):
    url = f"/projects/{ctx['pid']}/change-log"
    body = {"dramaturgy_id": ctx["id"], "source": "reconcile", "title": "口論を移した", "intent": INTENT,
            "scenes": ["第1幕のシーン1 駅", " "], "changes": ["第1幕のシーン1のあらすじ"]}  # fmt: skip
    entry = parse_yaml(client.post(url, content=yaml.safe_dump(body, allow_unicode=True)))
    assert entry["source"] == "reconcile" and entry["scenes"] == ["第1幕のシーン1 駅"]
    root = project_registry_store.resolve_layout(ctx["pid"]).root_dir
    assert os.path.isfile(os.path.join(root, "reports", ctx["id"], "change_log.json"))  # DBではなくJSON

    update = {"dramaturgy_id": ctx["id"], "proposal_points": ["企画書では駅が見せ場"]}
    updated = parse_yaml(client.put(f"{url}/{entry['id']}", content=yaml.safe_dump(update, allow_unicode=True)))
    assert updated["proposal_points"] == ["企画書では駅が見せ場"] and updated["intent"] == INTENT
    listed = parse_yaml(client.get(url, params={"dramaturgy_id": ctx["id"]}))["entries"]
    assert [e["id"] for e in listed] == [entry["id"]]

    empty = {"dramaturgy_id": ctx["id"], "title": " "}
    assert client.post(url, content=yaml.safe_dump(empty)).status_code == 400
    assert client.delete(f"{url}/{entry['id']}", params={"dramaturgy_id": ctx["id"]}).status_code == 200
    assert client.delete(f"{url}/{entry['id']}", params={"dramaturgy_id": ctx["id"]}).status_code == 404
    assert client.get(url, params={"dramaturgy_id": "../x"}).status_code == 400


def test_rate_limit_is_429_with_retry_after(client, ctx, fake):
    fake["generator"] = _FakeGenerator(RateLimitError("tpm", 37.4, "RESOURCE_EXHAUSTED"))
    resp = _propose(client, ctx, "scenes", ctx["scenes"][:1])
    assert resp.status_code == 429
    assert resp.headers["retry-after"] == "37" and resp.headers["x-aidc-limit"] == "tpm"
    assert "1分あたりの入力トークン数" in resp.json()["detail"]
    fake["generator"] = _FakeGenerator(RateLimitError("rpd", None))
    daily = _propose(client, ctx, "scenes", ctx["scenes"][:1])
    assert daily.status_code == 429 and "retry-after" not in daily.headers  # 待っても回復しない
