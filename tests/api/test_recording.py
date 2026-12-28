# tests/api/test_recording.py
"""
音声の生成(Dramaturgy EditorのRecordingタブ。/projects/{id}/recordings)の結合テスト。音声合成は偽物に差し替える(提供元を呼ばない)。

- 作品で作れる言語は、制作の言語(音声にする文)・既定の音声の言語・訳文のある言語と演者に言語ごとの声のある言語(その言語の訳文。言語の一覧の順)
- シーンごとに足りないもの(演出付きの原稿の無い台詞・その言語の文の無い台詞・声の無い配役・台詞の無いシーン)を示し、あれば断る(音声合成を呼ばない)
- 台詞の順に演者の声(読む言語の声があればそれ、無ければ既定の声)で読み、台詞の後の間を挟んでmp3にする。読み上げる文と読み方の指示(style)は
  分けて渡す。指示は声の性別・感情・速さ・読む言語から作る。利用者の書いた設定(名前・演じ方・訛り・場所等)は渡さない
- 音声は<プロジェクト>/recordings/<作品>/<言語>/<シーン>.mp3に置き、生成し直すと上書きする
- 音声の共通設定(任意。recordings/<作品>.yaml)は、すべての台詞に同じ文で渡す。英語でない指示は断る。自動設定は提案だけを返す
"""

import io
import os
import wave
import zipfile
from urllib.parse import quote

import pytest
import yaml
from pydub import AudioSegment

from core.infra.store import genai_usage_store, recording_store
from core.prompt.recording_setting import CastProfileDraft, RecordingSettingReply
from core.service.process.genai import recording_setting_suggester
from core.service.process.production import scene_recorder
from tests.api.test_ai_build import _FakeGenerator
from tests.conftest import parse_yaml

WORLD = """
characters:
  - {key: nishitani, name: 西谷}
  - {key: guest, name: 客}
locations:
  - {key: lift, name: 第1リフト}
dramaturgy:
  title: ハチ北
  input_language: ja
  output_language: zh-CN
  characters: [{ref: nishitani}, {ref: guest}]
  locations: [{ref: lift}]
  casts:
    - {key: nishitani_cast, character: {ref: nishitani}, language: ja, accent: Kansai dialect,
       performance: {title: Reliable Guide, pace: Slow}}
    - {key: guest_cast, character: {ref: guest}, language: en}
  agents:
    actors:
      - {name: 西谷役の演者, cast: {ref: nishitani_cast}, voice_name: ja-jp-advisor-1}
      - {name: 客役の演者, cast: {ref: guest_cast}, voice_name: Kore, tts_provider: Gemini, tts_model: other-tts,
         voices: [{language: en, voice_name: en-us-concierge-6}]}
  acts:
    - order: 0
      scenes:
        - order: 0
          title: リフト乗り場
          location: {ref: lift}
          situation: {time_of_day: Morning}
          script:
            lines:
              - {key: l1, order: 0, cast: {ref: nishitani_cast}, text: ようこそ。}
              - {key: l2, order: 1, cast: {ref: guest_cast}, text: どうも。}
          elements:
            - {type: dialogue, order: 0, line: {ref: l1}, cast: {ref: nishitani_cast}, text: "[excited] ようこそ。",
               direction: {emotion: Glad, pace: Moderate, pause_after: Long},
               translations: [{language: zh-CN, text: "[excited] 欢迎。"}, {language: fr, text: "[excited] Bienvenue."},
                              {language: en, text: "[excited] Welcome."}]}
            - {type: dialogue, order: 1, line: {ref: l2}, cast: {ref: guest_cast}, text: どうも。}
        - order: 1
          title: 未演出
          script:
            lines:
              - {key: l3, order: 0, cast: {ref: guest_cast}, text: "あれ?"}
        - {order: 2, title: 台詞なし}
"""

TONE_MS = 200


