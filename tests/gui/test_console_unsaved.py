# tests/gui/test_console_unsaved.py
"""
Web GUI: 保存していない入力が消える操作の前に確かめること(unsaved_input.js)。消えない操作・元に戻した入力では聞かないこと。
"""

import pytest

from tests.gui.test_console_async import (  # noqa: F401  (ui・server_urlはfixture)
    CHROME,
    _open_translation,
    server_url,
    ui,
)

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")


def _asked(ui, action) -> int:  # noqa: F811
    """操作(action)をして、出た確認の数を返す。"""
    before = len(ui.dialogs)
    action()
    ui.settle()
    return len(ui.dialogs) - before


def test_dramaturgy_editor_asks_before_losing_input(ui):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    tab = lambda i: page.locator("#de-tabs .panel-tab").nth(i).click()  # noqa: E731
    title = page.locator("#dp_title")
    original = title.input_value()
    title.fill("書きかけ")
    # やめる: タブ・Tree・メニューのどれでも、画面も選択もそのまま
    ui.accept = False
    assert _asked(ui, lambda: tab(6)) == 1
    assert _asked(ui, lambda: page.locator(".tree-node-row").nth(2).click()) == 1
    assert page.locator(".tree-node-row.selected").count() == 0
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.termEditor")) == 1
    assert _asked(ui, lambda: page.select_option("#ui-language", "en")) == 1
    assert page.locator("#ui-language").input_value() == "ja"
    assert _asked(ui, lambda: page.locator("#de_save_version").click()) == 1
    assert title.input_value() == "書きかけ"
    # 元に戻せば聞かない。保存した後も聞かない
    title.fill(original)
    assert _asked(ui, lambda: tab(6)) == 0
    tab(0)
    title.fill("新しい題")
    page.locator("#dp_save").click()
    ui.settle()
    assert _asked(ui, lambda: tab(6)) == 0
    # 続ける: 移って、次からは聞かない
    tab(0)
    title.fill("捨てる")
    ui.accept = True
    assert _asked(ui, lambda: tab(6)) == 1
    assert _asked(ui, lambda: tab(0)) == 0
    assert title.input_value() == "新しい題"


def test_scene_input_that_is_kept_does_not_ask(ui):  # noqa: F811
    """台詞・訳文の入力は切り替えても残るので聞かない。基本設定・翻訳の方針は聞く。"""
    page = ui.page
    _open_translation(ui)
    scene = lambda i: page.locator("#de-scene-master .panel-master-item").nth(i).click()  # noqa: E731
    page.locator("#dtr_0").fill("書きかけ")
    assert _asked(ui, lambda: page.locator("#dtr_language").select_option("fr")) == 0
    page.locator("#dtr_notes").fill("方針")
    ui.accept = False
    assert _asked(ui, lambda: page.locator("#dtr_language").select_option("zh-CN")) == 1
    assert page.locator("#dtr_language").input_value() == "fr" and page.locator("#dtr_notes").input_value() == "方針"
    ui.accept = True
    assert _asked(ui, lambda: scene(1)) == 1
    page.locator("[data-scene-tab=script]").click()
    page.locator("[data-line-text='0']").fill("書きかけの台詞")
    assert _asked(ui, lambda: scene(0)) == 0
    page.locator("[data-scene-tab=plot]").click()
    page.locator("#ds_synopsis").fill("書きかけのあらすじ")
    ui.accept = False
    assert _asked(ui, lambda: scene(1)) == 1
    assert _asked(ui, lambda: page.locator("#ds_save_all").click()) == 1
    assert page.locator("#ds_synopsis").input_value() == "書きかけのあらすじ"


