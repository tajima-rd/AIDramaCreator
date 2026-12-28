# tests/gui/test_console_smoke.py
"""
Web GUI(apps/AIDC-Console)を本物のブラウザで開き、主なパネルとタブを順に開いて、JSのエラーが出ないことを確かめる。

APIのテスト(tests/api)は画面のJSを通らないので、画面だけの誤り(未定義の変数の参照等)を見逃す
(2026-12-12、AI EditorのCharacters系のタブで「characterKey is not defined」が出ていた)。

- サーバーはこのテストの中で起動する(同じプロセスなので、conftestのisolated_registryで実レジストリに触れない)
- ブラウザはplaywrightで、インストール済みのChrome(channel="chrome")を使う。playwrightかChromeが無ければskipする
- 調べるのは、捕まえていない例外(pageerror)と、エラーの通知(showToastのkind="error")。生成AIは呼ばない
  (生成AIを呼ぶボタンは押さない)。外部への通信(地図のタイル等)は止める
- 動かし方: .venv/bin/python -m pytest tests/gui(docs/session_start_rules.md 4節)。環境変数AIDC_GUI_SCREENSHOT_DIRに
  フォルダを指定すると、開いた画面の写真(PNG)をそこへ残す(見た目を目で確かめるため)
"""

import json
import os
import re
import shutil
import socket
import threading
import time
from pathlib import Path

import pytest

from core.infra.store import genai_usage_store, recording_store
from core.prompt.ai_build.scene_synopsis import SceneSynopsisDraft, SceneSynopsisReply
from core.prompt.recording_setting import CastProfileDraft, RecordingSettingReply
from core.service.process.genai import (
    ai_builder,
    proposal_comparator,
    recording_setting_suggester,
    term_extractor,
)
from tests.api.test_ai_build import _FakeGenerator
from tests.api.test_drama_analysis import mp3_bytes
from tests.api.test_drama_draft import SAMPLE_DRAMA_DIR
from tests.api.test_reconcile import WORLD
from tests.api.test_recording import WORLD as RECORDING_WORLD
from tests.conftest import parse_yaml

playwright_api = pytest.importorskip("playwright.sync_api")
uvicorn = pytest.importorskip("uvicorn")

I18N_DIR = Path(__file__).resolve().parents[2] / "apps" / "AIDC-Console" / "static" / "i18n"
JAPANESE = re.compile(r"[ぁ-んァ-ヶ一-龠]")

CHROME = shutil.which("google-chrome") or shutil.which("google-chrome-stable") or shutil.which("chrome")
pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")

# 画面に入れる見張り: エラーの通知を集め、送信中のfetchの数を数える(描き終わるのを待つため)
WATCH_SCRIPT = """
() => {
  window.__aidcErrors = [];
  const toast = window.showToast;
  window.showToast = (message, kind = "info") => {
    if (kind === "error") window.__aidcErrors.push(String(message));
    return toast(message, kind);
  };
  window.__aidcInflight = 0;
  const fetchOriginal = window.fetch;
  window.fetch = async (...args) => {
    window.__aidcInflight += 1;
    try {
      return await fetchOriginal(...args);
    } finally {
      window.__aidcInflight -= 1;
    }
  };
}
"""


class _SpeakerTermGenerator:
    """台本からの収集の偽の生成AI。送られたシーンの最初の台詞の話者の名前を、人名の候補として返す。"""

    def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
        script = prompt[0].text.split("\n# 台本\n", 1)[1]
        line = next(x for x in script.splitlines() if x and not x.startswith("#"))
        return schema(terms=[{"text": line.split(": ", 1)[0], "kind": "person", "reading": "", "description": ""}])


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def server_url():
    from api.main import app

    port = _free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 15
    while not server.started:
        if time.time() > deadline:
            raise RuntimeError("APIサーバーが起動しない")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=10)


# 英語の画面で使う作品(中身も英語にして、画面に出た日本語は画面の文字列の訳し漏れと分かるようにする)
EN_WORDS = {
    "西谷": "Nishitani",
    "客": "Guest",
    "ハチ北": "Hachikita",
    "客が山頂へ行く": "The guest goes to the summit",
    "出会いの幕": "The act of meeting",
    "駅で口論になる": "An argument at the station",
    "駅": "Station",
    "着いたよ": "We've arrived",
    "着いた": "Arrived",
    "リフトに乗る": "Ride the lift",
    "リフト": "Lift",
    "なぜ遅れたのですか": "Why were you late",
    "道が混んでいた": "The road was crowded",
    "景色を見る": "See the view",
    "山頂": "Summit",
}


def _english_world() -> str:
    text = WORLD
    for ja, en in sorted(EN_WORDS.items(), key=lambda kv: -len(kv[0])):
        text = text.replace(ja, en)
    assert not JAPANESE.search(text), text
    return text


@pytest.fixture
def work(client, project, request):
    """台詞・原稿・配役のある作品を1つ持つプロジェクト(確定した版がある)。英語の画面のテストでは、作品の中身も英語にする。"""
    english = request.node.callspec.params.get("language") == "en"
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=_english_world() if english else WORLD).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200
    return {"path": project.layout.root_dir, "title": "Hachikita" if english else "ハチ北"}


