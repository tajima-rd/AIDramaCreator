"""
用語辞書(terms)の結合テスト。保存と整え方・誤りの断り方・CSVの書き出しと取り込み・別のプロジェクトからの取り込みと、表記が同じ見出しの扱い。
"""

import base64
import csv
import io

import pytest
import yaml

from core.infra.store import project_registry_store
from core.service.process.edit.project_editor import create_project_files
from tests.conftest import parse_yaml

TAJIMA = {
    "kind": "place",
    "description": "架空の地方",
    "forms": [
        {"language": "ja", "text": "但馬", "readings": [{"scheme": "kana", "text": "たじま"}]},
        {"language": "ja", "text": "タジマ"},
        {"language": "en", "text": "Tajima", "readings": [{"scheme": "respelling", "text": "TAH-jee-mah"}]},
    ],
}


def _create(client, pid, term):
    resp = client.post(f"/projects/{pid}/terms", content=yaml.safe_dump(term, allow_unicode=True))
    assert resp.status_code == 200, resp.text
    return parse_yaml(resp)


def _terms(client, pid):
    return parse_yaml(client.get(f"/projects/{pid}/terms"))["terms"]


def _import(client, pid, body):
    return client.post(f"/projects/{pid}/terms/import", content=yaml.safe_dump(body, allow_unicode=True))


def _csv(rows):
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), restval="")
    writer.writeheader()
    writer.writerows(rows)
    return base64.b64encode(out.getvalue().encode("utf-8-sig")).decode()


@pytest.fixture
def other_project(tmp_path):
    root_dir = tmp_path / "TEST_PROJECT_01"
    project = create_project_files(str(root_dir), "TEST_PROJECT_01")
    project_registry_store.register_project(project.project_id, str(root_dir))
    return project


def test_save_normalizes_preferred_and_default(client, project):
    pid = project.project_id
    listing = parse_yaml(client.get(f"/projects/{pid}/terms"))
    assert listing["terms"] == []
    assert "place" in listing["kinds"] and "kana" in listing["schemes"]

    saved = _create(client, pid, TAJIMA)
    assert saved["id"] and saved["created_at"]
    ja = [f for f in saved["forms"] if f["language"] == "ja"]
    # 言語ごとに代表の表記が1つ(指定が無ければ最初)、表記ごとに既定の読みが1つ
    assert [f["is_preferred"] for f in ja] == [True, False]
    assert saved["forms"][0]["readings"][0]["is_default"] is True
    assert saved["forms"][2]["is_preferred"] is True

    # 書き直す: 異表記を代表にし、文脈つきの読みを足す
    term = dict(saved)
    term["forms"] = [
        {"language": "ja", "text": "但馬", "readings": [
            {"scheme": "kana", "text": "たじま"},
            {"scheme": "kana", "text": "たんば", "is_default": False, "context": "古い呼び方", "accent": "0"},
        ]},
        {"language": "ja", "text": "タジマ", "is_preferred": True},
    ]  # fmt: skip
    resp = client.put(f"/projects/{pid}/terms/{saved['id']}", content=yaml.safe_dump(term, allow_unicode=True))
    assert resp.status_code == 200, resp.text
    updated = parse_yaml(resp)
    assert updated["created_at"] == saved["created_at"]
    assert [f["is_preferred"] for f in updated["forms"]] == [False, True]
    assert updated["forms"][0]["readings"][1] == {
        "scheme": "kana", "text": "たんば", "is_default": False, "context": "古い呼び方", "accent": "0",
    }  # fmt: skip
    assert len(_terms(client, pid)) == 1


@pytest.mark.parametrize(
    ("term", "message"),
    [
        ({"kind": "place", "forms": []}, "表記が少なくとも1つ"),
        ({"kind": "planet", "forms": [{"language": "ja", "text": "星"}]}, "見出しの種類"),
        ({"kind": "item", "forms": [{"language": "xx", "text": "星"}]}, "言語"),
        ({"kind": "item", "forms": [{"language": "ja", "text": "星"}, {"language": "ja", "text": " 星 "}]}, "2つ"),
        ({"kind": "item", "forms": [{"language": "ja", "text": "星", "readings": [{"scheme": "morse", "text": "x"}]}]}, "読みの書き方"),
    ],
)
def test_save_rejects_invalid(client, project, term, message):
    resp = client.post(f"/projects/{project.project_id}/terms", content=yaml.safe_dump(term, allow_unicode=True))
    assert resp.status_code == 400
    assert message in resp.json()["detail"]


