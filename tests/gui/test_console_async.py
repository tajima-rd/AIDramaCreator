# tests/gui/test_console_async.py
"""
Web GUI: 生成AIの応答を待つ間に画面を操作しても、入力・結果が失われず、別の所に混ざらないことを確かめる。

生成AIを呼ぶAPIの要求はブラウザの側で止めておき(hold)、画面を操作してから偽の応答を返す。生成AIは呼ばない。
"""

import json

import pytest
import yaml

from tests.api.test_recording import WORLD
from tests.conftest import parse_yaml
from tests.gui.test_console_smoke import (  # noqa: F401  (server_urlはfixture)
    CHROME,
    WATCH_SCRIPT,
    Console,
    playwright_api,
    server_url,
)

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")


class HeldRequests:
    """止めた要求。replyで、止めた順に応答を返す。"""

    def __init__(self, page, pattern: str, method: str = "POST"):
        self.page = page
        self.routes = []
        page.route(pattern, lambda route: self.routes.append(route) if route.request.method == method else route.fallback())

    def wait(self, count: int = 1) -> None:
        for _ in range(100):
            if len(self.routes) >= count:
                return
            self.page.wait_for_timeout(50)
        raise AssertionError("要求が届かない")

    def reply(self, index: int, body: dict, status: int = 200) -> None:
        self.wait(index + 1)
        self.routes[index].fulfill(status=status, content_type="application/json", body=json.dumps(body))
        self.page.wait_for_timeout(500)


class HoldingConsole(Console):
    """要求を止めたまま画面を操作するので、通信が無くなるまでではなく、決まった時間だけ待つ。"""

    def settle(self) -> None:
        self.page.wait_for_timeout(700)


@pytest.fixture
def ui(server_url, client, project):  # noqa: F811
    """作品を1つ選んだ画面。ui.toastsに通知、ui.dialogsに確認の文が残る(確認はui.acceptの答えを返す)。"""
    pid = project.project_id
    draft = parse_yaml(client.post(f"/projects/{pid}/drama-drafts", content="title: Dramaturgy Editor\n"))
    base = f"/projects/{pid}/drama-drafts/{draft['draft_id']}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    work = parse_yaml(client.get(f"{base}/content"))["dramaturgies"][0]
    proposal = {"dramaturgies": [{"id": work["id"], "proposal": {"characters": [{"name": "新人", "description": "x"}]}}]}
    assert client.post(f"{base}/edit", content=yaml.safe_dump(proposal, allow_unicode=True)).status_code == 200
    assert client.post(f"{base}/confirm", content="note: x\n").status_code == 200
    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        console = HoldingConsole(page, "ja")
        console.dialogs, console.accept, page_errors = [], True, []

        def answer(dialog):
            console.dialogs.append(dialog.message)
            dialog.accept() if console.accept else dialog.dismiss()

        page.on("dialog", answer)
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(server_url) else route.abort())
        page.add_init_script(
            f"localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja')"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        page.evaluate(
            """() => {
              window.__toasts = [];
              const toast = window.showToast;
              window.showToast = (message, kind = "info") => { window.__toasts.push([kind, String(message)]); return toast(message, kind); };
            }"""
        )
        console.toasts = lambda: page.evaluate("() => window.__toasts")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            project.layout.root_dir,
        )
        page.evaluate("(id) => { state.selectedDramaturgyId = id; }", work["id"])
        yield console
        browser.close()
    assert page_errors == []


def _open_translation(ui) -> None:
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    ui.page.locator("#de-tabs .panel-tab").nth(7).click()
    ui.page.locator("#de-scene-master .panel-master-item").first.click()
    ui.page.locator("[data-scene-tab=translation]").click()


def _translation(ui) -> dict:
    lines = ui.page.evaluate(
        "() => document.querySelector('dramaturgy-editor-panel').sceneEntries()[0].scene.script.lines.map((l) => l.id)"
    )
    return {
        "language": "zh-CN",
        "lines": [{"line_id": line, "translated_text": f"中文{i}"} for i, line in enumerate(lines)],
        "warnings": ["注意A"],
    }