# 画面の操作の文字(ボタン・タブ・見出し・項目名・表の見出し)のうち、日本語を含むもの。報告書の中身(基本情報の表・集めた事実)、
# 見出しに添える説明(.field-hint。報告書での章の名前等)、選択肢(言語はその言語の名前で出す)、地図の層の切り替え(補助情報の層の名前)は除く
UI_JAPANESE_SCRIPT = """
() => {
  const japanese = /[ぁ-んァ-ヶ一-龠]/;
  const selector = ["button", ".panel-tab", ".panel-section-title", ".panel-header-title", "label", "th", ".modal-header"]
    .flatMap((s) => [`#main-area ${s}`, `#modal-box ${s}`])
    .join(", ");
  const texts = [...document.querySelectorAll(selector)]
    .filter((el) => !el.closest(".rp-basic, .rp-facts, .leaflet-control-layers"))
    .map((el) => {
      const copy = el.cloneNode(true);
      copy.querySelectorAll(".field-hint, select").forEach((x) => x.remove());
      return copy.textContent.trim();
    })
    .filter((text) => japanese.test(text));
  return [...new Set(texts)];
}
"""


def _message(language: str, key: str) -> str:
    """翻訳ファイルの文(メニュー・Treeを、画面の言語の表示名で押すため)。"""
    node = json.loads((I18N_DIR / f"{language}.json").read_text(encoding="utf-8"))
    for part in key.split("."):
        node = node[part]
    return node


class Console:
    """画面の操作(メニュー・タブ)と、描き終わるまでの待ち。メニューは翻訳のキーで指す。"""

    def __init__(self, page, language: str):
        self.page = page
        self.language = language
        self.untranslated: dict[str, list[str]] = {}  # 英語の画面で見つかった日本語(画面の名前 → 文字)
        self.shot_dir = os.environ.get("AIDC_GUI_SCREENSHOT_DIR")
        self.shots = 0

    def shot(self, name: str) -> None:
        """AIDC_GUI_SCREENSHOT_DIRがあれば、今の画面の写真を残す。"""
        if self.shot_dir:
            os.makedirs(self.shot_dir, exist_ok=True)
            self.shots += 1
            self.page.screenshot(path=os.path.join(self.shot_dir, f"{self.language}_{self.shots:02d}_{name}.png"))

    def check_english(self, where: str) -> None:
        """英語の画面なら、今の画面の操作の文字に日本語が無いかを調べて覚える(最後にまとめて確かめる)。"""
        if self.language != "en":
            return
        found = self.page.evaluate(UI_JAPANESE_SCRIPT)
        if found:
            self.untranslated[where] = found

    def settle(self) -> None:
        self.page.wait_for_timeout(150)
        self.page.wait_for_function("() => window.__aidcInflight === 0", timeout=15000)
        self.page.wait_for_timeout(150)

    def menu(self, top: str, item: str) -> None:
        """topとitemは翻訳のキー(menu.edit.title等)。"""
        self.page.locator(".menu-top-btn", has_text=_message(self.language, top)).click()
        self.page.locator(".menu-item", has_text=_message(self.language, item)).first.click()
        self.settle()
        self.check_english(item)

    def click_tabs(self, container: str) -> list[str]:
        """containerの中の押せるタブを順に押す。押したタブの名前を返す。"""
        names = []
        tabs = self.page.locator(f"{container} .panel-tab:not([disabled])")
        for i in range(tabs.count()):
            tab = self.page.locator(f"{container} .panel-tab:not([disabled])").nth(i)
            names.append(tab.inner_text().strip())
            tab.click()
            self.settle()
            self.shot(f"{container.strip('#')}_{i}")
            self.check_english(f"{container} {names[-1]}")
        return names

    def close_modal(self) -> None:
        self.page.locator("#modal-box button", has_text=_message(self.language, "common.button.cancel")).click()
        self.settle()


