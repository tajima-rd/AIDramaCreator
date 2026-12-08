# tests/api/test_ai_build_casting.py
"""
Build with AIの配役の工程(Casting。声の選択も担う)と、声の一覧(GET /projects/{id}/voices)の結合テスト。
生成AIと声の一覧の取得は偽物に差し替える(提供元を呼ばない)。

- Casting: 配役を人物の名前で対応付けて追加・更新する(削除しない、空の値では消さない)。いない人物・決まりに無い値は外して注意。
  配役した人物は作品の登場人物に加える
- 声: 配役ごとの演者に、声(話者)と音声合成の提供元・モデルを入れる(演者がいなければ作る)。一覧に無い声・配役の言語と違う声は外して注意。
  声の一覧は作品の言語で絞り込む。作品の言語・音声合成の設定が無ければ、声を選ばずに配役だけを決めて注意する
"""

import pytest

from core.genai import VoiceInfo
from core.prompt.ai_build.casting import CastDraft, CastingReply
from core.service.process.genai import voice_catalog
from tests.api.test_ai_build import _action, _FakeGenerator, _send, fake  # noqa: F401  (fakeはfixture)
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷, gender: 男性, age: 50代}
  - {key: father, name: 父}
  - {key: guest, name: 宿の客}
dramaturgy:
  title: ハチ北
  output_language: ja
  characters: [{ref: nishitani}, {ref: father}]
  casts:
    - key: nishitani_cast
      character: {ref: nishitani}
      performance: {title: 名コンセルジュ, pace: ゆっくり}
      voice_gender: male
