# tests/api/test_ai_build_translation.py
"""
AI EditorのTranslationの工程(シーンごと・言語ごと)と、作品の言語ごとの翻訳の方針(Dramaturgy.translation_notes)の結合テスト。
生成AIは偽物に差し替える(提供元を呼ばない)。

- 翻訳の方針はモデル定義YAML・下書き・確定した版を通り、同じ言語は2つ持てない
- 訳すときは、文化も考える指示(作品に特有の例は書かない)・その言語の翻訳の方針・作品と聞き手・話す人物の関係を渡す(ScenesタブのTranslationも同じ)
- ワンショットはシーンを訳し、対話は利用者の指示で今の訳文を確かめて直す台詞だけを提案する。Applyはその言語の訳文だけを書き換え、
  ほかの言語の訳文は残す。会話は言語ごとに分ける
"""

import pytest
import yaml

from core.prompt.scene_translation import (
    LineTranslation,
    SceneTranslationReply,
    TranslationBuildReply,
)
from core.service.process.genai import ai_builder, scene_translator
from tests.api.test_ai_build import _FakeGenerator
from tests.api.test_scene_translation import WORLD as BASE_WORLD
from tests.conftest import parse_yaml

WORLD = BASE_WORLD.replace(
    "  output_language: zh-CN\n",
    "  output_language: zh-CN\n"
    "  proposal: {logline: 家族連れの父親を案内する, target_area: 香美町}\n"
    "  relationships: [{ref: guide_guest}]\n"
    "  translation_notes: [{language: en, text: 客への呼びかけ「お父さん」は Dad と訳さない}]\n",
).replace(
    "dramaturgy:\n",
    "relationships:\n  - {key: guide_guest, source: {ref: nishitani}, target: {ref: guest}, label: 案内役と客, form_of_address: お父さん}\n"
    "dramaturgy:\n",
    1,
)


@pytest.fixture
def fake(monkeypatch):
    state = {"tasks": [], "generator": None}

    def build(project, task_code, config=None):
        state["tasks"].append(task_code)
        return state["generator"]

    monkeypatch.setattr(ai_builder, "build_task_text_generator", build)
    monkeypatch.setattr(scene_translator, "build_task_text_generator", build)
    return state


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=WORLD)
    assert resp.status_code == 200, resp.text
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {"pid": pid, "base": base, "draft_id": created["draft_id"], "did": dramaturgy["id"], "scene": scenes[0]["id"],
            "ai": f"/projects/{pid}/ai-build"}  # fmt: skip


def _dramaturgy(client, ctx):
    return parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]


def _send(client, ctx, mode, text="", language="en"):
    body = {"draft_id": ctx["draft_id"], "dramaturgy_id": ctx["did"], "scene_id": ctx["scene"], "mode": mode, "text": text,
            "language": language}  # fmt: skip
    return client.post(f"{ctx['ai']}/translation/messages", content=yaml.safe_dump(body, allow_unicode=True))


def _translations(client, ctx):
    scene = next(s for s in _dramaturgy(client, ctx)["acts"][0]["scenes"] if s["id"] == ctx["scene"])
    lines = {line["key"]: line["order"] for line in scene["script"]["lines"]}
    return {
        lines[e["line"]["ref"]]: {t["language"]: t["text"] for t in e.get("translations") or []}
        for e in scene.get("elements") or []
    }


def _reply(*items, has_proposal=True, message="訳しました"):
    return TranslationBuildReply(message=message, has_proposal=has_proposal, evidence=[], questions=[], warnings=[],
                                 translations=[LineTranslation(number=n, translated_text=t) for n, t in items])  # fmt: skip


def test_translation_notes_round_trip(client, ctx):
    assert _dramaturgy(client, ctx)["translation_notes"] == [{"language": "en", "text": "客への呼びかけ「お父さん」は Dad と訳さない"}]
    notes = [{"language": "en", "text": "呼びかけは省く"}, {"language": "zh-CN", "text": "敬語を使う"}]
    patch = {"dramaturgies": [{"id": ctx["did"], "translation_notes": notes}]}
    assert client.post(f"{ctx['base']}/edit", content=yaml.safe_dump(patch, allow_unicode=True)).status_code == 200
    assert _dramaturgy(client, ctx)["translation_notes"] == notes  # 一覧ごと置き換える
    assert client.post(f"{ctx['base']}/confirm", content="{}").status_code == 200
    model = parse_yaml(client.get(f"/projects/{ctx['pid']}/drama-model"))
    assert model["dramaturgies"][0]["translation_notes"] == notes  # 確定した版にも入る
    twice = {"dramaturgies": [{"id": ctx["did"], "translation_notes": [{"language": "en", "text": "a"}, {"language": "en", "text": "b"}]}]}
    draft = parse_yaml(client.post(f"/projects/{ctx['pid']}/drama-drafts", content="title: x\n"))["draft_id"]
    resp = client.post(f"/projects/{ctx['pid']}/drama-drafts/{draft}/edit", content=yaml.safe_dump(twice))
    assert resp.status_code == 400 and "2つ" in resp.text