@pytest.mark.parametrize("language", ["en", "ja"])
def test_console_panels_open_without_errors(server_url, work, language, monkeypatch):
    monkeypatch.setattr(term_extractor, "build_task_text_generator", lambda project, task, config=None: _SpeakerTermGenerator())
    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        # 外部への通信(地図のタイル等)は止める(テストをネットワークに依存させない)
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(server_url) else route.abort())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', '{language}')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, language)
        # メニューは選んだ言語で出る(英語なら日本語の文字が無い。右上の言語の切り替えは、各言語をその言語の名前で出す)
        menubar = page.locator("#menubar-left").inner_text() + page.locator("#server-badge").inner_text()
        assert _message(language, "menu.edit.title") in menubar
        if language == "en":
            assert not JAPANESE.search(menubar), menubar

        # プロジェクトを開き、Treeで作品を選ぶ(Open Project...のフォルダ選びは飛ばして、同じAPIで開く)
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            work["path"],
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message(language, "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text=work["title"]).click()
        ui.settle()

        visited = {}
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        visited["Dramaturgy Editor"] = ui.click_tabs("#de-tabs")
        # Charactersタブ: 配役のある人物は外せない(先にCastsタブで配役を消す)
        page.locator("#de-tabs .panel-tab", has_text=_message(language, "dramaturgyEditor.tab.characters")).click()
        ui.settle()
        page.locator("#de-character-master .panel-master-item").first.click()
        ui.settle()
        assert page.locator("#dch_unassign").is_disabled()
        # TreeのProjectの下のCharacter PoolでCharacter Editorを開く
        page.locator(".tree-node-row", has_text=_message(language, "tree.characterPool")).click()
        ui.settle()
        assert page.locator("#main-area > character-editor-panel").count() == 1
        ui.menu("menu.edit.title", "menu.edit.characterEditor")
        visited["Character Editor"] = ui.click_tabs("#ce-tabs")
        # TreeのProjectの下のTerm DictionaryでTerm Editorを開き、見出しを1つ作る(表記と読み)
        page.locator(".tree-node-row", has_text=_message(language, "tree.termDictionary")).click()
        ui.settle()
        assert page.locator("#main-area > term-editor-panel").count() == 1
        page.locator("#te-master-bar .btn").click()
        page.locator(".te-form .te-f-text").first.fill("Tajima" if language == "en" else "但馬")
        page.locator(".te-form [data-action='add-reading']").first.click()
        page.locator(".te-reading .te-r-text").first.fill("tajima" if language == "en" else "たじま")
        ui.check_english("Term Editor")
        ui.shot("term_editor")
        page.locator("#te-detail [data-action='save']").click()
        ui.settle()
        assert page.locator("#te-master-list .panel-master-item").count() == 1
        # Collect from Script: シーンごとに台本から候補を集め(生成AIは偽物。シーンの最初の話者の名前を返す)、Apply Allで取り込む
        page.locator("#te_collect").click()
        page.locator("#modal-box .modal-footer .btn-primary").click()
        page.locator(".te-candidates tr.te-cand").first.wait_for()
        ui.check_english("Collect from Script")
        ui.shot("term_collect")
        candidates = page.locator(".te-candidates tr.te-cand").count()
        page.locator("#modal-box .modal-footer .btn-primary").click()
        page.locator(".te-cand-state").first.wait_for()
        page.locator("#modal-box .modal-footer .btn:not(.btn-primary)").click()
        ui.settle()
        assert page.locator("#te-master-list .panel-master-item").count() == 1 + candidates
        ui.menu("menu.edit.title", "menu.edit.termEditor")
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        visited["AI Editor"] = ui.click_tabs("#ab-tabs")
        ui.menu("menu.edit.title", "menu.edit.locationEditor")
        ui.shot("location_editor")

        ui.menu("menu.edit.title", "menu.edit.reportEditor")
        page.locator("#rp_new").click()  # 第1報(下書き)を作って、報告書の画面を描く
        ui.settle()
        # 基本情報と集めた事実は、Markdownの文字列ではなく表で出す
        assert page.locator(".rp-basic tr").count() > 0
        for summary in page.locator(".rp-facts summary").all():
            summary.click()
        assert page.locator(".rp-fact-table").count() > 0
        # 報告書の画面の操作は選んだ言語で出る(報告書の中身は報告書の言語のまま)
        actions = page.locator("#rp-bar").inner_text()
        assert _message(language, "report.action.reloadFacts") in actions
        if language == "en":
            assert not JAPANESE.search(actions), actions
        # 操作の行は、一覧と報告書の上にある
        bar, report_detail = page.locator("#rp-bar").bounding_box(), page.locator("#rp-detail").bounding_box()
        assert bar["y"] + bar["height"] <= report_detail["y"]
        ui.shot("report_editor")
        page.locator("#rp_profile").click()  # 基本情報の見出しの横の歯車
        ui.settle()
        ui.close_modal()
        page.locator("[data-report='log']").click()
        ui.settle()
        assert _message(language, "report.log.addEntry") in page.locator("#rp-bar").inner_text()

        ui.menu("menu.tools.title", "menu.tools.reconcile")
        ui.shot("reconcile")
        ui.menu("menu.tools.title", "menu.tools.analysis")
        visited["Analysis"] = ui.click_tabs("#da-tabs")
        ui.menu("menu.project.title", "menu.project.settings")
        visited["Project"] = ui.click_tabs("#po-tabs")

        # Import > Model Definition YAML...: サンプルの作品(分割したファイル)を取り込む。keyが既存の作品と重なるので、
        # 衝突の表で要素ごとの優先を選ぶ(すべて選ぶまでImportを押せない)
        ui.menu("menu.import.title", "menu.import.modelDefinition")
        page.set_input_files("#mi_files", [str(p) for p in sorted(SAMPLE_DRAMA_DIR.rglob("*.yaml"))])
        page.locator("#modal-box .btn-primary").click()
        ui.settle()
        assert page.locator(".mi-table tbody tr").count() > 0
        assert page.locator("#modal-box .modal-footer .btn-primary").is_disabled()
        ui.shot("import_conflicts")
        page.locator("[data-mi-all='db']").click()
        page.locator("#modal-box .modal-footer .btn-primary").click()
        ui.settle()
        titles = page.evaluate(
            """async () => {
              const drafts = (await apiFetch(`/projects/${state.project.project_id}/drama-drafts?status=open`)).drafts;
              const draft = drafts.find((d) => d.title === "Dramaturgy Editor");
              const content = await apiFetch(`/projects/${state.project.project_id}/drama-drafts/${draft.draft_id}/content`);
              return content.dramaturgies.map((d) => d.title);
            }"""
        )
        assert titles == [work["title"], "令和但馬道中膝栗毛〜ハチ北スキー場編〜"], titles

        # 開いたまま画面の言語を切り替えると、メニューと開いている報告書の画面が描き直される
        other = "ja" if language == "en" else "en"
        ui.menu("menu.edit.title", "menu.edit.reportEditor")
        page.select_option("#ui-language", other)
        ui.settle()
        assert _message(other, "menu.edit.title") in page.locator("#menubar-left").inner_text()
        assert _message(other, "report.log.title") in page.locator("report-editor-panel").inner_text()

        errors = page.evaluate("() => window.__aidcErrors")
        untranslated = ui.untranslated
        browser.close()

    assert len(visited["AI Editor"]) >= 7, visited
    assert len(visited["Dramaturgy Editor"]) >= 5, visited
    assert page_errors == [], page_errors
    assert errors == [], errors
    assert untranslated == {}, untranslated  # 英語の画面の操作の文字に、訳していない日本語が残っている


# 場所の削除を試す作品: 駅=シーンが使う、山頂=シーンの状況が使う(作品から外してもプロジェクトに残る)、
# リフト=移動(リフト→山頂)だけが使う(作品から外すと、移動と一緒にプロジェクトからも消える)
LOCATION_WORLD = """
locations:
  - {key: station, name: 駅}
  - {key: lift, name: リフト}
  - {key: summit, name: 山頂}
site_flows:
  - {key: lift_up, name: リフトで上る, origin: {ref: lift}, destination: {ref: summit}}
dramaturgy:
  title: 場所の削除
  input_language: ja
  locations: [{ref: station}, {ref: lift}, {ref: summit}]
  site_flows: [{ref: lift_up}]
  acts:
    - order: 0
      scenes:
        - {order: 0, title: 駅, location: {ref: station}}
        - {order: 1, title: 景色, situation: {location: {ref: summit}}}
"""


def test_dramaturgy_editor_deletes_location(server_url, client, project):
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=LOCATION_WORLD).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="場所の削除").click()
        ui.settle()
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.locations")).click()
        ui.settle()
        assert page.locator("#dl_delete").is_disabled()  # 何も選んでいない

        def delete(name: str) -> str:
            page.locator("#de-location-master .panel-master-item", has_text=name).first.click()
            ui.settle()
            page.locator("#dl_delete").click()
            ui.settle()
            return page.locator("#toast").inner_text()

        assert "先にその場所のシーンを削除" in delete("駅")
        assert "この作品から外しました" in delete("山頂")
        assert "リフトを削除しました" in delete("リフト")
        names = [el.inner_text() for el in page.locator("#de-location-master .item-alias").all()]
        content = page.evaluate(
            """async () => {
              const drafts = (await apiFetch(`/projects/${state.project.project_id}/drama-drafts?status=open`)).drafts;
              return apiFetch(`/projects/${state.project.project_id}/drama-drafts/${drafts[0].draft_id}/content`);
            }"""
        )
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert names == ["駅"], names
    assert sorted(loc["name"] for loc in content["locations"]) == ["山頂", "駅"]  # 山頂は状況が使うので残る
    assert not content.get("site_flows")  # 移動もプロジェクトから消える(空の一覧は書き出されない)
    assert not content["dramaturgies"][0].get("site_flows")
    assert page_errors == [], page_errors
    assert errors == [], errors