def test_translation_goes_to_requested_language(ui):
    """待つ間に言語を切り替えても、訳は頼んだ言語に入る。保存していない訳は切り替えても残り、Saveで下書きに入る。"""
    page = ui.page
    _open_translation(ui)
    held = HeldRequests(page, "**/scene-translation")
    page.locator("#dtr_translate").click()
    held.wait()
    page.locator("#dtr_language").select_option("fr")
    assert page.locator("#dtr_translate").is_disabled()
    held.reply(0, _translation(ui))
    assert page.locator("#dtr_0").input_value() == "[excited] Bienvenue."
    assert "訳文を作りました" in ui.toasts()[-1][1]
    assert page.locator("#ds_save_all").is_enabled()

    page.locator("#dtr_language").select_option("zh-CN")
    assert [page.locator(f"#dtr_{i}").input_value() for i in range(2)] == ["中文0", "中文1"]
    assert "注意A" in page.locator("#dt-warnings").inner_text()
    page.locator("#dtr_1").fill("手直し")
    page.locator("#de-scene-master .panel-master-item").nth(1).click()
    page.locator("#de-scene-master .panel-master-item").first.click()
    assert page.locator("#dtr_1").input_value() == "手直し"
    page.locator("[data-scene-save]").click()
    ui.settle()
    assert page.locator("[data-scene-save]").is_disabled()
    assert page.locator("#dtr_1").input_value() == "手直し"
    dialogues = page.evaluate(
        "() => document.querySelector('dramaturgy-editor-panel').sceneEntries()[0].scene.elements.map((e) => e.translations || [])"
    )
    assert {x["language"]: x["text"] for x in dialogues[0]} == {
        "zh-CN": "中文0",
        "fr": "[excited] Bienvenue.",
        "en": "[excited] Welcome.",
    }
    assert dialogues[1] == [{"language": "zh-CN", "text": "手直し"}]


def test_translation_survives_leaving_panel(ui):
    page = ui.page
    _open_translation(ui)
    held = HeldRequests(page, "**/scene-translation")
    page.locator("#dtr_translate").click()
    held.wait()
    body = _translation(ui)
    ui.page.evaluate("() => actionOpenTermEditor()")
    held.reply(0, body)
    _open_translation(ui)
    assert page.locator("#dtr_0").input_value() == "中文0"


def test_translation_stays_editable_after_failure(ui):
    page = ui.page
    _open_translation(ui)
    held = HeldRequests(page, "**/scene-translation")
    page.locator("#dtr_1").fill("前の入力")
    page.locator("#dtr_notes").fill("方針")
    page.locator("#dtr_translate").click()
    held.wait()
    assert not page.locator("#dtr_1").is_editable()
    held.reply(0, {"detail": "NG"}, 502)
    assert page.locator("#dtr_1").input_value() == "前の入力" and page.locator("#dtr_1").is_editable()
    assert page.locator("#dtr_notes").input_value() == "方針"
    assert page.locator("#dtr_translate").is_enabled()


def test_report_draft_stays_with_its_report(ui):
    """章の下書き中に別の報告書・変更の記録を選んでも、選んだ画面が入れ替わらない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    page.locator("#rp_new").click()
    ui.settle()
    page.locator("[data-rp=issue]").click()
    ui.settle()
    page.locator("#rp_new").click()
    ui.settle()
    held = HeldRequests(page, "**/generate")
    page.locator("[data-ai]").first.check()
    for i, other in enumerate(("1", "log")):
        page.locator("[data-report='2']").click()
        page.wait_for_timeout(400)
        page.locator("[data-ai]").first.check()
        page.locator("[data-rp=generate]").click()
        held.wait(i + 1)
        page.locator(f"[data-report='{other}']").click()
        page.wait_for_timeout(400)
        if other == "1":
            assert "第2報の章をResearcherが書いています" in page.locator("#ai-job-bar").inner_text()
            assert page.locator("[data-rp=pdf]").is_enabled()  # ほかの報告書の操作はできる
        report = page.evaluate(
            """async () => {
              const v = document.querySelector("production-report-view");
              return apiFetch(`${v.base}/2?${v.query()}`);
            }"""
        )
        held.reply(i, {"report": report, "warnings": []})
        if other == "1":
            assert "第1報" in page.locator("#rp-detail h2").inner_text()
            assert page.locator("[data-rp=pdf]").is_enabled()
        else:
            assert page.locator("#rp_log_add").count() == 1
    page.locator("[data-report='2']").click()
    page.wait_for_timeout(400)
    assert "第2報" in page.locator("#rp-detail h2").inner_text()


def test_character_import_keeps_selected_character(ui):
    """取り込みの間に別の人物を見ていれば、終わっても選択はそのまま(一覧には新しい人物が出る)。その間は編集できない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.characterEditor")
    page.locator("#ce-character-master .btn").nth(1).click()
    page.locator("[data-import-action=create]").wait_for()
    held = HeldRequests(page, "**/character-import")
    page.locator("[data-import-action=create]").click()
    held.wait()
    page.locator("#ce-character-master .panel-master-item").first.click()
    name = page.locator("#cf_name").input_value()
    assert not page.locator("#cf_name").is_editable()
    assert page.locator("#ce-character-detail [data-action=save]").is_disabled()
    # 偽の応答の前に、取り込みと同じ変更を下書きに入れる(処理自身の要求として)
    created = page.evaluate(
        """async () => {
          const p = document.querySelector("character-editor-panel");
          await apiFetch(`${p.draft.base()}/edit`, { method: "POST", bodyObj: { characters: [{ name: "新人" }] }, job: AiJob.current });
          return (await p.draft.content()).characters.find((c) => c.name === "新人").id;
        }"""
    )
    held.reply(0, {"character_id": created})
    assert page.locator("#cf_name").input_value() == name and page.locator("#cf_name").is_editable()
    assert page.locator("#ce-character-master .panel-master-item", has_text="新人").count() == 1


