# tests/api/test_proposal_comparison.py
"""
企画書と今の作品の段階的な比較(proposal-comparison)の結合テスト。生成AIは偽物に差し替える(提供元を呼ばない)。

- 段階はシーン(1シーンずつ)→ 作品のあらすじ → 幕(1幕ずつ)→ 登場人物 → サマリ。各段階には、その段階の内容だけを送る
- 途中経過はファイルに残り、済んだ段階は送り直さない。サマリには、各段階の結果だけを送る(作品の中身は送らない)
- サマリから選んだ違いだけが変更の記録に入り、報告書の「企画書との整合性」に載る
"""

import pytest
import yaml

from core.genai.rate_limit import RateLimitError
from core.prompt.proposal_comparison import (
    StageDifference,
    StageReply,
    SummaryDifference,
    SummaryReply,
)
from core.service.process.genai import proposal_comparator
from tests.api.test_ai_build import _FakeGenerator
from tests.api.test_reconcile import WORLD
from tests.conftest import parse_yaml

PROPOSAL = """  proposal:
    title: 企画の題
    catchphrase: 雪の一日
    logline: 最初のログライン
    synopsis: 客が温泉へ行く
    characters: [{name: 西谷, description: 無口な案内人}]
"""


def _dump(body):
    return yaml.safe_dump(body, allow_unicode=True)


@pytest.fixture
def fake(monkeypatch):
    state = {"tasks": [], "generator": None}

    def build(project, task_code, config=None):
        state["tasks"].append(task_code)
        state["config"] = config
        return state["generator"]

    monkeypatch.setattr(proposal_comparator, "build_task_text_generator", build)
    return state


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    world = WORLD.replace("  title: ハチ北\n", "  title: ハチ北\n" + PROPOSAL)
    world = world.replace("characters:\n", "characters:\n  - {key: other, name: 別作品の人}\n", 1)
    assert client.post(f"{base}/import", content=world).status_code == 200
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    assert client.post(f"{base}/confirm", content="note: v1\n").status_code == 200
    return {"pid": pid, "base": base, "id": dramaturgy["id"], "url": f"/projects/{pid}/proposal-comparison"}


class _Generator:
    """段階にはSTAGE、サマリにはSUMMARYを返す偽の生成AI。送られた文と応答の型を覚える。"""

    def __init__(self):
        self.calls = []

    def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
        self.calls.append({"text": prompt[0].text, "schema": schema, "system": str(system_instruction)})
        return SUMMARY if schema is SummaryReply else STAGE


STAGE = StageReply(
    message="比べました",
    covered=["客が出かける"],
    differences=[StageDifference(kind="differs", title="行き先", proposal_text="温泉へ行く", work_text="山頂へ行く")],
    warnings=[""],
)
SUMMARY = SummaryReply(
    message="行き先が変わった",
    differences=[
        SummaryDifference(kind="differs", title="行き先の変更", proposal_text="温泉へ行く", work_text="山頂へ行く",
                          places=["第1幕のシーン2 リフト", "第1幕"]),
        SummaryDifference(kind="missing", title="温泉", proposal_text="温泉に入る", work_text="", places=[]),
    ],
    warnings=[],
)  # fmt: skip


def _post(client, ctx, path, **body):
    return client.post(ctx["url"] + path, content=_dump({"dramaturgy_id": ctx["id"], **body}))


def _options(client, ctx):
    return parse_yaml(client.get(f"{ctx['url']}/options?dramaturgy_id={ctx['id']}"))


def _start(client, ctx, **body):
    scene_ids = body.pop("scene_ids", None)
    if scene_ids is None:
        scene_ids = [s["id"] for s in _options(client, ctx)["scenes"]]
    resp = _post(client, ctx, "", scene_ids=scene_ids, **body)
    assert resp.status_code == 200, resp.text
    return parse_yaml(resp)["run"]


def _run_all(client, ctx, run):
    for index in range(len(run["stages"])):
        resp = _post(client, ctx, "/stage", run_id=run["id"], index=index)
        assert resp.status_code == 200, resp.text
        run = parse_yaml(resp)["run"]
    return run