def test_reset_scenes_and_recordings(server_url, client, project, monkeypatch):
    """リセット: Dramaturgy EditorのScenesタブ(種類を選ぶ)・AI Editorの工程ごと・Recordingタブ(音声をすべての言語の分)。"""
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=RECORDING_WORLD).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200
    dramaturgy_id = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]["id"]
    recordings = os.path.join(project.layout.root_dir, "recordings", dramaturgy_id)
    for language in ("ja", "en"):
        os.makedirs(os.path.join(recordings, language))
        with open(os.path.join(recordings, language, "scene.mp3"), "wb") as f:
            f.write(b"x")

    def content(page):
        return page.evaluate(
            """async () => {
              const drafts = (await apiFetch(`/projects/${state.project.project_id}/drama-drafts?status=open`)).drafts;
              const draft = drafts.find((d) => d.title === "Dramaturgy Editor");
              return apiFetch(`/projects/${state.project.project_id}/drama-drafts/${draft.draft_id}/content`);
            }"""
        )["dramaturgies"][0]

    def scenes(d):
        return [s for a in d["acts"] for s in a["scenes"]]

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        dialogs = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.accept()))
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="ハチ北").click()
        ui.settle()

        # Dramaturgy EditorのScenesタブ: 訳文だけを消す(原稿・台詞は残る)
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.scenes")).click()
        ui.settle()
        page.locator("#ds_reset").click()
        assert page.locator("#modal-box .modal-footer .btn-danger").is_disabled()  # まだ選んでいない
        ui.shot("scene_reset")
        page.locator("input[name='scene_reset_kind'][value='translation']").check()
        page.locator("#modal-box .modal-footer .btn-danger").click()
        ui.settle()
        d = content(page)
        dialogues = [e for s in scenes(d) for e in s.get("elements", []) if e["type"] == "dialogue"]
        assert len(dialogues) == 2 and not any(e.get("translations") for e in dialogues)
        assert "訳文3件" in dialogs[-1]

        # Recordingタブの音声の共通設定: 日本語は保存できず、自動設定の提案を欄に入れて保存できる。未保存の入力はタブを移っても残る
        recording_tab = page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.recording"))
        reply = RecordingSettingReply(
            common="Audio guide.", casts=[CastProfileDraft(number=n, profile=f"Voice {n}.") for n in (1, 2)], warnings=["確認"]
        )
        monkeypatch.setattr(
            recording_setting_suggester, "build_task_text_generator", lambda *args, **kwargs: _FakeGenerator(reply)
        )
        recording_tab.click()
        ui.settle()
        assert page.locator("#dr_setting_save").is_disabled()
        page.locator("#dr_setting_common").fill("落ち着いた声")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.scenes")).click()
        ui.settle()
        recording_tab.click()
        ui.settle()
        assert page.locator("#dr_setting_common").input_value() == "落ち着いた声"
        page.locator("#dr_setting_save").click()
        ui.settle()
        setting_path = recordings + ".yaml"
        assert not os.path.exists(setting_path) and page.locator("#dr_setting_save").is_enabled()
        refused = page.evaluate("() => window.__aidcErrors.splice(0)")
        assert len(refused) == 1 and "英語で書いてください" in refused[0]
        page.locator("#dr_setting_suggest").click()
        ui.settle()
        assert page.locator("#dr_setting_cast_1").input_value() == "Voice 2."
        ui.shot("recording_setting")
        page.locator("#dr_setting_save").click()
        ui.settle()
        assert os.path.exists(setting_path) and page.locator("#dr_setting_save").is_disabled()

        # Recordingタブ: すべての言語の音声を消す(共通設定は残る)
        page.locator("#dr_reset").click()
        ui.settle()
        assert not os.path.exists(recordings) and os.path.exists(setting_path)
        assert page.locator("#dr_reset").is_disabled()

        # AI EditorのDirection・Script: その工程の分を消す
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        page.locator("#ab-tabs .panel-tab[data-step='direction']").click()
        ui.settle()
        page.locator("#ab_reset").click()
        ui.settle()
        d = content(page)
        assert not any(s.get("elements") for s in scenes(d))
        assert sum(len((s.get("script") or {}).get("lines", [])) for s in scenes(d)) == 3
        assert page.locator("#ab_reset").is_disabled()
        page.locator("#ab-tabs .panel-tab[data-step='script']").click()
        ui.settle()
        page.locator("#ab_reset").click()
        ui.settle()
        d = content(page)
        assert not any((s.get("script") or {}).get("lines") for s in scenes(d))
        assert [s["title"] for s in scenes(d)] == ["リフト乗り場", "未演出", "台詞なし"]  # シーンは残る
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert page_errors == [], page_errors
    assert errors == [], errors


