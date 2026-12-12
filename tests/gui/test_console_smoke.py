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

from tests.api.test_drama_draft import SAMPLE_DRAMA_DIR
from tests.api.test_reconcile import WORLD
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


@pytest.fixture
def work(client, project):
    """台詞・原稿・配役のある作品を1つ持つプロジェクト(確定した版がある)。"""
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    assert client.post(f"{base}/confirm", content="note: GUIの確認\n").status_code == 200
    return {"path": project.layout.root_dir, "title": "ハチ北"}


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
        self.shot_dir = os.environ.get("AIDC_GUI_SCREENSHOT_DIR")
        self.shots = 0

    def shot(self, name: str) -> None:
        """AIDC_GUI_SCREENSHOT_DIRがあれば、今の画面の写真を残す。"""
        if self.shot_dir:
            os.makedirs(self.shot_dir, exist_ok=True)
            self.shots += 1
            self.page.screenshot(path=os.path.join(self.shot_dir, f"{self.language}_{self.shots:02d}_{name}.png"))

    def settle(self) -> None:
        self.page.wait_for_timeout(150)
        self.page.wait_for_function("() => window.__aidcInflight === 0", timeout=15000)
        self.page.wait_for_timeout(150)

    def menu(self, top: str, item: str) -> None:
        """topとitemは翻訳のキー(menu.edit.title等)。"""
        self.page.locator(".menu-top-btn", has_text=_message(self.language, top)).click()
        self.page.locator(".menu-item", has_text=_message(self.language, item)).first.click()
        self.settle()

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
        return names

    def close_modal(self) -> None:
        self.page.locator("#modal-box button", has_text=_message(self.language, "common.button.cancel")).click()
        self.settle()


@pytest.mark.parametrize("language", ["en", "ja"])
def test_console_panels_open_without_errors(server_url, work, language):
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
        ui.menu("menu.edit.title", "menu.edit.characterEditor")
        visited["Character Editor"] = ui.click_tabs("#ce-tabs")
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
        ui.menu("menu.project.title", "menu.project.preferences")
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

        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert len(visited["AI Editor"]) >= 7, visited
    assert len(visited["Dramaturgy Editor"]) >= 5, visited
    assert page_errors == [], page_errors
    assert errors == [], errors
