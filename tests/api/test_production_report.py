# tests/api/test_production_report.py
"""
制作報告書(production-reports)と基本情報の固定項目(report-profile)の結合テスト。生成AIは偽物に差し替える。

- 事実は確定した正本から集める(進み具合・企画書との整合性・変更の記録)。企画書の基準は企画書の入った最初の確定版
- 下書きは直せ、MarkdownとPDF(下書きの印付き)で出せる。協議事項が無ければ6章を省く
- 章の文章は、選んだ章だけ生成AIに書かせる(書き手がaiになる)
- 発行したら直せず、次の報告書の「前回からの差分」の比較元になる
"""

import io

import pytest
import yaml
from pypdf import PdfReader

from core.prompt.production_report import ReportReply, SectionText
from core.service.process.genai import report_writer
from tests.api.test_ai_build import _FakeGenerator
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷}
dramaturgy:
  title: ハチ北
  input_language: ja
  synopsis: 西谷が山頂へ案内する
  proposal: {title: ハチ北の案内, logline: 迷子を防ぐ, intent: 周遊を促す, characters: [{name: 西谷}]}
  characters: [{ref: nishitani}]
  casts:
    - {key: c1, character: {ref: nishitani}, billing: lead}
  acts:
    - order: 0
      scenes:
        - order: 0
          title: 駅
          synopsis: 駅に着く
          script:
            lines:
              - {key: l1, order: 0, cast: {ref: c1}, text: ようこそ}
        - {order: 1, title: 山頂}