class _SceneSynopsisGenerator:
    """AI EditorのScenesの工程の偽の生成AI。頼まれたシーン(文脈の「題・あらすじを書くシーン」)のあらすじだけを返す。"""

    def __init__(self):
        self.targets: list[tuple[int, int]] = []
        self.gate = threading.Event()  # 閉じている間は返事を待たせる(画面を移る間の進み具合を確かめるため)
        self.gate.set()

    def accepts_attachment(self, mime_type):
        return False

    def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
        act, scene = re.search(r"# 題・あらすじを書くシーン\(第(\d+)幕のシーン(\d+)\)", prompt[-1].text).groups()
        self.targets.append((int(act), int(scene)))
        assert self.gate.wait(timeout=30)
        draft = SceneSynopsisDraft(act=int(act), scene=int(scene), title="", synopsis=f"AI{len(self.targets)}回目")
        return SceneSynopsisReply(message="ok", has_proposal=True, scenes=[draft], evidence=[], questions=[], warnings=[])


def test_ai_editor_scenes_step_writes_scene_by_scene(server_url, client, project, monkeypatch):
    """Scenesの工程: あらすじの無いシーンを1シーンずつ順に書く。シーンを切り替えても未保存の入力は残る。挿入したシーンも選べる。"""
    generator = _SceneSynopsisGenerator()
    monkeypatch.setattr(ai_builder, "build_task_text_generator", lambda *args, **kwargs: generator)
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    world = """
dramaturgy:
  title: シーンの下書き
  input_language: ja
  acts:
    - {order: 0, scenes: [{order: 0, title: 一}, {order: 1, title: 二, synopsis: 書いてある}]}
    - {order: 1, scenes: [{order: 0, title: 三}]}
"""
    assert client.post(f"{base}/import", content=world).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="シーンの下書き").click()
        ui.settle()
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        page.locator("#ab-tabs .panel-tab[data-step='scenes']").click()
        ui.settle()
        assert page.locator("#ab_scene option").count() == 3

        def synopses():
            return [page.locator(f"#dz_synopsis_{a}_{i}").input_value() for a, i in ((0, 0), (0, 1), (1, 0))]

        # 一括の下書き: あらすじの無いシーンだけを、1シーンずつ順に書いて反映する
        page.locator("#ab_batch").click()
        page.wait_for_selector(".ab-batch-result")
        ui.settle()
        assert generator.targets == [(1, 1), (2, 1)]
        assert synopses() == ["AI1回目", "書いてある", "AI2回目"]
        assert page.locator("#ab_batch").is_disabled()  # 残りのシーンは無い
        ui.shot("ai_editor_scenes_batch")

        # シーンを切り替えても、右側の未保存の入力は残る。送るのは選んだシーンだけ
        page.locator("#dz_synopsis_0_0").fill("手で直した")
        page.locator("#ab_scene").select_option(index=1)
        ui.settle()
        assert synopses()[0] == "手で直した"
        # 生成AIは下書きの内容を読むので、未保存の入力があれば、送る前に保存を求める
        page.locator("input[name='ab_mode'][value='one_shot']").check()
        page.locator("#ab_send").click()
        ui.settle()
        assert "保存していない" in page.evaluate("() => window.__aidcErrors.splice(0)")[0] and len(generator.targets) == 2
        page.locator("#dz_save").click()
        ui.settle()
        page.locator("#ab_send").click()
        page.wait_for_selector("#ab-messages [data-apply]")
        assert generator.targets[-1] == (1, 2)
        assert synopses()[0] == "手で直した"
        page.wait_for_selector("#ai-job-bar", state="hidden")

        # 未保存の入力があれば、全シーンへの送信は先に保存を求める
        page.locator("#dz_synopsis_0_0").fill("もう一度直した")
        page.locator("#ab_send_all").click()
        ui.settle()
        assert len(generator.targets) == 3
        blocked = page.evaluate("() => window.__aidcErrors.splice(0)")
        assert len(blocked) == 1 and "保存していない" in blocked[0]
        page.locator("#dz_save").click()
        ui.settle()
        page.locator("#ab_send_all").click()
        page.wait_for_selector("#ab_send_all_apply")
        ui.settle()
        assert generator.targets[3:] == [(1, 1), (1, 2), (2, 1)]
        assert synopses() == ["もう一度直した", "書いてある", "AI2回目"]  # 集めるだけで反映しない
        # 選んでいるシーンの提案をチャットの側で反映しても、残りを「すべて反映」で反映できる
        page.locator("#ab-messages [data-apply]").last.click()
        ui.settle()
        assert page.locator("[data-send-all-apply]").count() == 2
        page.locator("#ab_send_all_apply").click()
        ui.settle()
        assert synopses() == ["AI4回目", "AI5回目", "AI6回目"]

        # 挿入したシーンも、選択と一括の下書きの対象になる
        page.locator("#dz_ins_title").fill("四")
        page.locator("#dz_insert").click()
        ui.settle()
        assert page.locator("#ab_scene option").count() == 4
        assert page.locator("#ab_batch").is_enabled()

        # 全シーンへの送信は、別の画面に移っても続く。上の帯で進み具合が見え、その間は編集・版の確定ができない
        page.locator("#ab_send_all_close").click()
        generator.gate.clear()
        before = len(generator.targets)
        page.locator("#ab_send_all").click()
        page.wait_for_selector("#ai-job-bar:not([hidden])")
        page.locator("#menubar-left .menu-top-btn", has_text=_message("ja", "menu.edit.title")).click()
        page.get_by_text(_message("ja", "menu.edit.dramaturgyEditor"), exact=True).click()
        page.wait_for_selector("#de-tabs .panel-tab")
        assert "1/3" in page.locator("#ai-job-bar").inner_text()
        ui.shot("ai_editor_send_all_badge")
        assert page.locator("#de_save_version").is_disabled()
        # AI Editorに戻ると、送った工程が開いて帯は同じ所に出ている
        page.locator("#menubar-left .menu-top-btn", has_text=_message("ja", "menu.edit.title")).click()
        page.get_by_text(_message("ja", "menu.edit.aiEditor"), exact=True).click()
        page.wait_for_selector("#ab-tabs .panel-tab.active")
        assert page.locator("#ab-tabs .panel-tab.active").get_attribute("data-step") == "scenes"
        assert page.locator("#ai-job-stop").is_enabled()
        # 離れたまま終わっても、開き直すと結果が出て、まとめて反映できる
        page.locator("#menubar-left .menu-top-btn", has_text=_message("ja", "menu.edit.title")).click()
        page.get_by_text(_message("ja", "menu.edit.dramaturgyEditor"), exact=True).click()
        page.wait_for_selector("#de-tabs .panel-tab")
        generator.gate.set()
        page.wait_for_selector("#ai-job-bar", state="hidden")
        assert len(generator.targets) == before + 3
        ui.settle()
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        assert page.locator("[data-send-all-apply]").count() == 3
        page.locator("#ab_send_all_apply").click()
        ui.settle()
        assert page.locator("[data-send-all-apply]").count() == 0
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert page_errors == [], page_errors
    assert errors == [], errors