def test_update_and_delete_missing_term_is_404(client, project):
    pid = project.project_id
    body = yaml.safe_dump(TAJIMA, allow_unicode=True)
    assert client.put(f"/projects/{pid}/terms/nope", content=body).status_code == 404
    assert client.delete(f"/projects/{pid}/terms/nope").status_code == 404
    saved = _create(client, pid, TAJIMA)
    assert client.delete(f"/projects/{pid}/terms/{saved['id']}").status_code == 204
    assert _terms(client, pid) == []


def test_csv_round_trip_and_new_rows(client, project):
    pid = project.project_id
    saved = _create(client, pid, TAJIMA)
    resp = client.get(f"/projects/{pid}/terms/csv")
    assert resp.status_code == 200
    rows = list(csv.DictReader(io.StringIO(resp.content.decode("utf-8-sig"), newline="")))
    # 1行=1つの読み。読みの無い表記も1行。見出しの列は最初の行だけ
    assert [(r["language"], r["form"], r["reading"]) for r in rows] == [
        ("ja", "但馬", "たじま"), ("ja", "タジマ", ""), ("en", "Tajima", "TAH-jee-mah"),
    ]  # fmt: skip
    assert (rows[0]["kind"], rows[1]["kind"]) == ("place", "")
    assert {r["term_id"] for r in rows} == {saved["id"]}

    # そのまま戻しても変わらない
    result = parse_yaml(_import(client, pid, {"source": "csv", "content_base64": _csv(rows), "apply": True}))
    assert [i["status"] for i in result["items"]] == ["unchanged"]

    # 直した行と、term_idの無い新しい見出し(kindで始まり、kindの無い行が続き)
    rows[0]["description"] = "架空の地方(改)"
    rows += [
        {"term_id": "", "kind": "item", "language": "ja", "form": "天羽衣", "is_preferred": "1", "scheme": "kana", "reading": "あまのはごろも"},
        {"term_id": "", "kind": "", "language": "en", "form": "Celestial Robe"},
    ]  # fmt: skip
    data = _csv(rows)
    preview = parse_yaml(_import(client, pid, {"source": "csv", "content_base64": data}))
    assert preview["applied"] is False
    assert [i["status"] for i in preview["items"]] == ["update", "add"]
    assert len(_terms(client, pid)) == 1  # 確かめるだけでは変わらない
    result = parse_yaml(_import(client, pid, {"source": "csv", "content_base64": data, "apply": True}))
    assert (result["added"], result["updated"]) == (1, 1)
    terms = _terms(client, pid)
    assert terms[0]["description"] == "架空の地方(改)"
    assert [(f["language"], f["text"]) for f in terms[1]["forms"]] == [("ja", "天羽衣"), ("en", "Celestial Robe")]


@pytest.mark.parametrize(
    ("row", "message"),
    [
        ({"term_id": "", "kind": "", "language": "ja", "form": "x"}, "どの見出し"),
        ({"term_id": "", "kind": "item", "language": "ja", "form": "x", "scheme": "", "reading": "えっくす"}, "scheme"),
        ({"term_id": "", "kind": "item", "language": "ja", "form": "x", "is_preferred": "maybe"}, "is_preferred"),
        ({"term_id": "", "kind": "item", "language": "", "form": "x"}, "language"),
    ],
)
def test_csv_rejects_invalid_rows(client, project, row, message):
    full = {c: "" for c in ["term_id", "kind", "language", "form", "is_preferred", "scheme", "reading"]} | row
    resp = _import(client, project.project_id, {"source": "csv", "content_base64": _csv([full])})
    assert resp.status_code == 400
    assert message in resp.json()["detail"]