def _current(client, ctx):
    return parse_yaml(client.get(f"{ctx['url']}?dramaturgy_id={ctx['id']}"))["run"]


def test_options_and_stage_order(client, ctx):
    options = _options(client, ctx)
    assert [b["key"] for b in options["baselines"]] == ["first", "current"]
    assert [(s["act"], s["scene"], s["title"]) for s in options["scenes"]] == [(1, 1, "駅"), (1, 2, "リフト"), (1, 3, "山頂")]
    assert options["act_count"] == 1
    assert _current(client, ctx) is None
    run = _start(client, ctx, with_script=True)
    assert [s["kind"] for s in run["stages"]] == ["scene", "scene", "scene", "work", "act", "characters", "summary"]
    assert [s["with_script"] for s in run["stages"][:3]] == [True, True, False]  # 山頂は台詞がまだ無い
    assert run["all_scenes"] and _current(client, ctx) == run
    assert client.get(f"{ctx['url']}/options?dramaturgy_id=no-such").status_code == 400
    assert _post(client, ctx, "", scene_ids=["no-such"]).status_code == 400
    assert _post(client, ctx, "", scene_ids=[], work=False, acts=False, characters=False).status_code == 400


def test_each_stage_sends_only_its_own_content(client, ctx, fake):
    fake["generator"] = _Generator()
    run = _run_all(client, ctx, _start(client, ctx, with_script=True))
    assert set(fake["tasks"]) == {"check_consistency"}
    assert fake["config"].max_output_tokens == 16384  # 推論も上限に数えられる(8192では途中で切れた)
    texts = [c["text"] for c in fake["generator"].calls]
    # 作品の内容 → それを送ってよい段階の番号(0〜2=シーン、3=作品、4=幕、5=登場人物、6=サマリ)
    contents = {"駅で口論になる": 0, "着いた": 0, "リフトに乗る": 1, "なぜ遅れたのですか": 1, "景色を見る": 2,
                "客が山頂へ行く": 3, "出会いの幕": 4}  # fmt: skip
    for content, stage in contents.items():
        assert [i for i, text in enumerate(texts) if content in text] == [stage], content
    assert "別作品の人" not in texts[5]
    assert all("客が温泉へ行く" in text for text in texts)  # 企画書のあらすじ
    assert [i for i, text in enumerate(texts) if "雪の一日" in text] == [3, 6]  # 比べない項目は送らない
    assert "## 第1幕のシーン2 リフト\n描かれている企画書の内容: 客が出かける" in texts[6]  # サマリは各段階の結果から作る
    assert "(企画と違う) 行き先: 山頂へ行く" in texts[6] and "温泉へ行く / " not in texts[6]
    assert run["stages"][1]["differences"][0]["places"] == ["第1幕のシーン2 リフト"]
    assert [d["kind"] for d in run["stages"][6]["differences"]] == ["differs", "missing"]
    assert _current(client, ctx) == run

    _run_all(client, ctx, run)  # 済んだ段階は送り直さない
    assert len(fake["generator"].calls) == 7


def test_failure_keeps_progress(client, ctx, fake):
    generator = fake["generator"] = _Generator()
    run = _start(client, ctx)
    _post(client, ctx, "/stage", run_id=run["id"], index=0)
    assert _post(client, ctx, "/stage", run_id=run["id"], index=6).status_code == 400  # ほかが済んでいない
    for error, status in ((RuntimeError("boom"), 502), (RateLimitError("tpm", 30), 429)):
        fake["generator"] = _FakeGenerator(error)
        assert _post(client, ctx, "/stage", run_id=run["id"], index=1).status_code == status
    assert [s["done"] for s in _current(client, ctx)["stages"]] == [True] + [False] * 6
    fake["generator"] = generator
    assert _run_all(client, ctx, run)["stages"][6]["done"]
    assert len(generator.calls) == 7

    other = _start(client, ctx)  # 新しい比較に置き換わると、前の比較は続けられない
    assert _post(client, ctx, "/stage", run_id=run["id"], index=0).status_code == 400
    assert not any(s["done"] for s in other["stages"])
    assert client.delete(f"{ctx['url']}?dramaturgy_id={ctx['id']}").status_code == 200
    assert _current(client, ctx) is None