def test_dataset_text_files_can_be_added_and_viewed(server_url, client, project, tmp_path):
    """Datasetに文字のファイルを追加し、Data Viewerで見る。HTMLの中のスクリプトは動かない。"""
    files = {
        "notes.txt": "ゲレンデの案内".encode("cp932"),
        "data.json": '{"名前": "リフト"}'.encode(),
        "page.html": "<h1>見出し</h1><script>parent.hacked = 1; document.body.innerHTML = 'x'</script>".encode(),
    }
    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.add_init_script(
            # HTMLの表示の枠(sandbox)の中ではlocalStorageを使えないので、一番外側の画面だけで動かす
            f"if (window === top) {{ localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja'); }}"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        shown = {}
        for name, data in files.items():
            (tmp_path / name).write_bytes(data)
            page.evaluate("() => openProjectOverview(state.project.project_id, 'datasets')")
            ui.settle()
            page.get_by_role("button", name=_message("ja", "dataset.add"), exact=True).click()
            page.locator("#nd_file").set_input_files(str(tmp_path / name))
            page.wait_for_function("(name) => document.querySelector('#nd_filename').value === name", arg=name)
            page.locator("#nd_create").click()
            page.wait_for_selector("#ds_view_data")
            ui.settle()
            page.locator("#ds_view_data").click()
            page.wait_for_selector("#dv-body .text-viewer, #dv-body iframe")
            ui.settle()
            if name.endswith(".html"):
                shown[name] = page.frame_locator("#dv-body iframe").locator("body").inner_text()
            else:
                shown[name] = page.locator("#dv-body .text-viewer").inner_text()
        ui.shot("dataset_html")
        hacked = page.evaluate("() => window.hacked")
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert shown["notes.txt"] == "ゲレンデの案内" and "リフト" in shown["data.json"]
    assert shown["page.html"].strip() == "見出し" and hacked is None
    assert page_errors == [], page_errors
    assert errors == [], errors


def test_scene_expected_duration_in_editors(server_url, client, project):
    """想定再生時間を、Dramaturgy Editor・AI Editor(ScenesとScript)・Location Editorで足せる。空にすると消える。"""
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=RECORDING_WORLD).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.route("**/*", lambda route: route.continue_() if "127.0.0.1" in route.request.url else route.abort())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="ハチ北").click()
        ui.settle()

        def minutes():
            content = page.evaluate(
                """async () => {
                  const drafts = (await apiFetch(`/projects/${state.project.project_id}/drama-drafts?status=open`)).drafts;
                  const draft = drafts.find((d) => d.title === "Dramaturgy Editor");
                  return apiFetch(`/projects/${state.project.project_id}/drama-drafts/${draft.draft_id}/content`);
                }"""
            )
            return [s.get("expected_minutes") for a in content["dramaturgies"][0]["acts"] for s in a["scenes"]]

        # Dramaturgy Editor: ボタンで欄を開いて保存する。正しくない値は保存しない
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.scenes")).click()
        ui.settle()
        page.locator("#de-scene-master .panel-master-item").first.click()
        assert not page.locator("#ds_duration").is_visible()
        page.locator("[data-duration='ds_duration'] [data-duration-add]").click()
        page.locator("#ds_duration").fill("-1")
        page.locator("#ds_save").click()
        assert len(page.evaluate("() => window.__aidcErrors.splice(0)")) == 1
        page.locator("#ds_duration").fill("1.5")
        assert "525" in page.locator("[data-duration='ds_duration'] [data-duration-hint]").inner_text()
        ui.shot("scene_duration")
        page.locator("#ds_save").click()
        ui.settle()
        assert minutes() == [1.5, None, None]

        # AI EditorのScenes: すべてのシーンの欄。1つのSaveで保存する
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        page.locator("#ab-tabs .panel-tab[data-step='scenes']").click()
        ui.settle()
        assert page.locator("#dz_duration_0_0").input_value() == "1.5"
        page.locator("[data-duration='dz_duration_0_1'] [data-duration-add]").click()
        page.locator("#dz_duration_0_1").fill("2")
        page.locator("#dz_save").click()
        ui.settle()
        assert minutes() == [1.5, 2, None]

        # AI EditorのScript: 保存していない台詞の入力を残したまま、時間だけを保存できる
        page.locator("#ab-tabs .panel-tab[data-step='script']").click()
        ui.settle()
        page.locator("[data-line-text='0']").fill("書きかけの台詞")
        page.locator("#dt_duration").fill("3")
        page.locator("#dt_duration_save").click()
        ui.settle()
        assert minutes() == [3, 2, None]
        assert page.locator("[data-line-text='0']").input_value() == "書きかけの台詞"
        assert "1050" in page.locator("[data-script-total]").inner_text()
        ui.shot("script_duration")

        # Location Editor: シーンの詳細。空にして保存すると消える
        ui.menu("menu.edit.title", "menu.edit.locationEditor")
        page.get_by_text("未演出").first.click()
        ui.settle()
        assert page.locator("#lm_scene_duration").input_value() == "2"
        page.locator("#lm_scene_duration").fill("")
        page.locator("#lm_scene_save").click()
        ui.settle()
        assert minutes() == [3, None, None]
        assert page.locator("[data-duration='lm_scene_duration'] [data-duration-add]").is_visible()

        # 属性テーブル: 列で見て、直して、ヘッダーのSaveで保存する。正しくない値は保存しない
        page.locator("#lm_table").click()
        ui.settle()
        assert _message("ja", "sceneDuration.label") in page.locator(".attr-table thead").inner_text()
        cells = page.locator(".attr-table [data-attr='minutes']")
        assert [cells.nth(i).input_value() for i in range(cells.count())] == ["3", "", ""]
        cells.nth(2).fill("-1")
        page.locator("#lm_save").click()
        ui.settle()
        assert len(page.evaluate("() => window.__aidcErrors.splice(0)")) == 1 and minutes() == [3, None, None]
        cells.nth(2).fill("0.5")
        ui.shot("location_table_duration")
        page.locator("#lm_save").click()
        ui.settle()
        assert minutes() == [3, None, 0.5]
        assert cells.nth(2).input_value() == "0.5"
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert page_errors == [], page_errors
    assert errors == [], errors