def test_import_from_project_with_conflicts(client, project, other_project):
    pid, src = project.project_id, other_project.project_id
    mine = _create(client, pid, TAJIMA)
    _create(client, src, {**TAJIMA, "description": "向こうの但馬"})  # 代表の表記が同じ、idは別
    _create(client, src, {"kind": "creature", "forms": [{"language": "ja", "text": "雪狐"}]})

    assert _import(client, pid, {"source": "project", "source_project_id": pid}).status_code == 400
    preview = parse_yaml(_import(client, pid, {"source": "project", "source_project_id": src}))
    assert [i["status"] for i in preview["items"]] == ["conflict", "add"]
    conflict = preview["items"][0]
    assert conflict["existing"]["id"] == mine["id"]

    # 扱いを選ばなければ反映しない
    body = {"source": "project", "source_project_id": src, "apply": True}
    assert _import(client, pid, body).status_code == 400
    assert len(_terms(client, pid)) == 1

    # 取り込む側で上書き(今のidを保つ)
    result = parse_yaml(_import(client, pid, {**body, "resolutions": {conflict["key"]: "incoming"}}))
    assert (result["added"], result["updated"], result["skipped"]) == (1, 1, 0)
    terms = _terms(client, pid)
    assert [t["id"] == mine["id"] for t in terms] == [True, False]
    assert terms[0]["description"] == "向こうの但馬"

    # 両方残す: もう一度取り込むと、上書きした見出しとは別に足される(雪狐は同じidなのでunchanged)
    again = parse_yaml(_import(client, pid, {**body, "resolutions": {conflict["key"]: "both"}}))
    assert [i["status"] for i in again["items"]] == ["conflict", "unchanged"]
    assert len(_terms(client, pid)) == 3


# ---------------------------------------------------------------------------
# 台本からの収集(Collect from Script)。生成AIは偽物に差し替える
# ---------------------------------------------------------------------------

SCRIPT_WORLD = """
characters:
  - {key: nishitani, name: 西谷}
dramaturgy:
  title: ハチ北
  input_language: ja
  characters: [{ref: nishitani}]
  casts:
    - {key: nishitani_cast, character: {ref: nishitani}}
  acts:
    - order: 0
      scenes:
        - order: 0
          title: 但馬の朝
          script:
            lines:
              - {key: l1, order: 0, cast: {ref: nishitani_cast}, text: ハチ北へようこそ。但馬牛もあるで。}
              - {key: l2, order: 1, cast: {ref: nishitani_cast}, text: ハチ北の雪はええよ。}
        - order: 1
          title: 鉢伏山
          script:
            lines:
              - {key: l3, order: 0, cast: {ref: nishitani_cast}, text: 但馬は広い。}
        - {order: 2, title: 台詞なし}
"""


@pytest.fixture
def fake_extract(monkeypatch):
    from core.service.process.genai import term_extractor

    state = {"tasks": [], "generator": None}

    def build(project, task_code, config=None):
        state["tasks"].append(task_code)
        return state["generator"]

    monkeypatch.setattr(term_extractor, "build_task_text_generator", build)
    return state


def _script_ctx(client, pid, world=SCRIPT_WORLD):
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=world)
    assert resp.status_code == 200, resp.text
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {"draft_id": created["draft_id"], "dramaturgy_id": dramaturgy["id"], "scene_ids": [s["id"] for s in scenes]}


def _extract(client, pid, ctx, scene_index=0, **override):
    body = {"dramaturgy_id": ctx["dramaturgy_id"], "scene_id": ctx["scene_ids"][scene_index], "draft_id": ctx["draft_id"], **override}
    return client.post(f"/projects/{pid}/terms/extract", content=yaml.safe_dump(body, allow_unicode=True))


