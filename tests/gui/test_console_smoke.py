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

from core.service.process.genai import term_extractor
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
        actions = page.locator(".rp-actions").first.inner_text()
        assert _message(language, "report.action.reloadFacts") in actions
        if language == "en":
            assert not JAPANESE.search(actions), actions
        ui.shot("report_editor")
        page.locator("#rp_profile").click()  # 基本情報の見出しの横の歯車
        ui.settle()
        ui.close_modal()
        page.locator("[data-report='log']").click()
        ui.settle()

        ui.menu("menu.tools.title", "menu.tools.reconcile")
        ui.shot("reconcile")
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


def test_reset_scenes_and_recordings(server_url, client, project):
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

        # Recordingタブ: すべての言語の音声を消す
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.recording")).click()
        ui.settle()
        page.locator("#dr_reset").click()
        ui.settle()
        assert not os.path.exists(recordings)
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