def _wav() -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(b"\x00\x00" * (24000 * TONE_MS // 1000))
    return out.getvalue()


class _FakeSpeech:
    def __init__(self, key, calls, config):
        self.key = key
        self.config = config
        self.calls = calls

    def synthesize(self, text, voice, style=None):
        self.calls.append(
            {"generator": self.key, "voice": voice, "text": str(text), "style": style, "temperature": self.config.temperature}
        )
        return _wav()


@pytest.fixture
def speech(monkeypatch):
    calls = []
    monkeypatch.setattr(
        scene_recorder, "build_actor_speech_generator", lambda project, client, model, config: _FakeSpeech((client, model), calls, config)
    )
    return calls


@pytest.fixture
def ctx(client, project):
    pid = project.project_id
    created = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{created['draft_id']}"
    resp = client.post(f"{base}/import", content=WORLD)
    assert resp.status_code == 200, resp.text
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    return {
        "pid": pid,
        "root": project.layout.root_dir,
        "draft_id": created["draft_id"],
        "dramaturgy_id": dramaturgy["id"],
        "scene_ids": [s["id"] for s in scenes],
        "url": f"/projects/{pid}/recordings",
    }


def _list(client, ctx, language=""):
    params = {"draft_id": ctx["draft_id"], "dramaturgy_id": ctx["dramaturgy_id"], "language": language}
    resp = client.get(ctx["url"], params=params)
    assert resp.status_code == 200, resp.text
    return parse_yaml(resp)


def _record(client, ctx, scene_index, language):
    body = {
        "draft_id": ctx["draft_id"],
        "dramaturgy_id": ctx["dramaturgy_id"],
        "scene_id": ctx["scene_ids"][scene_index],
        "language": language,
    }
    return client.post(ctx["url"], content=yaml.safe_dump(body))


def test_list_shows_languages_and_problems(client, ctx):
    result = _list(client, ctx)
    assert [(lang["code"], lang["source"]) for lang in result["languages"]] == [
        ("ja", "text"),
        ("zh-CN", "translation"),
        ("en", "translation"),
        ("fr", "translation"),
    ]
    assert result["language"] == "ja"
    first, second, third = result["scenes"]
    assert (first["act_number"], first["scene_number"], first["problems"], first["recorded"]) == (1, 1, [], False)
    assert "台詞1に演出付きの原稿がありません" in second["problems"][0]
    assert "台詞がありません" in third["problems"][0]
    # 訳文の無い台詞は、音声の言語では足りない
    zh = _list(client, ctx, "zh-CN")["scenes"][0]
    assert zh["problems"] == ["台詞2にzh-CNの訳文がありません(ScenesタブのTranslationで作れます)。"]
    assert client.get(ctx["url"], params={"draft_id": ctx["draft_id"], "dramaturgy_id": ctx["dramaturgy_id"], "language": "de"}).status_code == 400


def test_record_scene_writes_mp3(client, ctx, speech):
    resp = _record(client, ctx, 0, "ja")
    assert resp.status_code == 200, resp.text
    info = parse_yaml(resp)
    assert info["recorded"] and info["size"] > 0
    # 演者の声で台詞の順に読む。提供元・モデルが空の演者はプロジェクトの設定((None, None)で作る)
    assert [(c["voice"], c["generator"]) for c in speech] == [
        ("ja-jp-advisor-1", (None, None)),
        ("Kore", ("Gemini", "other-tts")),
    ]
    # 読み上げる文は台詞だけ。読み方の指示はstyleで分けて渡す(混ぜると台詞を繰り返して読んだ。2026-12-28)
    assert [c["text"] for c in speech] == ["[excited] ようこそ。", "どうも。"]
    prompt = speech[0]["style"]
    for text in ("Style: ", "Emotion: Glad.", "Pace: Moderate.", "Language: 日本語 (ja)."):
        assert text in prompt
    # temperatureは送らない(提供元の既定)
    assert {c["temperature"] for c in speech} == {None}
    # 見出しに番号を付けない。利用者の書いた設定(名前・演じ方・話す速さ・訛り・場所・状況)は渡さない
    for text in ("# 1.", "西谷", "Reliable Guide", "Pace: Slow", "Kansai dialect", "第1リフト", "Morning"):
        assert text not in prompt, text
    assert "欢迎" not in prompt
    # ファイルの置き場所と、台詞の後の間(Long=1500ms、無ければShort=300ms)
    path = os.path.join(ctx["root"], "recordings", ctx["dramaturgy_id"], "ja", ctx["scene_ids"][0] + ".mp3")
    audio = AudioSegment.from_file(path, format="mp3")
    assert abs(len(audio) - (TONE_MS + 1500 + TONE_MS + 300)) < 150
    # 配信と一覧
    file_resp = client.get(f"{ctx['url']}/{ctx['dramaturgy_id']}/ja/{ctx['scene_ids'][0]}.mp3")
    assert file_resp.status_code == 200 and file_resp.headers["content-type"] == "audio/mpeg"
    assert _list(client, ctx)["scenes"][0]["recorded"] is True
    assert _list(client, ctx, "zh-CN")["scenes"][0]["recorded"] is False


def test_record_translation_reads_that_language(client, ctx, speech):
    draft = f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}"
    dramaturgy = parse_yaml(client.get(f"{draft}/content"))["dramaturgies"][0]
    scene = next(s for s in dramaturgy["acts"][0]["scenes"] if s["id"] == ctx["scene_ids"][0])
    second = next(e for e in scene["elements"] if e["order"] == 1)
    # 台詞2に英語の訳文を足すと、英語は作れる(フランス語はまだ足りない)
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [{"id": dramaturgy["acts"][0]["id"], "scenes": [
        {"id": ctx["scene_ids"][0], "elements": [{"id": second["id"], "translations": [{"language": "en", "text": "Hi."}]}]}]}]}]}
    assert client.post(f"{draft}/edit", content=yaml.safe_dump(patch)).status_code == 200
    assert _list(client, ctx, "fr")["scenes"][0]["problems"] == ["台詞2にfrの訳文がありません(ScenesタブのTranslationで作れます)。"]
    # 英語の声の無い演者は既定の声で読むことを知らせる(音声は作れる)
    notices = _list(client, ctx, "en")["scenes"][0]["notices"]
    assert notices == ["「西谷」にはenの声が無いので、既定の声(ja-jp-advisor-1)で読みます(CastsタブのVoices by Languageで選べます)。"]
    # 既定の声が英語(配役の言語en)の客は、日本語を既定の声で読む
    assert _list(client, ctx, "ja")["scenes"][0]["notices"] == [
        "「客」にはjaの声が無いので、既定の声(Kore)で読みます(CastsタブのVoices by Languageで選べます)。"
    ]
    resp = _record(client, ctx, 0, "en")
    assert resp.status_code == 200, resp.text
    assert [c["text"] for c in speech] == ["[excited] Welcome.", "Hi."]
    # 英語の声のある演者はそれで、無い演者は既定の声で読む(提供元・モデルは演者の既定)
    assert [(c["voice"], c["generator"]) for c in speech] == [
        ("ja-jp-advisor-1", (None, None)),
        ("en-us-concierge-6", ("Gemini", "other-tts")),
    ]
    # どの言語でも、利用者の書いた設定は渡さない。感情・速さは渡す
    prompt = speech[0]["style"]
    for text in ("西谷", "Reliable Guide", "第1リフト", "Morning", "Kansai dialect", "Pace: Slow"):
        assert text not in prompt, text
    for text in ("Emotion: Glad.", "Language: English (en)."):
        assert text in prompt, text
    # 訳文が足りなければ断る
    resp = _record(client, ctx, 0, "fr")
    assert resp.status_code == 400 and "frの訳文がありません" in resp.text and len(speech) == 2