def test_forms_with_rows_ask(ui):  # noqa: F811
    """行を足して欄を作り直しても、未保存のまま。新しい項目をやめれば聞かない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.characterEditor")
    page.locator("#ce-character-master .panel-master-item").first.click()
    page.locator("#cf_tone").fill("丁寧")
    page.locator("[data-action=add-ending]").click()
    ui.accept = False
    assert _asked(ui, lambda: page.locator("#ce-tabs .panel-tab").nth(1).click()) == 1
    assert page.locator("#cf_tone").input_value() == "丁寧"
    page.locator("#ce-character-detail [data-action=save]").click()
    ui.settle()
    assert _asked(ui, lambda: page.locator("#ce-tabs .panel-tab").nth(1).click()) == 0

    ui.menu("menu.edit.title", "menu.edit.termEditor")
    page.locator("#te-master-bar .btn").click()
    page.locator(".te-f-text").first.fill("但馬")
    page.locator("[data-action=add-form]").click()
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.characterEditor")) == 1
    assert page.locator(".te-f-text").first.input_value() == "但馬"
    page.locator("[data-action=cancel-new]").click()
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.characterEditor")) == 0


def test_report_log_and_drafts(ui):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    page.evaluate(
        """async () => {
          const v = document.querySelector("production-report-view");
          for (const title of ["一", "二"]) {
            await apiFetch(`/projects/${v.projectId}/change-log`, { method: "POST",
              bodyObj: { dramaturgy_id: v.dramaturgyId, source: "manual", title, intent: "", changes: [], proposal_points: [] } });
          }
          await v.select("log");
        }"""
    )
    titles = page.locator("[data-f=title]")
    titles.nth(0).fill("一つ目")
    titles.nth(1).fill("二つ目")
    page.locator("[data-log-save]").nth(0).click()  # ほかの記録の入力は残る
    ui.settle()
    assert [titles.nth(i).input_value() for i in range(2)] == ["一つ目", "二つ目"]
    ui.accept = False
    assert _asked(ui, lambda: page.locator("[data-report=log]").click()) == 1
    page.locator("[data-log-save]").nth(1).click()
    ui.settle()
    assert _asked(ui, lambda: page.locator("[data-report=log]").click()) == 0
    assert [titles.nth(i).input_value() for i in range(2)] == ["一つ目", "二つ目"]


def test_location_and_project_settings(ui):  # noqa: F811
    """パネルが状態として持つ入力: パネルの中の切り替えでは聞かず、離れるときに聞く。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.locationEditor")
    page.evaluate("() => { const p = document.querySelector('location-map-panel'); p.select(p.items[0].uid); }")
    page.locator("#lm_address").fill("書きかけ")
    ui.accept = False
    assert _asked(ui, lambda: page.evaluate("() => document.querySelector('location-map-panel').select(null)")) == 0
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.termEditor")) == 1
    page.evaluate("() => { const p = document.querySelector('location-map-panel'); p.selectScene(p.sceneRows[0].scene.id); }")
    page.locator("#lm_scene_title").fill("書きかけの題")
    second = "() => { const p = document.querySelector('location-map-panel'); p.selectScene(p.sceneRows[1].scene.id); }"
    assert _asked(ui, lambda: page.evaluate(second)) == 1
    assert page.locator("#lm_scene_title").input_value() == "書きかけの題"
    ui.accept = True
    ui.menu("menu.project.title", "menu.project.settings")
    assert page.locator("#po_name").count() == 1
    page.locator("#po-tabs .panel-tab").nth(1).click()
    ui.settle()
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.termEditor")) == 0  # 触っていなければ聞かない
    ui.menu("menu.project.title", "menu.project.settings")
    page.locator("#po-tabs .panel-tab").nth(2).click()
    page.locator("#ds-master .btn").click()
    page.locator("#nd_notes").fill("書きかけ")
    ui.accept = False
    assert _asked(ui, lambda: page.locator("#po-tabs .panel-tab").nth(0).click()) == 0
    page.locator("#po-tabs .panel-tab").nth(2).click()
    assert page.locator("#nd_notes").input_value() == "書きかけ"
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.termEditor")) == 1


def test_chat_and_voice_setting_are_kept(ui):  # noqa: F811
    """AI Editorの書きかけの指示と、音声の共通設定の入力は、聞かずに残す。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    page.locator("#ab_input").fill("書きかけの指示")
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")) == 0
    page.locator("#de-tabs .panel-tab").nth(8).click()
    page.locator("#dr_setting_common").fill("Calm voice")
    assert _asked(ui, lambda: ui.menu("menu.edit.title", "menu.edit.aiEditor")) == 0
    assert page.locator("#ab_input").input_value() == "書きかけの指示"
    # 右側の入力は、工程・シーンの切り替えの前に聞く
    page.locator(".panel-tab[data-step=synopsis]").click()
    ui.settle()
    page.locator("#dy_synopsis").fill("書きかけ")
    ui.accept = False
    assert _asked(ui, lambda: page.locator(".panel-tab[data-step=script]").click()) == 1
    assert page.locator("#dy_synopsis").input_value() == "書きかけ"
    ui.accept = True
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(8).click()
    page.locator("#dr_setting_common").wait_for()
    assert page.locator("#dr_setting_common").input_value() == "Calm voice"
    assert page.locator("#dr_setting_save").is_enabled()
    assert ui.dialogs[-1].startswith("保存していない入力")