def test_character_check_result_survives_leaving(ui):
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.characterEditor")
    page.evaluate(
        """async () => {
          const p = document.querySelector("character-editor-panel");
          await p.edit({ characters: [{ name: "新人" }] });
        }"""
    )
    page.locator("#ce-character-master .btn").nth(1).click()
    held = HeldRequests(page, "**/character-import/check")
    page.locator("[data-import-action=check]").click()
    held.wait()
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    held.reply(0, {"conflict": True, "reasons": ["年齢が違う"]})
    assert "矛盾の確認が終わりました" in ui.toasts()[-1][1]
    ui.menu("menu.edit.title", "menu.edit.characterEditor")
    assert "年齢が違う" in page.locator(".ci-card").inner_text()


def test_reconcile_keeps_edits_when_apply_fails(ui):
    page = ui.page
    ui.menu("menu.tools.title", "menu.tools.reconcile")
    page.locator("[data-rc-scene]").first.check()
    page.locator("[data-rc=start]").click()
    held = HeldRequests(page, "**/reconcile")
    applied = HeldRequests(page, "**/reconcile/apply")
    page.locator("[data-rc=propose]").click()
    scenes = [{"act": 1, "scene": n, "title": "", "synopsis": "AI案"} for n in (1, 2)]
    held.reply(0, {"stage": "scenes", "message": "m", "proposal": {"scenes": scenes}, "changes": ["c"], "warnings": [],
                   "questions": [], "upstream_note": "", "base_revision": 1})  # fmt: skip
    page.locator("[data-rc-field]").first.fill("手で直した")
    page.locator("[data-rc-item]").nth(1).uncheck()
    page.locator("[data-rc=apply]").click()
    applied.reply(0, {"detail": "NG"}, 400)
    assert page.locator("[data-rc-field]").first.input_value() == "手で直した"
    assert not page.locator("[data-rc-item]").nth(1).is_checked()
    page.locator("[data-rc=apply]").click()
    applied.wait(2)
    sent = yaml.safe_load(applied.routes[1].request.post_data)["proposal"]["scenes"]
    assert [s["synopsis"] for s in sent] == ["手で直した"]


def test_reconcile_continues_after_leaving(ui):
    """遡り修正: 画面を離れても処理が続き、意図・提案・手で直した内容が残る。"""
    page = ui.page
    ui.menu("menu.tools.title", "menu.tools.reconcile")
    page.locator("[data-rc-scene]").first.check()
    page.locator("#rc_intent").fill("意図")
    page.locator("[data-rc=start]").click()
    held = HeldRequests(page, "**/reconcile")
    page.locator("[data-rc=propose]").click()
    held.wait()
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    held.reply(0, {"stage": "scenes", "message": "m", "proposal": {"scenes": [{"act": 1, "scene": 1, "title": "", "synopsis": "AI案"}]},
                   "changes": ["c"], "warnings": [], "questions": [], "upstream_note": "", "base_revision": 1})  # fmt: skip
    assert "続けられます" in ui.toasts()[-1][1]
    ui.menu("menu.tools.title", "menu.tools.reconcile")
    assert page.locator("[data-rc-field]").first.input_value() == "AI案"
    page.locator("[data-rc-field]").first.fill("手で直した")
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    ui.menu("menu.tools.title", "menu.tools.reconcile")
    assert page.locator("[data-rc-field]").first.input_value() == "手で直した"
    assert page.evaluate("() => document.querySelector('reconcile-panel').intent") == "意図"


