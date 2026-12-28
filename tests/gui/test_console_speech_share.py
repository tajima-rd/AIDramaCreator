# tests/gui/test_console_speech_share.py
"""
シーンの話す割合の欄(scene_speech_share.js)のGUIテスト。Dramaturgy EditorのScenesタブとAI EditorのScenes・Scriptで、
保存・1人のときの100%の固定・正しくない合計・指定と実際の割合の表示・配役の削除を確かめる。
"""

import pytest

from tests.conftest import parse_yaml

playwright_api = pytest.importorskip("playwright.sync_api")

from tests.gui.test_console_smoke import (  # noqa: E402, F401
    CHROME,
    WATCH_SCRIPT,
    Console,
    _message,
    server_url,
)

WORLD = """
characters: [{key: a, name: 弥次}, {key: b, name: 喜多}, {key: c, name: 女将}]
dramaturgy:
  title: 膝栗毛
  input_language: ja
  characters: [{ref: a}, {ref: b}, {ref: c}]
  casts:
    - {key: ca, character: {ref: a}}
    - {key: cb, character: {ref: b}}
    - {key: cc, character: {ref: c}}
  acts:
    - order: 0
      scenes:
        - order: 0
          title: 宿
          script:
            lines:
              - {order: 0, cast: {ref: ca}, text: あいうえおか}
              - {order: 1, cast: {ref: cb}, text: あいうえ}
        - {order: 1, title: 道}
"""


@pytest.mark.skipif(not CHROME, reason="Chromeが無い")
def test_speech_shares_in_editors(server_url, client, project):  # noqa: F811
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    ids = [c["id"] for c in parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]["casts"]]
    assert client.post(f"{base}/confirm", content="note: GUI check\n").status_code == 200

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("dialog", lambda dialog: dialog.accept())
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
            str(project.layout.root_dir),
        )
        ui.settle()
        page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
        ui.settle()
        page.locator(".tree-node-row", has_text="膝栗毛").click()
        ui.settle()

        def shares():
            content = page.evaluate(
                """async () => {
                  const drafts = (await apiFetch(`/projects/${state.project.project_id}/drama-drafts?status=open`)).drafts;
                  const draft = drafts.find((d) => d.title === "Dramaturgy Editor");
                  return apiFetch(`/projects/${state.project.project_id}/drama-drafts/${draft.draft_id}/content`);
                }"""
            )
            work = content["dramaturgies"][0]
            index = {c["key"]: ids.index(c["id"]) for c in work["casts"]}
            return [{index[s["cast"]["ref"]]: s["percent"] for s in scene.get("speech_shares", [])} for scene in work["acts"][0]["scenes"]]

        def field(name, cast):
            return page.locator(f"[id='{name}_{ids[cast]}']")

        # Dramaturgy Editor: 100%を超える・全員に指定して100%でない値は保存しない
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.scenes")).click()
        ui.settle()
        page.locator("#de-scene-master .panel-master-item").first.click()
        page.locator("[data-speech-share='ds_share'] [data-share-add]").click()
        for values in (("80", "30", ""), ("50", "30", "10"), ("1.5", "", "")):
            for cast, value in enumerate(values):
                field("ds_share", cast).fill(value)
            page.locator("#ds_save").click()
            assert len(page.evaluate("() => window.__aidcErrors.splice(0)")) == 1
        # ほかの全員が0%なら100%に固定し、0%をやめると元の値に戻る
        for cast, value in enumerate(("50", "0", "0")):
            field("ds_share", cast).fill(value)
        assert field("ds_share", 0).input_value() == "100" and field("ds_share", 0).is_disabled()
        assert "1行残っています" in page.locator("[data-speech-share='ds_share']").inner_text()
        ui.shot("speech_share_fixed")
        page.locator("#ds_save").click()
        ui.settle()
        assert shares() == [{1: 0, 2: 0}, {}]
        assert field("ds_share", 0).input_value() == "100" and field("ds_share", 0).is_disabled()
        field("ds_share", 1).fill("30")
        assert field("ds_share", 0).input_value() == "" and field("ds_share", 0).is_enabled()
        field("ds_share", 0).fill("70")
        page.locator("#ds_save").click()
        ui.settle()
        assert shares() == [{0: 70, 1: 30, 2: 0}, {}]

        # AI EditorのScenes: 1つのSaveで保存する。何も変えなければ未保存にならない
        ui.menu("menu.edit.title", "menu.edit.aiEditor")
        page.locator("#ab-tabs .panel-tab[data-step='scenes']").click()
        ui.settle()
        assert page.evaluate("() => document.querySelector('dramaturgy-editor-panel').unsavedSynopsisCount()") == 0
        page.locator("[data-speech-share='dz_share_0_1'] [data-share-add]").click()
        field("dz_share_0_1", 1).fill("40")
        assert page.evaluate("() => document.querySelector('dramaturgy-editor-panel').unsavedSynopsisCount()") == 1
        page.locator("#dz_save").click()
        ui.settle()
        assert shares() == [{0: 70, 1: 30, 2: 0}, {1: 40}]

        # AI EditorのScript: 指定と実際の割合。話者を変えると割合も変わる
        page.locator("#ab-tabs .panel-tab[data-step='script']").click()
        ui.settle()
        actual = page.locator("[data-script-shares]")
        assert "弥次 60%(指定 70%)" in actual.inner_text() and "喜多 40%(指定 30%)" in actual.inner_text()
        page.locator("[data-line-cast='1']").select_option(ids[2])
        assert "女将 40%(指定 0%)" in actual.locator(".field-warning").inner_text()
        field("dt_share", 0).fill("60")
        field("dt_share", 1).fill("40")
        page.locator("#dt_duration_save").click()
        ui.settle()
        assert shares()[0] == {0: 60, 1: 40, 2: 0}
        assert page.locator("[data-line-cast='1']").input_value() == ids[2]  # 保存していない台詞の入力は残る
        ui.shot("speech_share_script")

        # 台詞の無い配役を消すと、割合も消える
        ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
        page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.casts")).click()
        ui.settle()
        page.locator(".panel-master-item", has_text="女将").click()
        page.locator("#dc_delete").click()
        ui.settle()
        assert shares() == [{0: 60, 1: 40}, {1: 40}]
        errors = page.evaluate("() => window.__aidcErrors")
        browser.close()

    assert page_errors == [], page_errors
    assert errors == [], errors