"""

VOICES = [
    VoiceInfo("ja-jp-advisor-1", "Authoritative Advisor 1", "ja-JP", "male", "low", "Osaka Japanese", "Advisor", None, "44-year-old"),
    VoiceInfo("ja-jp-tutor-1", "Tutor 1", "ja-JP", "female", "high", "Tokyo Japanese", "Tutor", None, "30-year-old"),
    VoiceInfo("kore", "Kore", "en-US", "female", "middle", "General American", None, None, "Firm"),
]


@pytest.fixture
def ctx(client, project, monkeypatch):
    pid = project.project_id
    tts = {"tts": {"client": "Gemini", "model": "gemini-3.8-flash-lite-tts"}}
    assert client.put(f"/projects/{pid}/preferences", json=tts).status_code == 200
    calls = []

    def list_voices(project, language=None):
        calls.append(language)
        return [v for v in VOICES if voice_catalog.matches_language(v, language)]

    monkeypatch.setattr(voice_catalog, "list_voices", list_voices)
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
        "voice_calls": calls,
    }


def _reply(cls, has_proposal=True, **lists):
    return cls(message="決めました", has_proposal=has_proposal, evidence=[], questions=[], warnings=[], **lists)


def _cast(character, **values):
    base = dict(billing="", performance_title="", performance_description="", pace="", voice_gender="", language="", accent="", voice_id="", voice_reason="")
    return CastDraft(character=character, **{**base, **values})


def _dramaturgy(client, ctx):
    return parse_yaml(client.get(f"{ctx['base']}/content"))["dramaturgies"][0]


def _names(client, ctx):
    content = parse_yaml(client.get(f"{ctx['base']}/content"))
    return {c["key"]: c["name"] for c in content["characters"]}


def test_casting_adds_and_updates_casts(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _reply(
            CastingReply,
            casts=[
                _cast("西谷", billing="lead", performance_description="落ち着いた低い声", pace=""),
                _cast("宿の客", billing="minor", voice_gender="x", accent="関西弁"),
                _cast("いない人", billing="supporting"),
            ],
        )
    )
    resp = _send(client, ctx, "one_shot", step="casting")
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    assert fake["tasks"] == ["cast_character"]
    assert "いない人" in " ".join(message["warnings"]) and "声の性別「x」" in " ".join(message["warnings"])
    assert "「宿の客」の配役を追加(端役)" in message["changed_fields"]
    # 生成AIには登場人物の設定と今の配役を渡す
    request = fake["generator"].calls[0]["messages"][-1].text
    assert "西谷" in request and "名コンセルジュ" in request

    assert _action(client, ctx, message["id"], "apply").status_code == 200
    dramaturgy = _dramaturgy(client, ctx)
    names = _names(client, ctx)
    casts = {names[c["character"]["ref"]]: c for c in dramaturgy["casts"]}
    assert casts["西谷"]["billing"] == "lead"
    # 空で返した値(pace)は消さず、返した値だけ変える
    assert casts["西谷"]["performance"] == {"title": "名コンセルジュ", "description": "落ち着いた低い声", "pace": "ゆっくり"}
    assert (casts["宿の客"]["billing"], casts["宿の客"]["accent"]) == ("minor", "関西弁")
    assert "voice_gender" not in casts["宿の客"]
    # 配役した人物は作品の登場人物に加わる
    assert [names[r["ref"]] for r in dramaturgy["characters"]] == ["西谷", "父", "宿の客"]


def test_casting_sets_casts_and_voices_at_once(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _reply(
            CastingReply,
            casts=[
                _cast("西谷", voice_id="ja-jp-advisor-1", voice_reason="低い男性の声"),
                _cast("父", billing="supporting", voice_id="ja-jp-tutor-1"),
                _cast("宿の客", billing="minor", voice_id="kore"),
                _cast("父", billing="minor"),
            ],
        )
    )
    resp = _send(client, ctx, "one_shot", step="casting")
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    call = fake["generator"].calls[0]
    # 人物の設定と、作品の言語(ja)で絞り込んだ声の一覧を一緒に渡す
    request = call["messages"][-1].text
    assert "50代" in request and "ja-jp-advisor-1" in request and "kore" not in request
    assert set(ctx["voice_calls"]) == {"ja"}
    warnings = " ".join(message["warnings"])
    assert "「kore」は声の一覧に無い" in warnings and "「父」の配役の提案が2つ以上" in warnings

    assert _action(client, ctx, message["id"], "apply").status_code == 200
    dramaturgy, names = _dramaturgy(client, ctx), _names(client, ctx)
    casts = {c["key"]: names[c["character"]["ref"]] for c in dramaturgy["casts"]}
    assert sorted(casts.values()) == sorted(["西谷", "父", "宿の客"])
    # 新しい配役にも、同じ提案の中で演者と声が付く
    actors = dramaturgy["agents"]["actors"]
    assert {casts[a["cast"]["ref"]]: a["voice_name"] for a in actors} == {"西谷": "ja-jp-advisor-1", "父": "ja-jp-tutor-1"}
    assert {(a["tts_provider"], a["tts_model"]) for a in actors} == {("Gemini", "gemini-3.8-flash-lite-tts")}

    # 声だけを変える(配役はそのまま、演者は増えない)。選んである声も生成AIに渡す
    fake["generator"] = _FakeGenerator(_reply(CastingReply, casts=[_cast("西谷", voice_id="ja-jp-tutor-1")]))
    message = parse_yaml(_send(client, ctx, "dialogue", "西谷の声だけ変えて", step="casting"))
    assert "選んである声: ja-jp-advisor-1" in fake["generator"].calls[0]["messages"][-1].text
    assert message["changed_fields"] == ["「西谷」の声をja-jp-tutor-1(Tutor 1)にする"]
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    after = _dramaturgy(client, ctx)
    assert after["casts"] == dramaturgy["casts"]
    assert [a["voice_name"] for a in after["agents"]["actors"]] == ["ja-jp-tutor-1", "ja-jp-tutor-1"]


def test_casting_prompt_has_both_tasks(client, ctx, fake):
    """声を選ぶタスク(assign_voice)の文面も、Castingの指示に入る。"""
    fake["generator"] = _FakeGenerator(_reply(CastingReply, casts=[]))
    assert _send(client, ctx, "one_shot", step="casting").status_code == 200
    system = str(fake["generator"].calls[0]["system"])
    assert "配役と演じ方を決める:" in system and "声を選ぶ:" in system


def test_casting_drops_voice_of_other_language(client, ctx, fake):
    fake["generator"] = _FakeGenerator(
        _reply(CastingReply, casts=[_cast("西谷", language="en", voice_id="ja-jp-advisor-1")])
    )
    message = parse_yaml(_send(client, ctx, "one_shot", step="casting"))
    assert "配役の言語「en」の声ではない" in " ".join(message["warnings"])
    assert message["changed_fields"] == ["「西谷」の配役を更新"]


def test_casting_works_without_voice_list(client, ctx, fake, monkeypatch):
    def check(reason):
        fake["generator"] = _FakeGenerator(_reply(CastingReply, casts=[_cast("父", billing="supporting")]))
        resp = _send(client, ctx, "one_shot", step="casting")
        assert resp.status_code == 200, resp.text
        message = parse_yaml(resp)
        assert "「父」の配役を追加(脇役)" in message["changed_fields"]
        assert reason in " ".join(message["warnings"])
        assert reason in fake["generator"].calls[0]["messages"][-1].text

    def no_tts(project, language=None):
        raise ValueError("音声合成(TTS)の設定がありません。")

    with monkeypatch.context() as m:
        m.setattr(voice_catalog, "list_voices", no_tts)
        check("音声合成(TTS)の設定")
    client.post(f"{ctx['base']}/edit", content=f"dramaturgies: [{{id: {ctx['dramaturgy_id']}, output_language: null}}]")
    check("Output Language")


def test_audition_step_is_gone(client, ctx):
    steps = [s["key"] for s in parse_yaml(client.get(f"{ctx['ai']}/steps"))["steps"]]
    assert "casting" in steps and "audition" not in steps


def test_voices_are_listed_by_language(client, ctx):
    result = parse_yaml(client.get(f"/projects/{ctx['pid']}/voices", params={"language": "ja"}))
    assert (result["provider"], result["model"]) == ("Gemini", "gemini-3.8-flash-lite-tts")
    assert [v["voice_id"] for v in result["voices"]] == ["ja-jp-advisor-1", "ja-jp-tutor-1"]
    assert result["voices"][0]["accent"] == "Osaka Japanese"


def test_voices_need_tts_setting(client, project):
    resp = client.get(f"/projects/{project.project_id}/voices")
    assert resp.status_code == 400 and "音声合成" in resp.text


def test_casting_drops_language_that_is_not_one_code(client, ctx, fake):
    # 声の言語は既定の声の言語のコード1つ。並べた言語・一覧に無いコードは外して注意(ほかの言語の声はVoices by Language)
    fake["generator"] = _FakeGenerator(
        _reply(CastingReply, casts=[_cast("西谷", language="ja, en, zh"), _cast("父", language="en")])
    )
    resp = _send(client, ctx, "one_shot", step="casting")
    assert resp.status_code == 200, resp.text
    message = parse_yaml(resp)
    warnings = " ".join(message["warnings"])
    assert "「ja, en, zh」" in warnings and "Voices by Language" in warnings
    assert _action(client, ctx, message["id"], "apply").status_code == 200
    names = _names(client, ctx)
    casts = {names[c["character"]["ref"]]: c for c in _dramaturgy(client, ctx)["casts"]}
    assert "language" not in casts["西谷"]
    assert casts["父"]["language"] == "en"