def test_lock_while_ai_is_working(ui):
    """処理の間: どの画面でも編集を止め、見る操作は残す。書き込みのAPIも断る。終われば元に戻る。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    held = HeldRequests(page, "**/messages")
    page.locator("#ab_input").fill("相談")
    page.locator("#ab_send").click()
    held.wait()
    bar = page.locator("#ai-job-bar")
    assert "Proposal" in bar.inner_text() and not page.locator("#ai-job-stop").is_visible()  # 1回の呼び出しは止められない
    assert not page.locator("#ab_input").is_editable() and page.locator("#ab_send").is_disabled()
    ui.shot("ai_job_bar")

    # 別の工程・画面を見られる。編集はできない
    page.locator(".panel-tab[data-step=synopsis]").click()
    ui.settle()
    assert not page.locator("#dy_synopsis").is_editable() and page.locator("#dy_save").is_disabled()
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    assert page.locator("#de_save_version").is_disabled() and not page.locator("#dp_title").is_editable()
    page.locator("#de-tabs .panel-tab").nth(7).click()
    page.locator("#de-scene-master .panel-master-item").first.click()
    page.locator("[data-scene-tab=script]").click()
    assert page.locator("[data-line-text='0']").input_value() == "ようこそ。"
    assert not page.locator("[data-line-text='0']").is_editable()
    ui.shot("ai_job_locked_scene")
    ui.menu("menu.edit.title", "menu.edit.locationEditor")
    assert page.locator("#lm_save_version").is_disabled() and page.locator("#lm_tree").is_enabled()
    assert bar.is_visible()
    refused = page.evaluate(
        """async () => {
          const draft = document.querySelector("location-map-panel").draft;
          return Promise.all([draft.edit({}), draft.confirm().then(() => apiFetch(`${draft.base()}/discard`, { method: "POST" }))].map(
            (p) => p.then(() => "ok", (e) => e.status)));
        }"""
    )
    assert refused == [423, 423]
    ui.menu("menu.edit.title", "menu.edit.newDramaturgy")
    assert page.locator("#modal-backdrop").is_hidden() and "編集できません" in ui.toasts()[-1][1]
    # 用語辞書は下書きの外なので直せる。生成AIの処理は同時に1つだけ
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    page.locator("#te-master-bar .btn").click()
    assert page.locator(".te-form .te-f-text").first.is_editable()
    page.locator("#te_collect").click()
    assert "別の処理" in ui.toasts()[-1][1]

    # 戻ると送った工程が開く(二重には送れない)。終わると元に戻る
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    assert page.locator("#ab-tabs .panel-tab.active").get_attribute("data-step") == "proposal"
    assert page.locator("#ab_send").is_disabled()
    held.reply(0, {"detail": "NG"}, 502)
    assert bar.is_hidden()
    assert page.locator("#ab_input").input_value() == "相談" and page.locator("#ab_input").is_editable()
    assert page.locator("#ab_send").is_enabled() and len(held.routes) == 1
    assert page.locator("[data-ai-lock]").count() == 0


def test_draft_all_continues_after_leaving(ui):
    """一括の下書き: 画面を離れても続き、反映した内容が開いている画面に出る。帯の停止で、今のシーンの後に止まる。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    page.locator(".panel-tab[data-step=scenes]").click()
    ui.settle()
    held = HeldRequests(page, "**/messages")
    applied = HeldRequests(page, "**/messages/*/apply")
    page.locator("#ab_input").fill("短く")
    page.locator("#ab_batch").click()
    held.wait()
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(7).click()
    page.locator("#de-scene-master .panel-master-item").first.click()
    reply = {"id": 5, "step": "scenes", "role": "assistant", "mode": "one_shot", "text": "", "proposal": {"scenes": []},
             "proposal_status": "pending", "warnings": []}  # fmt: skip
    held.reply(0, reply)
    applied.wait()
    page.evaluate(
        """async () => {
          const p = document.querySelector("dramaturgy-editor-panel");
          const { act, scene } = p.sceneEntries()[0];
          const patch = { dramaturgies: [{ id: p.dramaturgyId, acts: [{ id: act.id, scenes: [{ id: scene.id, synopsis: "AIのあらすじ" }] }] }] };
          await apiFetch(`${p.draft.base()}/edit`, { method: "POST", bodyObj: patch, job: AiJob.current });
        }"""
    )
    applied.reply(0, {**reply, "proposal_status": "applied"})
    held.wait(2)
    assert "2/3" in page.locator("#ai-job-bar").inner_text()
    page.locator("#ai-job-stop").click()
    assert "止めます" in page.locator("#ai-job-bar").inner_text()
    held.reply(1, {"detail": "NG"}, 502)
    ui.settle()
    assert len(held.routes) == 2 and page.locator("#ai-job-bar").is_hidden()
    assert "1/3" in ui.toasts()[-1][1] and "AIエディタを開く" in ui.toasts()[-1][1]
    assert page.locator("#ds_synopsis").input_value() == "AIのあらすじ" and page.locator("#ds_synopsis").is_editable()
    assert "未確定の変更" in page.locator(".panel-header-version").inner_text()
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    assert page.locator("#ab-tabs .panel-tab.active").get_attribute("data-step") == "scenes"
    assert "NG" in page.locator(".ab-batch-result").inner_text()
    page.locator("#ab_batch_close").click()
    assert page.locator(".ab-batch-result").count() == 0