def test_extract_terms_from_one_scene(client, project, fake_extract):
    from core.prompt.term_extraction import TermCandidateDraft, TermExtractionReply
    from tests.api.test_ai_build import _FakeGenerator

    pid = project.project_id
    ctx = _script_ctx(client, pid)
    _create(client, pid, {"kind": "place", "forms": [{"language": "ja", "text": "但馬"}]})
    reply = TermExtractionReply(
        terms=[
            TermCandidateDraft(text="ハチ北", kind="place", reading="はちきた", description="スキー場"),
            TermCandidateDraft(text="但馬", kind="place", reading="たじま", description=""),
            TermCandidateDraft(text="但馬牛", kind="spot", reading=" たじまうし ", description="牛"),
            TermCandidateDraft(text="竜宮城", kind="place", reading="りゅうぐうじょう", description=""),
            TermCandidateDraft(text="ハチ北", kind="item", reading="", description="重複"),
        ]
    )
    fake_extract["generator"] = generator = _FakeGenerator(reply)

    resp = _extract(client, pid, ctx)
    assert resp.status_code == 200, resp.text
    result = parse_yaml(resp)
    assert fake_extract["tasks"] == ["extract_terms"]
    assert result["language"] == "ja"
    by_text = {c["text"]: c for c in result["candidates"]}
    assert list(by_text) == ["ハチ北", "但馬牛"]
    assert by_text["ハチ北"] == {
        "text": "ハチ北",
        "kind": "place",
        "reading": "はちきた",
        "scheme": "kana",
        "description": "スキー場",
        "scenes": ["1-1 但馬の朝"],
        "occurrences": 2,
    }
    assert by_text["但馬牛"]["kind"] == "other"  # 一覧に無い種類
    assert by_text["但馬牛"]["reading"] == "たじまうし"
    assert result["registered"] == ["但馬"]
    assert "竜宮城" in result["warnings"][0]
    # 送るのはそのシーンだけ(題と「人物: 台詞」)
    sent = generator.calls[0]["messages"][0].text
    assert "西谷: ハチ北へようこそ。" in sent and "但馬は広い" not in sent
    # 用語辞書は変えない
    assert [f["text"] for t in _terms(client, pid) for f in t["forms"]] == ["但馬"]

    # 題だけに出てくる言葉は1回
    fake_extract["generator"] = _FakeGenerator(TermExtractionReply(terms=[TermCandidateDraft(text="鉢伏山", kind="place", reading="", description="")]))
    result = parse_yaml(_extract(client, pid, ctx, scene_index=1))
    assert [(c["text"], c["occurrences"], c["scenes"]) for c in result["candidates"]] == [("鉢伏山", 1, ["1-2 鉢伏山"])]


def test_extract_terms_rejects_invalid_requests(client, project, fake_extract):
    pid = project.project_id
    ctx = _script_ctx(client, pid)
    resp = _extract(client, pid, ctx, scene_index=2)
    assert resp.status_code == 400 and "台詞がありません" in resp.text
    resp = _extract(client, pid, ctx, scene_id="missing")
    assert resp.status_code == 400 and "シーンが見つかりません" in resp.text
    resp = _extract(client, pid, ctx, dramaturgy_id="missing")
    assert resp.status_code == 400 and "作品が見つかりません" in resp.text
    ctx = _script_ctx(client, pid, SCRIPT_WORLD.replace("  input_language: ja\n", ""))
    resp = _extract(client, pid, ctx)
    assert resp.status_code == 400 and "Input Language" in resp.text
    assert fake_extract["tasks"] == []


class _TruncatingGenerator:
    """台詞がmax_lines行より多い台本を送られると、出力が上限で切れたことにする偽の生成AI。返すのは送られた台詞の最初の3文字。"""

    def __init__(self, max_lines):
        self.max_lines = max_lines
        self.sent = []

    def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
        from core.genai import OutputTruncatedError

        script = prompt[0].text.split("\n# 台本\n", 1)[1]
        lines = [x for x in script.splitlines() if x and not x.startswith("#")]
        self.sent.append(len(lines))
        if len(lines) > self.max_lines:
            raise OutputTruncatedError("truncated")
        return schema(terms=[{"text": x.split(": ", 1)[1][:3], "kind": "place", "reading": "", "description": ""} for x in lines])


def test_extract_terms_splits_scene_when_output_is_truncated(client, project, fake_extract):
    pid = project.project_id
    ctx = _script_ctx(client, pid)
    fake_extract["generator"] = generator = _TruncatingGenerator(max_lines=1)
    resp = _extract(client, pid, ctx)
    assert resp.status_code == 200, resp.text
    # 2行を1回で送って切れ、1行ずつに分けて送り直した
    assert generator.sent == [2, 1, 1]
    assert [c["text"] for c in parse_yaml(resp)["candidates"]] == ["ハチ北"]

    # 1行でも切れるなら、分かる文言で断る(500にしない)
    fake_extract["generator"] = _TruncatingGenerator(max_lines=0)
    resp = _extract(client, pid, ctx)
    assert resp.status_code == 400 and "長さの上限" in resp.text