def test_partial_scenes_do_not_report_missing(client, ctx, fake):
    fake["generator"] = _Generator()
    scenes = _options(client, ctx)["scenes"]
    run = _run_all(client, ctx, _start(client, ctx, scene_ids=[scenes[0]["id"]], acts=False, characters=False))
    assert [s["kind"] for s in run["stages"]] == ["scene", "work", "summary"]
    assert not run["all_scenes"] and [d["kind"] for d in run["stages"][2]["differences"]] == ["differs"]


def test_baseline_and_version_stay_fixed(client, ctx, fake):
    """既定では最初の確定版の企画書と比べる。比較の途中で新しい版ができても、始めたときの版のまま比べる。"""
    fake["generator"] = _Generator()
    old = _start(client, ctx)
    draft = parse_yaml(client.post(f"/projects/{ctx['pid']}/drama-drafts", content="title: second\n"))
    base = f"/projects/{ctx['pid']}/drama-drafts/{draft['draft_id']}"
    patch = {"dramaturgies": [{"id": ctx["id"], "synopsis": "直したあらすじ", "proposal": {"logline": "直したログライン"}}]}
    assert client.post(f"{base}/apply", content=_dump(patch)).status_code == 200
    assert client.post(f"{base}/confirm", content="note: v2\n").status_code == 200
    _post(client, ctx, "/stage", run_id=old["id"], index=3)
    assert "客が山頂へ行く" in fake["generator"].calls[-1]["text"]
    for baseline, logline in (("first", "最初のログライン"), ("current", "直したログライン")):
        run = _start(client, ctx, baseline=baseline)
        _post(client, ctx, "/stage", run_id=run["id"], index=3)
        text = fake["generator"].calls[-1]["text"]
        assert logline in text and "直したあらすじ" in text


def test_record_selected_summary(client, ctx, fake):
    fake["generator"] = _Generator()
    run = _run_all(client, ctx, _start(client, ctx))
    difference = {k: v for k, v in run["stages"][-1]["differences"][0].items() if k != "recorded"}
    item = {"index": 0, **difference, "reason": "温泉の許可が取れなかった"}
    resp = _post(client, ctx, "/record", run_id=run["id"], items=[item])
    assert resp.status_code == 200, resp.text
    assert [d["recorded"] for d in parse_yaml(resp)["run"]["stages"][-1]["differences"]] == [True, False]
    log = parse_yaml(client.get(f"/projects/{ctx['pid']}/change-log?dramaturgy_id={ctx['id']}"))["entries"]
    assert len(log) == 1 and log[0]["source"] == "comparison" and log[0]["title"] == "行き先の変更"
    assert log[0]["intent"] == "温泉の許可が取れなかった" and log[0]["scenes"] == ["第1幕のシーン2 リフト", "第1幕"]
    assert log[0]["proposal_points"] == ["【企画と違う】企画書: 温泉へ行く → 今の作品: 山頂へ行く"]
    for items in ([item], [{**item, "index": 9}], []):  # 記録済み・サマリに無い・選んでいない
        assert _post(client, ctx, "/record", run_id=run["id"], items=items).status_code == 400

    report = parse_yaml(
        client.post(f"/projects/{ctx['pid']}/production-reports", content=_dump({"dramaturgy_id": ctx["id"], "stage": "script"}))
    )
    consistency = next(s for s in report["sections"] if s["key"] == "consistency")
    assert "温泉の許可が取れなかった" in str(consistency["facts"])

    _run_all(client, ctx, _start(client, ctx))
    assert "# 記録済みの変更\n* 行き先の変更" in fake["generator"].calls[-1]["text"]


def test_without_proposal(client, project, fake):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    client.post(f"{base}/import", content=WORLD)
    did = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]["id"]
    client.post(f"{base}/confirm", content="note: v1\n")
    ctx = {"id": did, "url": f"/projects/{pid}/proposal-comparison"}
    assert _options(client, ctx)["baselines"] == []
    resp = _post(client, ctx, "")
    assert resp.status_code == 400 and "企画書" in resp.json()["detail"]