def test_voice_suggestion_survives_leaving(ui):
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(8).click()
    page.locator("#dr_setting_suggest").wait_for()
    held = HeldRequests(page, "**/setting/suggest")
    page.locator("#dr_setting_suggest").click()
    held.wait()
    setting = page.evaluate("() => document.querySelector('dramaturgy-editor-panel').voiceSetting")
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    held.reply(0, {"setting": {**setting, "common": "Calm voice"}, "warnings": []})
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(8).click()
    page.locator("#dr_setting_common").wait_for()
    assert page.locator("#dr_setting_common").input_value() == "Calm voice"
    assert page.locator("#dr_setting_save").is_enabled()


def test_term_collection_continues_and_keeps_candidates(ui):
    """用語の収集: 画面を離れても続く。候補は閉じても残り、直した内容も残る。編集中なら一覧を割り込ませない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    page.locator("#te_collect").click()
    ui.settle()
    held = HeldRequests(page, "**/extract")
    page.locator("#modal-box .modal-footer .btn-primary").click()
    held.wait()
    assert page.locator("#modal-backdrop").is_hidden() and "1/2" in page.locator("#ai-job-bar").inner_text()
    ui.menu("menu.edit.title", "menu.edit.characterEditor")
    candidate = {"text": "但馬", "kind": "place", "reading": "たじま", "description": "", "scheme": "kana", "scenes": ["1-1"],
                 "occurrences": 1}  # fmt: skip
    held.reply(0, {"language": "ja", "candidates": [candidate], "registered": [], "warnings": []})
    held.reply(1, {"detail": "NG"}, 502)  # 失敗したシーンは飛ばす
    assert "1件見つけました" in ui.toasts()[-1][1]
    ui.menu("menu.edit.title", "menu.edit.termEditor")
    page.locator("#te_candidates").click()
    assert "NG" in page.locator("#modal-box").inner_text()
    page.locator(".te-c-reading").fill("タジマ")
    page.mouse.click(8, 400)  # 枠の外を押しても閉じない
    page.locator("#modal-box .modal-footer .btn:not(.btn-primary)").click()
    page.locator("#te_candidates").click()
    assert page.locator(".te-c-reading").input_value() == "タジマ"
    page.locator("[data-cand=dismiss]").click()
    page.locator("#modal-box .modal-footer .btn:not(.btn-primary)").click()
    assert page.locator("#te_candidates").count() == 0

    # 入力の途中に終わったら、一覧は開かずにボタンだけを出す
    page.locator("#te_collect").click()
    ui.settle()
    page.locator("#modal-box .modal-footer .btn-primary").click()
    held.wait(3)
    page.locator("#te-master-bar .btn").click()
    page.locator(".te-f-text").first.fill("書きかけ")
    held.reply(2, {"language": "ja", "candidates": [candidate], "registered": [], "warnings": []})
    held.reply(3, {"language": "ja", "candidates": [], "registered": [], "warnings": []})
    assert page.locator("#modal-backdrop").is_hidden() and page.locator("#te_candidates").is_visible()
    assert page.locator(".te-f-text").first.input_value() == "書きかけ"


def test_report_writing_continues_after_leaving(ui):
    """章の下書き: 画面を離れて戻っても、書き終わるまでその報告書は直せず、終わると書けた文章が出る。作品はロックしない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    page.locator("#rp_new").click()
    ui.settle()
    held = HeldRequests(page, "**/generate")
    page.locator("[data-ai]").first.check()
    page.locator("[data-rp=generate]").click()
    held.wait()
    assert ui.dialogs == []  # 空の章を書かせるだけなら聞かない
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    assert page.locator("#dp_title").is_editable()
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    assert page.locator("[data-text]").first.is_disabled() and page.locator("[data-rp=save]").is_disabled()
    report = page.evaluate(
        """async () => {
          const v = document.querySelector("production-report-view");
          const r = await apiFetch(`${v.base}/1?${v.query()}`);
          const sections = r.sections.map((s, i) => ({ key: s.key, source: s.source, text: i === 0 ? "書けた文章" : s.text }));
          return apiFetch(`${v.base}/1`, { method: "PUT",
            bodyObj: { dramaturgy_id: v.dramaturgyId, stage: r.stage, report_date: r.report_date, sections, consultation: [] } });
        }"""
    )
    held.reply(0, {"report": report, "warnings": []})
    assert page.locator("[data-text]").first.input_value() == "書けた文章"
    assert page.locator("[data-text]").first.is_editable()


