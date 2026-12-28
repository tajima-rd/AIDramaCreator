# tests/gui/test_console_dramaturgy_copy.py
"""
Web GUI: Edit > Copy Dramaturgy...・New Dramaturgy...。作品が確定してTreeに出ること、確定していない変更があれば断ること。
"""

import pytest

from tests.conftest import parse_yaml
from tests.gui.test_console_async import (  # noqa: F401  (ui・server_urlはfixture)
    CHROME,
    server_url,
    ui,
)
from tests.gui.test_console_smoke import _message

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")


def _works(client, project):
    return parse_yaml(client.get(f"/projects/{project.project_id}/drama-model"))["dramaturgies"]


def test_copy_creates_a_confirmed_work(ui, client, project):  # noqa: F811
    page = ui.page
    page.locator(".tree-node-row", has_text=_message("ja", "tree.dramaturgies")).click()
    ui.settle()
    page.locator(".tree-node-row", has_text="ハチ北").click()  # Dramaturgy Editorが開く
    ui.settle()
    ui.menu("menu.edit.title", "menu.edit.copyDramaturgy")
    title = page.locator("#modal-box #f_title")
    assert title.input_value() == "ハチ北(コピー)"
    title.fill("")
    page.locator("#modal-box [data-btn-index='1']").click()
    assert page.locator("#modal-backdrop").is_visible() and len(_works(client, project)) == 1
    title.fill("ハチ北 別のガイド")
    ui.shot("dramaturgy_copy")
    page.locator("#modal-box [data-btn-index='1']").click()
    ui.settle()
    assert "作品「ハチ北 別のガイド」を作成しました" in ui.toasts()[-1][1]
    source, work = _works(client, project)
    assert work["title"] == "ハチ北 別のガイド"
    scenes = work["acts"][0]["scenes"]
    assert [s["title"] for s in scenes] == [s["title"] for s in source["acts"][0]["scenes"]]
    assert scenes[0]["location"] and not any("script" in s or "elements" in s for s in scenes)
    assert len(work["casts"]) == 2

    # Treeから開ける
    page.locator(".tree-node-row", has_text="ハチ北 別のガイド").click()
    ui.settle()
    assert page.evaluate("() => state.selectedDramaturgyId") == work["id"]


def test_new_dramaturgy_still_works_and_pending_changes_block_both(ui, client, project):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.newDramaturgy")
    page.locator("#modal-box #f_title").fill("新作")
    page.locator("#modal-box [data-btn-index='1']").click()
    ui.settle()
    source, work = _works(client, project)
    assert work["title"] == "新作" and work["agents"]

    drafts = f"/projects/{project.project_id}/drama-drafts"
    draft_id = parse_yaml(client.post(drafts, content="title: Dramaturgy Editor\n"))["draft_id"]
    assert client.post(f"{drafts}/{draft_id}/edit", content="locations: [{name: 駅}]").status_code == 200
    for item in ("menu.edit.copyDramaturgy", "menu.edit.newDramaturgy"):
        page.evaluate("(id) => { state.selectedDramaturgyId = id; }", source["id"])
        ui.menu("menu.edit.title", item)
        page.locator("#modal-box #f_title").fill("作れない")
        page.locator("#modal-box [data-btn-index='1']").click()
        ui.settle()
        assert "確定していない変更" in ui.toasts()[-1][1]
        page.locator("#modal-box [data-btn-index='0']").click()
    assert len(_works(client, project)) == 2