"""


def _confirm_new(client, pid, content):
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: x\n"))["draft_id"]
    base = f"/projects/{pid}/drama-drafts/{draft}"
    assert client.post(f"{base}/import" if content.startswith("characters") else f"{base}/edit", content=content).status_code == 200
    assert client.post(f"{base}/confirm", content="{}").status_code == 200
    return base


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    base = _confirm_new(client, pid, WORLD)
    did = parse_yaml(client.get(f"/projects/{pid}/drama-model"))["dramaturgies"][0]["id"]
    # 企画書を変えて確定し直す(基準は最初の版の企画書)
    _confirm_new(client, pid, f"dramaturgies: [{{id: {did}, proposal: {{logline: 迷子を防ぎ、周遊を促す}}}}]")
    log = {"dramaturgy_id": did, "title": "ログラインを広げた", "intent": "周遊の目的をはっきりさせるため", "proposal_points": ["ログライン"]}
    assert client.post(f"/projects/{pid}/change-log", content=yaml.safe_dump(log, allow_unicode=True)).status_code == 200
    return {"pid": pid, "did": did, "url": f"/projects/{pid}/production-reports", "base": base}


def _create(client, ctx, stage="script"):
    return client.post(ctx["url"], content=yaml.safe_dump({"dramaturgy_id": ctx["did"], "stage": stage}))


def _put(client, ctx, number, **values):
    return client.put(f"{ctx['url']}/{number}", content=yaml.safe_dump({"dramaturgy_id": ctx["did"], **values}, allow_unicode=True))


def _markdown(client, ctx, number):
    resp = client.get(f"{ctx['url']}/{number}/markdown", params={"dramaturgy_id": ctx["did"]})
    assert resp.status_code == 200
    return resp.text


def test_create_collects_facts_from_confirmed_model(client, ctx):
    resp = _create(client, ctx)
    assert resp.status_code == 200, resp.text
    report = parse_yaml(resp)
    assert (report["number"], report["status"], report["stage_label"]) == (1, "draft", "台本")
    items = {i["label"]: i for i in report["facts"]["progress"]["items"]}
    assert (items["台本"]["done"], items["台本"]["total"]) == (1, 2)
    assert (items["シーンのあらすじ"]["done"], items["演出"]["done"]) == (1, 0)
    fields = {f["label"]: f for f in report["facts"]["consistency"]["fields"]}
    assert fields["ログライン"] == {"label": "ログライン", "baseline": "迷子を防ぐ", "current": "迷子を防ぎ、周遊を促す", "changed": True}
    assert not fields["企画意図"]["changed"]
    assert report["facts"]["consistency"]["changes"][0]["intent"] == "周遊の目的をはっきりさせるため"
    assert [s["key"] for s in report["sections"]] == ["overview", "progress", "consistency", "diff"]
    diff_facts = report["sections"][3]["facts"]  # 画面に出す事実は、Markdownではなく表・箇条書きの形
    assert diff_facts[0]["kind"] == "ul" and "前回の報告書はありません" in diff_facts[0]["items"][0]
    progress_table = report["sections"][1]["facts"][0]
    assert progress_table["kind"] == "table" and progress_table["headers"] == ["工程", "状況", "割合"]
    assert _create(client, ctx).status_code == 400  # 下書きは1つだけ


def test_draft_editing_and_exports(client, ctx):
    _create(client, ctx)
    profile = {"dramaturgy_id": ctx["did"], "business_name": "香美町音声ガイド制作業務", "client": "香美町"}
    assert parse_yaml(client.put(f"/projects/{ctx['pid']}/report-profile", content=yaml.safe_dump(profile, allow_unicode=True)))["client"] == "香美町"
    resp = _put(client, ctx, 1, report_date="2026-12-11", sections=[{"key": "overview", "text": "本業務は…\n\n第2段落"}])
    assert resp.status_code == 200, resp.text
    basic = {b["label"]: b["value"] for b in parse_yaml(resp)["basic"]}  # 画面の基本情報は項目と内容の組
    assert (basic["報告書"], basic["報告日"], basic["業務名"], basic["発注者"]) == ("第1報", "2026-12-11", "香美町音声ガイド制作業務", "香美町")
    assert "受注者" not in basic  # 入れていない固定項目は載せない
    md = _markdown(client, ctx, 1)
    assert md.startswith("# 制作報告書(第1報)(下書き)")
    assert "| 業務名 | 香美町音声ガイド制作業務 |" in md and "## 2. 案件概要\n\n本業務は…\n\n第2段落" in md
    assert "## 3. 業務進捗状況" in md and "| 台本 | 1 / 2 | 50% |" in md
    assert "| ログライン | 迷子を防ぐ | 迷子を防ぎ、周遊を促す |" in md
    assert "行政側への確認・協議事項" not in md  # 無ければ章を省く

    _put(client, ctx, 1, consultation=["録音の立ち会いの日程", " "])
    assert "## 6. 行政側への確認・協議事項\n\n- 録音の立ち会いの日程" in _markdown(client, ctx, 1)
    pdf = client.get(f"{ctx['url']}/1/pdf", params={"dramaturgy_id": ctx["did"]})
    assert pdf.headers["content-type"] == "application/pdf"
    text = "".join(p.extract_text() for p in PdfReader(io.BytesIO(pdf.content)).pages).replace(" ", "")
    assert "下書き(未発行)" in text and "録音の立ち会いの日程" in text

    assert _put(client, ctx, 1, report_date="12/11").status_code == 400
    assert _put(client, ctx, 1, sections=[{"key": "nope", "text": "x"}]).status_code == 400
    assert client.get(f"{ctx['url']}/9", params={"dramaturgy_id": ctx["did"]}).status_code == 404


def test_generate_only_selected_sections(client, ctx, monkeypatch):
    _create(client, ctx)
    generator = _FakeGenerator(ReportReply(sections=[SectionText(key="progress", text="台本は2シーン中1シーンが完成した。"),
                                                     SectionText(key="diff", text="選んでいない章")], warnings=[]))  # fmt: skip
    tasks = []
    monkeypatch.setattr(report_writer, "build_task_text_generator", lambda project, task, config=None: tasks.append(task) or generator)
    body = {"dramaturgy_id": ctx["did"], "sections": ["progress"]}
    result = parse_yaml(client.post(f"{ctx['url']}/1/generate", content=yaml.safe_dump(body)))
    assert tasks == ["write_report"]
    sections = {s["key"]: s for s in result["report"]["sections"]}
    assert (sections["progress"]["source"], sections["progress"]["text"]) == ("ai", "台本は2シーン中1シーンが完成した。")
    assert sections["diff"]["text"] == "" and sections["diff"]["source"] == "manual"  # 選んでいない章は変えない
    request = generator.calls[0]["messages"][0].text
    assert "| 台本 | 1 / 2 | 50% |" in request and "## progress: 業務進捗状況" in request
    assert "## diff" not in request
    assert "制作報告書を書く" in generator.calls[0]["system"]
    empty = {"dramaturgy_id": ctx["did"], "sections": []}
    assert client.post(f"{ctx['url']}/1/generate", content=yaml.safe_dump(empty)).status_code == 400


def test_issue_freezes_and_next_report_diffs(client, ctx):
    _create(client, ctx, "scenes")
    issued = parse_yaml(client.post(f"{ctx['url']}/1/issue", content=yaml.safe_dump({"dramaturgy_id": ctx["did"]})))
    assert issued["status"] == "issued" and issued["issued_at"]
    assert _put(client, ctx, 1, consultation=["x"]).status_code == 400
    assert client.delete(f"{ctx['url']}/1", params={"dramaturgy_id": ctx["did"]}).status_code == 400
    assert "(下書き)" not in _markdown(client, ctx, 1)

    # 台本を足して確定し、第2報(最終報告)を作る
    did = ctx["did"]
    content = parse_yaml(client.get(f"/projects/{ctx['pid']}/drama-model"))
    scene = next(s for a in content["dramaturgies"][0]["acts"] for s in a["scenes"] if s["title"] == "山頂")
    cast = content["dramaturgies"][0]["casts"][0]["key"]
    _confirm_new(client, ctx["pid"], f"dramaturgies: [{{id: {did}, acts: [{{id: {content['dramaturgies'][0]['acts'][0]['id']}, scenes: [{{id: {scene['id']}, "
                 f"script: {{lines: [{{order: 0, cast: {{ref: {cast}}}, text: 絶景です}}]}}}}]}}]}}]")  # fmt: skip
    second = parse_yaml(_create(client, ctx, "final"))
    assert second["number"] == 2 and second["final"]
    diff = second["facts"]["diff"]
    assert diff["previous_number"] == 1
    assert {"label": "台本", "before": 1, "after": 2, "total": 2} in diff["progress"]
    md = _markdown(client, ctx, 2)
    assert "## 3. 制作工程の実施実績" in md and "版の確定の履歴" in md
    assert "比較元: 第1報" in md and "| 台本 | 1 | 2 / 2 |" in md
    listed = parse_yaml(client.get(ctx["url"], params={"dramaturgy_id": did}))
    assert [(r["number"], r["status"]) for r in listed["reports"]] == [(1, "issued"), (2, "draft")]
    assert listed["stages"]["final"] == "最終報告"
    assert client.delete(f"{ctx['url']}/2", params={"dramaturgy_id": did}).status_code == 200