@pytest.mark.parametrize("language", ["en", "ja"])
def test_compare_with_proposal(client, server_url, project, language, monkeypatch):
    """企画書との比較: 段階ごとに送り、失敗したら途中経過の残りから続け、サマリから選んだ違いだけが変更の記録に入る。"""
    world = (_english_world() if language == "en" else WORLD).replace(
        "  input_language: ja\n", "  input_language: ja\n  proposal: {title: Plan, synopsis: To the hot spring}\n"
    )
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=world).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200

    class Generator:
        calls = 0

        def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
            Generator.calls += 1
            if Generator.calls == 3:  # 3つ目のシーンで1回だけ失敗する
                raise RuntimeError("boom")
            difference = {"kind": "differs", "title": f"Difference {Generator.calls}", "proposal_text": "Hot spring", "work_text": "Summit"}
            if schema.__name__ == "SummaryReply":
                return schema(message="Summary", differences=[{**difference, "places": ["Act 1"]}, {**difference, "kind": "missing", "places": []}], warnings=[])
            return schema(message="Compared", covered=["Trip"], differences=[difference], warnings=[])

    monkeypatch.setattr(proposal_comparator, "build_task_text_generator", lambda project, task, config=None: Generator())
    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(server_url) else route.abort())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', '{language}')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, language)
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            project.layout.root_dir,
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message(language, "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="Hachikita" if language == "en" else "ハチ北").click()
        ui.settle()
        ui.menu("menu.edit.title", "menu.edit.reportEditor")
        page.locator("#rp_compare").click()
        ui.settle()
        assert "7" in page.locator("#pc_count").inner_text()  # 3シーン・作品・幕・登場人物・サマリ
        ui.check_english("Compare dialog")
        ui.shot("compare_dialog")
        page.locator("#modal-box .modal-footer .btn-primary").click()
        page.locator("[data-pc='continue']").wait_for()
        assert Generator.calls == 3 and page.locator("details.pc-stage").count() == 2  # 済んだ途中経過は残る
        assert page.locator("[data-pc-card]").count() == 0
        ui.shot("compare_progress")
        assert page.locator("#ai-job-bar").is_hidden()
        # 別のパネルへ移り、画面が覚えているものを消しても(読み込み直したのと同じ)、途中経過から続けられる
        ui.menu("menu.edit.title", "menu.edit.termEditor")
        page.evaluate("() => proposalComparisons.clear()")
        ui.menu("menu.edit.title", "menu.edit.reportEditor")
        page.locator("[data-report='compare']").click()
        page.locator("[data-pc='continue']").click()
        page.wait_for_function("() => document.querySelectorAll('[data-pc-card]').length === 2")
        ui.settle()
        assert Generator.calls == 8  # 済んだ段階は送り直さない
        page.locator("[data-pc-f='reason']").first.fill("No permission")
        page.locator("[data-pc-check]").first.check()
        ui.check_english("Compare")
        ui.shot("compare_result")
        page.locator("[data-pc='record']").click()
        ui.settle()
        assert page.locator("[data-pc-check]").first.is_disabled()
        page.locator("[data-report='log']").click()
        ui.settle()
        assert page.locator("[data-entry]").count() == 1
        assert page.locator("[data-entry] [data-f='intent']").input_value() == "No permission"
        page.locator("[data-report='compare']").click()
        ui.settle()
        page.on("dialog", lambda dialog: dialog.accept())
        page.locator("[data-pc='discard']").click()
        ui.settle()
        assert page.locator("[data-report='compare']").count() == 0
        errors = page.evaluate("() => window.__aidcErrors")
        untranslated = ui.untranslated
        browser.close()
    assert page_errors == []
    assert len(errors) == 1 and "boom" in errors[0], errors
    assert untranslated == {}


def test_analysis_panel_shows_figures_and_charts(server_url, client, project):
    """作品の分析: 合計・グラフ・表に同じ数値が出る。音声のそろっていない合計では差を出さない。"""
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    world = WORLD.replace("          title: 駅\n", "          title: 駅\n          expected_minutes: 0.1\n")
    world = world.replace("なぜ遅れたのですか", "なぜ遅れたのですか" * 20)
    assert client.post(f"{base}/import", content=world).status_code == 200
    dramaturgy = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    scenes = sorted(dramaturgy["acts"][0]["scenes"], key=lambda s: s["order"])
    recording_store.save_recording(project.layout, dramaturgy["id"], "ja", scenes[1]["id"], mp3_bytes(25000))
    genai_usage_store.add_usage(project.layout.project_db_path, dramaturgy["id"], "write_dialogue", 2, 60.0, True)
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200
    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(server_url) else route.abort())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            project.layout.root_dir,
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="ハチ北").click()
        ui.settle()
        ui.menu("menu.tools.title", "menu.tools.analysis")
        assert page.locator(".da-tile-value").first.inner_text() == "190"  # 3 + 180 + 7
        assert page.locator("[data-chart='time'] .da-row").count() == 3
        assert page.locator("[data-chart='time'] .da-bar--recorded").count() == 1
        assert page.locator("[data-chart='time'] .da-mark").count() == 1
        row = page.locator(".da-table tbody tr").nth(1).inner_text()
        assert "0:32" in row and "0:25" in row and "-0:07" in row
        assert page.locator(".da-table tfoot td").last.inner_text() == "-"  # 駅の音声が無い
        page.locator("[data-chart='time'] .da-row").nth(1).hover()
        assert "0:25" in page.locator("#da-tooltip").inner_text()
        ui.shot("analysis_scenes")
        page.locator("#da-tabs [data-tab='acts']").click()
        assert "0:25 (1/2)" in page.locator(".da-table tbody tr").first.inner_text()
        ui.shot("analysis_acts")
        page.locator("#da-tabs [data-tab='production']").click()
        assert page.locator(".da-tile-value").all_inner_texts() == ["1:13", "1:00", "0:13"]  # 実測60秒と、台詞2つの推定
        assert "台詞" in page.locator(".da-table tbody tr").first.inner_text()
        ui.shot("analysis_production")
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()
    assert page_errors == [] and errors == []
