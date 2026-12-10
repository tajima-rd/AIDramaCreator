# tests/api/test_script_pdf.py
"""
台本のPDF(script-pdf)の結合テスト。全シーンの見出し・話者・台詞が載ること、文字数の数え方、誤りの断り方。
"""

import io

import pytest
from pypdf import PdfReader

from core.service.process.edit.script_pdf_exporter import length_label, script_length
from tests.api.test_script_csv import WORLD
from tests.conftest import parse_yaml


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=WORLD)
    assert resp.status_code == 200, resp.text
    return {"base": base, "id": parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]["id"]}


def test_pdf_has_all_scenes_and_lines(client, ctx):
    resp = client.get(f"{ctx['base']}/script-pdf", params={"dramaturgy_id": ctx["id"]})
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == "application/pdf"
    reader = PdfReader(io.BytesIO(resp.content))
    text = "".join(page.extract_text() for page in reader.pages).replace(" ", "")
    for expected in ["ハチ北", "Act1·Scene1駅", "Act1·Scene2リフト", "Act2·Scene1山頂", "場所:第1リフト",
                     "客が駅に着く", "西谷", "ようこそ", "どうも", "(台詞はまだありません)"]:  # fmt: skip
        assert expected in text, expected
    assert reader.metadata.title == "ハチ北"


def test_pdf_unknown_dramaturgy_is_400(client, ctx):
    resp = client.get(f"{ctx['base']}/script-pdf", params={"dramaturgy_id": "no-such"})
    assert resp.status_code == 400


def test_length_counts_like_console():
    assert script_length("あい う\nえ😀") == 5  # 空白・改行は数えない。絵文字は1文字
    assert length_label(700) == "700字 · 約2.0分"
