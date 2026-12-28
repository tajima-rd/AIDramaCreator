# tests/gui/test_console_recording_download.py
"""Recordingタブのダウンロード(1シーン・一括)が、シーンの順番の分かる名前で保存されることを、Chromeで確かめる。"""

import zipfile

import pytest

from core.infra.store import recording_store

pytest.importorskip("playwright.sync_api")

from tests.gui.test_console_async import server_url, ui  # noqa: E402, F401
from tests.gui.test_console_smoke import CHROME  # noqa: E402


@pytest.mark.skipif(not CHROME, reason="Chromeが無い")
def test_downloads_are_named_in_scene_order(ui, project):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(8).click()
    download_all = page.locator("#dr_download_all")
    download_all.wait_for()
    assert download_all.is_disabled() and "(0)" in download_all.inner_text()

    work_id, scene_ids = page.evaluate(
        """() => {
          const p = document.querySelector("dramaturgy-editor-panel");
          return [p.dramaturgyId, p.recordingList.scenes.map((s) => s.scene_id)];
        }"""
    )
    for index in (0, 1):
        recording_store.save_recording(project.layout, work_id, "ja", scene_ids[index], b"%d" % index)
    page.evaluate("() => document.querySelector('dramaturgy-editor-panel').reloadRecordings()")
    assert "(2)" in download_all.inner_text()

    with page.expect_download() as one:
        page.locator("[data-scene-row] a[download]").first.click()
    assert one.value.suggested_filename == "scene-01-リフト乗り場.mp3"

    # 保存先を選ぶダイアログは自動では操作できないので、ブラウザの既定の保存にする
    page.evaluate("() => { window.showSaveFilePicker = undefined; }")
    with page.expect_download() as every:
        download_all.click()
    assert every.value.suggested_filename == "ハチ北_ja.zip"
    with zipfile.ZipFile(every.value.path()) as archive:
        assert archive.namelist() == ["scene-01-リフト乗り場.mp3", "scene-02-未演出.mp3"]
    page.wait_for_function("() => !document.querySelector('#dr_download_all').disabled")