def test_recording_updates_rows_as_scenes_finish(ui):
    """録音: できたシーンから一覧に出し、ほかの行は描き直さない。失敗したシーンは飛ばして示す。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab").nth(8).click()
    page.locator("#dr_language").wait_for()
    page.evaluate(
        """() => {
          const p = document.querySelector("dramaturgy-editor-panel");
          p.recordingList.scenes.forEach((s) => (s.problems = []));
          p.drawRecordings();
        }"""
    )
    held = HeldRequests(page, "**/recordings")
    page.locator("#dr_all").click()
    held.wait()
    info = page.evaluate("() => document.querySelector('dramaturgy-editor-panel').recordingList.scenes[0]")
    held.reply(0, {**info, "recorded": True, "recorded_at": "2026-12-17T00:00:00", "size": 1})
    rows = page.locator("[data-scene-row]")
    assert rows.nth(0).locator("audio").count() == 1 and rows.nth(1).locator("audio").count() == 0
    assert rows.nth(0).locator("[data-record]").is_disabled()
    page.evaluate("() => { document.querySelector('[data-scene-row] audio').dataset.mark = '1'; }")
    held.reply(1, {"detail": "NG"}, 502)
    held.reply(2, {**info, "scene_id": "x", "recorded": True, "recorded_at": None, "size": 1})
    assert page.locator("audio[data-mark]").count() == 1  # 終わっても、再生中の行を描き直さない
    assert "NG" in page.locator("#dr-result").inner_text() and "2シーン" in page.locator("#dr-result").inner_text()
    assert rows.nth(0).locator("[data-record]").is_enabled() and "(1)" in page.locator("#dr_reset").inner_text()
    page.locator("#dr_result_close").click()
    assert page.locator("#dr-result").inner_text() == ""


def test_recording_reports_cause_and_stop(ui):
    """録音の通知: 失敗の原因が読める。途中で止めたら、成功の通知にしない。"""
    page = ui.page
    held = HeldRequests(page, "**/recordings")
    run = """() => {
      RecordingJob.run({ projectId: state.project.project_id, dramaturgyId: state.selectedDramaturgyId, title: "W", language: "ja",
        draft: { draftId: "x" }, scenes: [1, 2].map((n) => ({ act_number: 1, scene_number: n, scene_id: `s${n}` })) });
    }"""
    page.evaluate(run)
    held.reply(0, {})
    held.reply(1, {"detail": "CAUSE"}, 502)
    toast = page.locator("#toast").inner_text()
    assert "CAUSE" in toast and "2シーンのうち1シーン" in toast
    page.evaluate(run)
    held.reply(2, {"detail": "設定の誤り"}, 400)  # 次も失敗する見込みの高い失敗では止める
    assert len(held.routes) == 3 and ui.toasts()[-1][0] == "error"
    page.evaluate(run)
    held.wait(4)
    page.locator("#ai-job-stop").click()
    held.reply(3, {})
    assert ui.toasts()[-1] == ["warn", "W: 1シーンの音声を作ったところで止まりました"]


def test_comparison_continues_after_leaving(ui):
    """企画書との比較: 画面を離れても続く。作品はロックしない。止めたら、戻って続けられる。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    page.locator("[data-report=log]").click()
    ui.settle()
    page.locator("#rp_compare").click()
    ui.settle()
    held = HeldRequests(page, "**/proposal-comparison/stage")
    page.locator("#modal-box .modal-footer .btn-primary").click()
    held.wait()
    assert page.locator("[data-pc=stop], [data-pc=discard]").count() == 0  # 停止は上の帯だけ
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    assert page.locator("#dp_title").is_editable()
    run = page.evaluate("() => [...proposalComparisons.values()][0].run")
    run["stages"][0] = {**run["stages"][0], "done": True, "message": "一致しています"}
    held.reply(0, {"run": run})
    held.wait(2)
    page.locator("#ai-job-stop").click()
    run["stages"][1] = {**run["stages"][1], "done": True, "message": "一致しています"}
    held.reply(1, {"run": run})
    assert "途中で止めました" in ui.toasts()[-1][1] and len(held.routes) == 2
    ui.menu("menu.edit.title", "menu.edit.reportEditor")
    page.locator("[data-report=compare]").click()
    ui.settle()
    assert page.locator("[data-pc=continue]").is_enabled()