def test_scene_with_problems_is_refused_without_calling_tts(client, ctx, speech):
    for index, text in ((1, "演出付きの原稿がありません"), (2, "台詞がありません")):
        resp = _record(client, ctx, index, "ja")
        assert resp.status_code == 400 and text in resp.text
    assert speech == []
    assert client.get(f"{ctx['url']}/{ctx['dramaturgy_id']}/ja/{ctx['scene_ids'][1]}.mp3").status_code == 404
    # パスを辿る言語は断る
    assert client.get(f"{ctx['url']}/{ctx['dramaturgy_id']}/..%2F/{ctx['scene_ids'][1]}.mp3").status_code in (400, 404)


def test_tts_failure_is_502_and_keeps_previous_file(client, ctx, speech, monkeypatch):
    assert _record(client, ctx, 0, "ja").status_code == 200
    before = _list(client, ctx)["scenes"][0]

    class Broken:
        def synthesize(self, text, voice, style=None):
            raise RuntimeError("quota")

    monkeypatch.setattr(scene_recorder, "build_actor_speech_generator", lambda project, client, model, config: Broken())
    resp = _record(client, ctx, 0, "ja")
    assert resp.status_code == 502 and "quota" in resp.text
    assert _list(client, ctx)["scenes"][0]["recorded_at"] == before["recorded_at"]


