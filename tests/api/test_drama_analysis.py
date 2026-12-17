# tests/api/test_drama_analysis.py
"""
作品の分析(/projects/{id}/drama-analysis)の結合テスト。

- 文字数は空白を除き、目安の時間は350字=1分。想定再生時間・実再生時間の合計は値のあるシーンだけ
- 実再生時間は選んだ言語の音声のファイルの長さ。読めない音声は「音声はあるが長さは不明」にする
- draft_idが無ければ確定した版を読む
"""

import io

import pytest
from pydub import AudioSegment

from core.infra.store import recording_store
from tests.api.test_reconcile import WORLD
from tests.conftest import parse_yaml


def mp3_bytes(milliseconds: int) -> bytes:
    out = io.BytesIO()
    AudioSegment.silent(duration=milliseconds).export(out, format="mp3")
    return out.getvalue()


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    world = WORLD.replace("          title: リフト\n", "          title: リフト\n          expected_minutes: 1.5\n")
    world = world.replace("text: 道が混んでいた", 'text: "道が 混んでいた"')
    assert client.post(f"{base}/import", content=world).status_code == 200
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {"pid": pid, "base": base, "draft": draft["draft_id"], "id": dramaturgy["id"], "scenes": [s["id"] for s in scenes]}


def _analyze(client, ctx, **params):
    query = {"dramaturgy_id": ctx["id"], "draft_id": ctx["draft"], **params}
    return client.get(f"/projects/{ctx['pid']}/drama-analysis", params={k: v for k, v in query.items() if v is not None})


def test_figures_per_scene_act_and_work(client, project, ctx):
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][0], mp3_bytes(3000))
    resp = _analyze(client, ctx)
    assert resp.status_code == 200, resp.text
    result = parse_yaml(resp)
    assert result["source"] == "draft" and result["language"] == "ja"
    station, lift, summit = result["scenes"]
    assert [s["chars"] for s in result["scenes"]] == [3, 16, 0]  # 空白は数えない
    assert lift["line_count"] == 2 and lift["estimated_seconds"] == pytest.approx(16 / 350 * 60)
    assert lift["expected_seconds"] == 90 and station["expected_seconds"] is None
    assert station["recorded_seconds"] == pytest.approx(3, abs=0.2) and not lift["recorded"] and not summit["recorded"]
    totals = result["totals"]
    assert totals["chars"] == 19 and totals["scene_count"] == 3
    assert totals["expected_seconds"] == 90 and totals["expected_count"] == 1
    assert totals["recorded_count"] == 1 and totals["unrecorded_count"] == 1  # 台詞の無いシーンは数えない
    assert result["acts"][0]["totals"] == totals


def test_rerecorded_and_broken_files(client, project, ctx):
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][0], mp3_bytes(1000))
    _analyze(client, ctx)
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][0], mp3_bytes(4000))
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][1], b"broken")
    station, lift, _ = parse_yaml(_analyze(client, ctx))["scenes"]
    assert station["recorded_seconds"] == pytest.approx(4, abs=0.2)  # 録り直した長さ
    assert lift["recorded"] and lift["recorded_seconds"] is None


def test_confirmed_version_and_errors(client, ctx):
    assert _analyze(client, ctx, draft_id=None).status_code == 400  # まだ確定していない
    assert client.post(f"{ctx['base']}/confirm", content="note: v1\n").status_code == 200
    assert parse_yaml(_analyze(client, ctx, draft_id=None))["source"] == "confirmed"
    assert _analyze(client, ctx, draft_id=None, language="xx").status_code == 400