def test_send_all_asks_to_save_translation_first(ui):
    """保存していない訳文・翻訳の方針があれば、先に保存を求める。送っている間は「送り終わりました」と出さない。"""
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    page.locator(".panel-tab[data-step=translation]").click()
    ui.settle()
    held = HeldRequests(page, "**/messages")
    page.locator("#ab_input").fill("確かめて")
    page.locator("#dtr_1").fill("手入力の訳")
    page.locator("#ab_send_all").click()
    assert "保存していない" in ui.toasts()[-1][1] and held.routes == []
    page.locator("#ab_save_all").click()
    ui.settle()
    page.locator("#dtr_notes").fill("入力中の方針")
    page.locator("#ab_send_all").click()
    assert "保存していない" in ui.toasts()[-1][1] and held.routes == []
    page.locator("#dtr_notes_save").click()
    ui.settle()
    page.locator("#ab_send_all").click()
    held.wait()
    result = page.locator(".ab-batch-result")
    assert "送り終わりました" not in result.inner_text() and "0/1" in result.inner_text()
    held.reply(0, {"id": 9, "step": "translation", "role": "assistant", "mode": "dialogue", "text": "ok", "proposal": None,
                   "proposal_status": None})  # fmt: skip
    assert "送り終わりました" in result.inner_text()
    assert page.locator("#dtr_1").input_value() == "手入力の訳"
    assert page.locator("#dtr_notes").input_value() == "入力中の方針"


def test_apply_confirms_before_discarding_input(ui):
    """提案の反映は、消える入力があれば確かめる。断る・反映に失敗すると、入力は残る。"""
    page = ui.page
    message = {"id": 7, "step": "synopsis", "role": "assistant", "mode": "dialogue", "text": "t", "proposal": {"synopsis": "AI"},
               "proposal_status": "pending", "changed_fields": ["x"], "questions": [], "warnings": [], "evidence": []}  # fmt: skip
    page.route(
        "**/messages?*",
        lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps({"messages": [message]})),
    )
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    page.locator(".panel-tab[data-step=synopsis]").click()
    ui.settle()
    applied = HeldRequests(page, "**/messages/7/apply")
    page.locator("#dy_act_title_0").fill("未保存の幕題")
    ui.accept = False
    page.locator("[data-apply]").click()
    assert len(ui.dialogs) == 1 and applied.routes == []
    ui.accept = True
    page.locator("[data-apply]").click()
    applied.reply(0, {"detail": "NG"}, 400)
    assert page.locator("#dy_act_title_0").input_value() == "未保存の幕題"
    page.locator("[data-apply]").click()
    applied.reply(1, {**message, "proposal_status": "applied"})
    assert len(ui.dialogs) == 3
    assert page.locator("#dy_act_title_0").input_value() == ""
    page.locator("[data-apply]").click()  # 入力が無ければ確かめない
    applied.wait(3)
    assert len(ui.dialogs) == 3