def test_language_voices_survive_save_version(client, ctx):
    draft = f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}"
    actors = parse_yaml(client.get(f"{draft}/content"))["dramaturgies"][0]["agents"]["actors"]
    nishitani = next(a for a in actors if a["voice_name"] == "ja-jp-advisor-1")
    voices = [
        {"language": "en", "voice_name": "en-us-advisor-1", "tts_provider": "Gemini", "tts_model": "gemini-3.8-flash-lite-tts"},
        {"language": "ko", "voice_name": "ko-kr-advisor-1"},
    ]
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "agents": {"actors": [{"id": nishitani["id"], "voices": voices}]}}]}
    assert client.post(f"{draft}/edit", content=yaml.safe_dump(patch)).status_code == 200
    assert client.post(f"{draft}/confirm", content="note: 声\n").status_code == 200
    model = parse_yaml(client.get(f"/projects/{ctx['pid']}/drama-model"))
    saved = next(a for a in model["dramaturgies"][0]["agents"]["actors"] if a["id"] == nishitani["id"])
    assert saved["voices"] == voices and saved["voice_name"] == "ja-jp-advisor-1"


def test_language_with_only_actor_voice_is_listed(client, ctx):
    # 演者に言語ごとの声があり、訳文がまだ無い言語(ko)も並べ、訳文が無いことをシーンにまとめて知らせる
    draft = f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}"
    dramaturgy = parse_yaml(client.get(f"{draft}/content"))["dramaturgies"][0]
    actor = next(a for a in dramaturgy["agents"]["actors"] if a["name"] == "西谷役の演者")
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "agents": {"actors": [
        {"id": actor["id"], "voices": [{"language": "ko", "voice_name": "ko-kr-guide-1"}]}]}}]}
    assert client.post(f"{draft}/edit", content=yaml.safe_dump(patch)).status_code == 200
    result = _list(client, ctx, "ko")
    assert ("ko", "translation") in [(lang["code"], lang["source"]) for lang in result["languages"]]
    assert result["language"] == "ko"
    assert result["scenes"][0]["problems"] == ["すべての台詞にkoの訳文がありません(ScenesタブのTranslationで作れます)。"]


def test_delete_recordings_removes_every_language(client, ctx, speech):
    assert _record(client, ctx, 0, "ja").status_code == 200
    # 訳文の言語の音声もあるとする(すべての言語の分を消す)
    other = os.path.join(ctx["root"], "recordings", ctx["dramaturgy_id"], "en", ctx["scene_ids"][0] + ".mp3")
    os.makedirs(os.path.dirname(other), exist_ok=True)
    with open(other, "wb") as f:
        f.write(b"x")
    assert _list(client, ctx)["recorded_total"] == 2
    resp = client.delete(f"{ctx['url']}/{ctx['dramaturgy_id']}")
    assert resp.status_code == 200, resp.text
    assert parse_yaml(resp) == {"deleted": 2}
    result = _list(client, ctx)
    assert result["recorded_total"] == 0 and result["scenes"][0]["recorded"] is False
    assert not os.path.exists(os.path.join(ctx["root"], "recordings", ctx["dramaturgy_id"]))
    # 音声が無くても誤りにしない。パスに使えない識別子は断る
    assert parse_yaml(client.delete(f"{ctx['url']}/{ctx['dramaturgy_id']}")) == {"deleted": 0}
    assert client.delete(f"{ctx['url']}/bad.id").status_code == 400


