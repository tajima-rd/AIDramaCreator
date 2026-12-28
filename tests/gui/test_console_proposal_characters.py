# tests/gui/test_console_proposal_characters.py
"""
Web GUI: 企画書のフォーム(AI Editor・Dramaturgy Editor)の登場人物。新しい行と、登録済みの人物から選んだ行を足せること、
登録済みの人物は選択肢から外れて印が付くこと、保存できること。工程のタブはCastingがSynopsisの前に並ぶこと。
"""

import pytest

from tests.gui.test_console_async import (  # noqa: F401  (ui・server_urlはfixture)
    CHROME,
    server_url,
    ui,
)
from tests.gui.test_console_smoke import _message

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")


def test_add_new_and_existing_characters(ui):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    steps = page.locator("#ab-tabs .panel-tab").evaluate_all("(els) => els.map((e) => e.dataset.step)")
    assert steps.index("relationships") < steps.index("casting") < steps.index("synopsis") < steps.index("scenes")

    rows = page.locator(".proposal-character-row")
    # 企画書に登録済みの人物がいれば消して、選べるようにする
    while rows.count():
        page.locator(".pc-remove").first.click()
    select = page.locator("#pp_existing_character")
    options = select.locator("option").evaluate_all("(els) => els.map((e) => e.value)")
    name = options[0]
    assert name

    page.locator("#pp_add_character").click()
    assert rows.count() == 1 and page.locator(".pc-name").first.input_value() == ""
    assert not page.locator(".pc-registered").first.is_visible()
    page.locator(".pc-name").first.fill("通りすがり")

    select.select_option(name)
    page.locator("#pp_add_existing").click()
    assert rows.count() == 2 and page.locator(".pc-name").nth(1).input_value() == name
    assert page.locator(".pc-name").first.input_value() == "通りすがり"  # 入力中の行は残る
    assert page.locator(".pc-registered").nth(1).is_visible()
    assert name not in select.locator("option").evaluate_all("(els) => els.map((e) => e.value)")
    page.locator(".pc-registered").nth(1).scroll_into_view_if_needed()
    ui.shot("proposal_existing_character")

    # 名前を書き換えると印が消え、選択肢に戻る
    page.locator(".pc-name").nth(1).fill("別の名前")
    assert not page.locator(".pc-registered").nth(1).is_visible()
    assert name in select.locator("option").evaluate_all("(els) => els.map((e) => e.value)")
    page.locator(".pc-name").nth(1).fill(name)

    page.locator("#pp_save").click()
    ui.settle()
    names = page.locator(".pc-name").evaluate_all("(els) => els.map((e) => e.value)")
    assert names == ["通りすがり", name]

    # Dramaturgy EditorのProposalタブも同じ部品
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab", has_text=_message("ja", "dramaturgyEditor.tab.proposal")).click()
    ui.settle()
    assert page.locator(".pc-registered").nth(1).is_visible()
    assert page.locator("#pp_add_existing").count() == 1