def test_scene_translation_localizes_with_notes_audience_and_relations(client, ctx, fake):
    fake["generator"] = _FakeGenerator(SceneTranslationReply(translations=[LineTranslation(number=1, translated_text="Welcome.")], warnings=[]))
    body = {"dramaturgy_id": ctx["did"], "scene_id": ctx["scene"], "language": "en"}
    assert client.post(f"{ctx['base']}/scene-translation", content=yaml.safe_dump(body)).status_code == 200
    call = fake["generator"].calls[0]
    request = call["messages"][0].text
    assert "# 翻訳の方針(利用者がこの言語について決めたこと。必ず従う)\n客への呼びかけ「お父さん」は Dad と訳さない" in request
    assert "* ログライン: 家族連れの父親を案内する" in request
    assert "* 西谷 → 客: 案内役と客 / 呼び方: お父さん" in request
    assert "言葉の意味だけでなく、訳す言語の文化圏の習慣・感じ方も含めて考える" in call["system"]
    assert "Dad" not in call["system"] and "お父さん" not in call["system"]  # 作品に特有のことは本体の指示に書かない(翻訳の方針・カスタム指示で)


def test_one_shot_translates_and_apply_keeps_other_languages(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply((1, "[excited] Welcome."), (2, "Thanks."), (3, "Let's go."), (9, "x")))
    resp = _send(client, ctx, "one_shot")
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    assert fake["tasks"] == ["translate"]
    assert message["step"] == "translation:en"
    assert [line["translated_text"] for line in message["proposal"]["lines"]] == ["[excited] Welcome.", "Thanks.", "Let's go."]
    assert any("台詞9" in w for w in message["warnings"])
    assert "客への呼びかけ" in fake["generator"].calls[0]["messages"][-1].text
    apply = client.post(f"{ctx['ai']}/messages/{message['id']}/apply", content=yaml.safe_dump({"draft_id": ctx["draft_id"]}))
    assert apply.status_code == 200, apply.text
    assert _translations(client, ctx) == {
        0: {"en": "[excited] Welcome."},
        1: {"en": "Thanks."},  # 原稿の無い台詞は、台詞のままの原稿を作って訳文を付ける
        2: {"zh-CN": "走吧。", "en": "Let's go."},  # ほかの言語の訳文は残す
    }


def test_dialogue_checks_current_translation_with_instruction(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply((1, "Hey, Dad!"), (3, "Let's go.")))
    first = parse_yaml(_send(client, ctx, "one_shot"))
    client.post(f"{ctx['ai']}/messages/{first['id']}/apply", content=yaml.safe_dump({"draft_id": ctx["draft_id"]}))

    fake["generator"] = _FakeGenerator(_reply((1, "Welcome, sir!")))
    resp = _send(client, ctx, "dialogue", "第三者がDadと呼ぶのは不自然。直して")
    message = parse_yaml(resp)
    call = fake["generator"].calls[0]
    assert "# 今の訳文(番号は「訳す台詞」と同じ)\n1. Hey, Dad!\n3. Let's go." in call["messages"][-1].text
    assert "利用者の指示(確かめる観点・直し方)に沿って" in call["system"]
    assert [line["number"] for line in message["proposal"]["lines"]] == [1]  # 直す台詞だけ
    client.post(f"{ctx['ai']}/messages/{message['id']}/apply", content=yaml.safe_dump({"draft_id": ctx["draft_id"]}))
    assert _translations(client, ctx)[0] == {"en": "Welcome, sir!"}

    fake["generator"] = _FakeGenerator(_reply(has_proposal=False, message="問題ありません"))
    assert parse_yaml(_send(client, ctx, "dialogue", "ほかに不自然な所は?"))["proposal"] is None


def test_conversations_are_per_language_and_language_is_required(client, ctx, fake):
    fake["generator"] = _FakeGenerator(_reply((1, "欢迎。")))
    assert _send(client, ctx, "one_shot", language="zh-CN").status_code == 200
    params = {"dramaturgy_id": ctx["did"], "scene_id": ctx["scene"]}
    zh = parse_yaml(client.get(f"{ctx['ai']}/translation/messages", params={**params, "language": "zh-CN"}))["messages"]
    en = parse_yaml(client.get(f"{ctx['ai']}/translation/messages", params={**params, "language": "en"}))["messages"]
    assert len(zh) == 2 and en == []
    assert client.get(f"{ctx['ai']}/translation/messages", params=params).status_code == 400
    assert _send(client, ctx, "one_shot", language="").status_code == 400
    assert _send(client, ctx, "one_shot", language="ja").status_code == 400  # 制作の言語
    assert client.delete(f"{ctx['ai']}/translation/messages", params={**params, "language": "zh-CN"}).status_code == 200