def test_record_speaks_term_readings(client, ctx, speech):
    """用語辞書の表記は、音声合成に渡す文で読みに置き換える(台本は変えない)。一覧に、置き換える語を出す。"""
    term = {"kind": "other", "forms": [{"language": "ja", "text": "ようこそ", "readings": [{"scheme": "kana", "text": "よーこそ"}]}]}
    resp = client.post(f"/projects/{ctx['pid']}/terms", content=yaml.safe_dump(term, allow_unicode=True))
    assert resp.status_code == 200, resp.text
    assert _list(client, ctx)["scenes"][0]["readings"] == ["ようこそ→よーこそ"]
    assert _record(client, ctx, 0, "ja").status_code == 200
    assert speech[0]["text"] == "[excited] よーこそ。"
    # 台本はそのまま
    draft = parse_yaml(client.get(f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}/content"))
    texts = [e.get("text") for s in draft["dramaturgies"][0]["acts"][0]["scenes"] for e in s.get("elements", [])]
    assert "[excited] ようこそ。" in texts
    # 辞書に表記の無い言語は置き換えない
    assert _list(client, ctx, "en")["scenes"][0]["readings"] == []


def _casts(client, ctx):
    dramaturgy = parse_yaml(client.get(f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}/content"))["dramaturgies"][0]
    return [c["id"] for c in dramaturgy["casts"]]


def _setting(client, ctx):
    resp = client.get(f"{ctx['url']}/{ctx['dramaturgy_id']}/setting", params={"draft_id": ctx["draft_id"]})
    assert resp.status_code == 200, resp.text
    return parse_yaml(resp)


def _put_setting(client, ctx, body):
    return client.put(f"{ctx['url']}/{ctx['dramaturgy_id']}/setting", content=yaml.safe_dump(body, allow_unicode=True))


def test_common_setting_is_sent_with_every_line(client, ctx, speech):
    nishitani, guest = _casts(client, ctx)
    path = os.path.join(ctx["root"], "recordings", ctx["dramaturgy_id"] + ".yaml")
    # 無くてもよい(既定の値。今の配役の欄だけを返す)
    assert _setting(client, ctx) == {
        "common": "",
        "casts": [{"cast_id": nishitani, "name": "西谷", "profile": ""}, {"cast_id": guest, "name": "客", "profile": ""}],
    }
    assert _record(client, ctx, 0, "ja").status_code == 200
    assert all("the same in every line" not in c["style"] for c in speech)
    speech.clear()

    body = {
        "common": "Intimate audio-guide narration.",
        "casts": [{"cast_id": nishitani, "profile": " A calm café owner in his 60s. "}, {"cast_id": guest, "profile": ""}],
    }
    assert _put_setting(client, ctx, body).status_code == 200
    with open(path, encoding="utf-8") as f:
        assert yaml.safe_load(f)["casts"] == [{"cast_id": nishitani, "profile": "A calm café owner in his 60s."}]
    assert _setting(client, ctx)["casts"][0]["profile"] == "A calm café owner in his 60s."
    for _ in range(2):
        assert _record(client, ctx, 0, "ja").status_code == 200
    assert {c["temperature"] for c in speech} == {None}
    assert all("Intimate audio-guide narration." in c["style"] and "the same in every line" in c["style"] for c in speech)
    # 声の基準は、その配役の台詞だけに付く
    assert ["in his 60s" in c["style"] for c in speech] == [True, False, True, False]
    assert all("Intimate" not in c["text"] for c in speech)

    # 音声をすべて消しても設定は残り、既定の値に戻すとファイルを消す
    assert client.delete(f"{ctx['url']}/{ctx['dramaturgy_id']}").status_code == 200
    assert _setting(client, ctx)["common"] == "Intimate audio-guide narration."
    assert _put_setting(client, ctx, {"common": " "}).status_code == 200
    assert not os.path.exists(path)


def test_common_setting_must_be_english(client, ctx, speech):
    resp = _put_setting(client, ctx, {"common": "落ち着いた声で"})
    assert resp.status_code == 400 and "英語で書いてください" in resp.text
    # ファイルを手で直したときも、音声合成を呼ぶ前に断る
    path = os.path.join(ctx["root"], "recordings", ctx["dramaturgy_id"] + ".yaml")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for text in ("common: 落ち着いた声で\n", "casts: wild\n"):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        assert _record(client, ctx, 0, "ja").status_code == 400
    assert speech == []


def test_suggest_common_setting_from_casts(client, ctx, monkeypatch):
    nishitani, guest = _casts(client, ctx)
    generator = _FakeGenerator(
        RecordingSettingReply(common="Audio guide.", casts=[CastProfileDraft(number=1, profile="Slow and calm."),
                                                            CastProfileDraft(number=9, profile="?")], warnings=["訛りが弱い"])
    )
    tasks = []
    monkeypatch.setattr(
        recording_setting_suggester, "build_task_text_generator", lambda project, task, config: (tasks.append(task), generator)[1]
    )
    current = {"common": "耳元で話す", "casts": [{"cast_id": guest, "profile": "Cheerful."}]}
    resp = client.post(
        f"{ctx['url']}/{ctx['dramaturgy_id']}/setting/suggest",
        content=yaml.safe_dump({"draft_id": ctx["draft_id"], "current": current}, allow_unicode=True),
    )
    assert resp.status_code == 200, resp.text
    result = parse_yaml(resp)
    # 提案の無い配役は今の値を残して知らせる
    assert result["setting"]["common"] == "Audio guide."
    assert [c["profile"] for c in result["setting"]["casts"]] == ["Slow and calm.", "Cheerful."]
    assert result["warnings"] == ["訛りが弱い", "「客」の声の基準は提案されませんでした。"]
    assert tasks == ["suggest_recording_setting"]
    context = generator.calls[0]["messages"][0].text
    for text in ("Reliable Guide", "Kansai dialect", "話す速さ: Slow", "耳元で話す", "* 配役2: Cheerful."):
        assert text in context, text
    # 保存はしない
    assert _setting(client, ctx)["common"] == ""


def test_record_scene_keeps_the_time_spent(client, ctx, speech, project):
    assert _record(client, ctx, 0, "ja").status_code == 200
    (usage,) = genai_usage_store.list_usages(project.layout.project_db_path)
    assert (usage.dramaturgy_id, usage.scene_id, usage.language) == (ctx["dramaturgy_id"], ctx["scene_ids"][0], "ja")
    assert (usage.task, usage.calls, usage.succeeded) == ("speech", 2, True)


def test_download_names_follow_scene_order_across_acts(client, ctx, project):
    """名前はscene-01-題.mp3。番号は幕が変わっても続き、使えない文字は置き換える。zipはその言語の音声だけを入れる。"""
    draft = f"/projects/{ctx['pid']}/drama-drafts/{ctx['draft_id']}"
    acts = parse_yaml(client.get(f"{draft}/content"))["dramaturgies"][0]["acts"]
    patch = {"dramaturgies": [{"id": ctx["dramaturgy_id"], "acts": [
        {"id": acts[0]["id"], "scenes": [{"id": ctx["scene_ids"][2], "title": ""}]},
        {"order": 1, "scenes": [{"order": 0, "title": 'a/b: "c"?'}]}]}]}
    resp = client.post(f"{draft}/edit", content=yaml.safe_dump(patch))
    assert resp.status_code == 200, resp.text
    scenes = _list(client, ctx)["scenes"]
    names = [s["download_name"] for s in scenes]
    assert names == ["scene-01-リフト乗り場.mp3", "scene-02-未演出.mp3", "scene-03.mp3", "scene-04-a_b_ _c__.mp3"]

    base = f"{ctx['url']}/{ctx['dramaturgy_id']}"
    params = {"draft_id": ctx["draft_id"]}
    assert client.get(f"{base}/ja/archive.zip", params=params).status_code == 404
    for language, index in (("ja", 0), ("ja", 3), ("en", 1)):
        recording_store.save_recording(project.layout, ctx["dramaturgy_id"], language, scenes[index]["scene_id"], b"%d" % index)
    resp = client.get(f"{base}/ja/archive.zip", params=params)
    assert resp.status_code == 200 and resp.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(resp.content)) as archive:
        assert {n: archive.read(n) for n in archive.namelist()} == {names[0]: b"0", names[3]: b"3"}

    # ブラウザは応答の名前を優先するので、応答に付ける
    resp = client.get(f"{base}/ja/{scenes[0]['scene_id']}.mp3", params={"filename": names[0]})
    assert resp.headers["content-disposition"] == f"inline; filename*=utf-8''{quote(names[0])}"
