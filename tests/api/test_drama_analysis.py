# tests/api/test_drama_analysis.py
"""
作品の分析(/projects/{id}/drama-analysis)の結合テスト。

- 文字数は空白を除き、目安の時間は350字=1分。想定再生時間・実再生時間の合計は値のあるシーンだけ
- 実再生時間は選んだ言語の音声のファイルの長さ。読めない音声は「音声はあるが長さは不明」にする
- draft_idが無ければ確定した版を読む
- 制作時間は、生成AIを呼んだ時間の記録と、記録を始める前の対話・音声からの推定の合計
"""

import io

import pytest
from pydub import AudioSegment

from core.infra.store import ai_build_store, genai_usage_store, recording_store
from core.service.process.genai.llm_role import TASK_LLM_ROLES
from core.service.process.production.production_time_estimator import (
    CATEGORIES,
    DEFAULT_SECONDS,
    MIN_SAMPLES,
)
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


def _production_time(client, ctx):
    result = parse_yaml(_analyze(client, ctx))["production_time"]
    return result, {item["category"]: item for item in result["items"]}


def _exchange(db_path, dramaturgy_id, step):
    ai_build_store.add_exchange(db_path, dramaturgy_id, step, None, "dialogue", "要望", [], "返事", {}, None)


def test_production_time_estimates_work_done_before_measuring(client, project, ctx):
    empty, _ = _production_time(client, ctx)
    assert empty["items"] == [] and empty["total_seconds"] == 0 and empty["measured_since"] is None

    db_path = project.layout.project_db_path
    _exchange(db_path, ctx["id"], "script")
    _exchange(db_path, ctx["id"], "translation:en")  # 言語ごとの工程
    _exchange(db_path, "another-work", "script")
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][1], mp3_bytes(1000))  # 台詞2つ
    result, items = _production_time(client, ctx)
    assert list(items) == ["script", "translation", "recording"]
    assert items["script"]["estimated_count"] == 1 and items["recording"]["estimated_count"] == 2
    assert items["script"]["estimated_seconds"] == DEFAULT_SECONDS["write_dialogue"]
    assert items["recording"]["estimated_seconds"] == 2 * DEFAULT_SECONDS["speech"]
    assert result["measured_seconds"] == 0 and result["total_seconds"] == result["estimated_seconds"]


def test_production_time_does_not_count_measured_work_twice(client, project, ctx):
    db_path = project.layout.project_db_path
    _exchange(db_path, ctx["id"], "script")  # 記録を始める前
    for _ in range(MIN_SAMPLES):
        genai_usage_store.add_usage(db_path, ctx["id"], "write_dialogue", 1, 10.0, True)
        _exchange(db_path, ctx["id"], "script")  # 記録のある対話
    genai_usage_store.add_usage(db_path, ctx["id"], "write_dialogue", 1, 30.0, False)  # 失敗も待った時間
    genai_usage_store.add_usage(db_path, "another-work", "write_dialogue", 1, 10.0, True)
    genai_usage_store.add_usage(db_path, ctx["id"], "speech", 2, 8.0, True, ctx["scenes"][1], "ja")
    recording_store.save_recording(project.layout, ctx["id"], "ja", ctx["scenes"][1], mp3_bytes(1000))
    genai_usage_store.add_usage(db_path, ctx["id"], "new_task", 1, 5.0, True)
    result, items = _production_time(client, ctx)
    script = items["script"]
    assert (script["measured_count"], script["measured_seconds"]) == (MIN_SAMPLES + 1, 10.0 * MIN_SAMPLES + 30)
    assert (script["estimated_count"], script["estimated_seconds"]) == (1, 10.0)  # 既定でなく、このプロジェクトの平均
    assert items["recording"]["measured_seconds"] == 8 and items["recording"]["estimated_count"] == 0
    assert items["other"]["measured_seconds"] == 5
    assert result["measured_since"] and result["total_seconds"] == pytest.approx(80 + 8 + 5 + 10)


def test_every_task_has_a_production_category():
    tasks = {task for names in CATEGORIES.values() for task in names}
    assert set(TASK_LLM_ROLES) - tasks == {"answer_question", "design_sound"}  # まだ使っていないタスク
