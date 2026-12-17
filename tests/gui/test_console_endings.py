# tests/gui/test_console_endings.py
"""
Web GUI: AI EditorのCharactersの工程の語尾の提案が、提案の中身に出て、Applyで右側の人物パネルに入ること。
Reconcile from Scriptの提案でも語尾が読めること。生成AIは偽物に差し替える。
"""

import pytest

from core.prompt.ai_build.characters import CharactersReply
from core.service.process.genai import ai_builder
from tests.api.test_ai_build_world import _character, _ending, _reply
from tests.gui.test_console_async import (  # noqa: F401  (ui・server_urlはfixture)
    CHROME,
    server_url,
    ui,
)

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")


class _EndingGenerator:
    def __init__(self, name: str):
        self.name: str = name

    def accepts_attachment(self, mime_type):
        return False

    def generate_structured(self, prompt, schema, system_instruction=None, attachments=None):
        character = _character(self.name, endings=[_ending("conjecture", "〜だろう。", "〜かもしれん。")])
        return _reply(CharactersReply, characters=[character], groups=[], relationships=[])


def test_proposed_endings_are_shown_and_applied(ui, monkeypatch):  # noqa: F811
    page = ui.page
    ui.menu("menu.edit.title", "menu.edit.aiEditor")
    page.locator("#ab-tabs .panel-tab[data-step='characters']").click()
    ui.settle()
    name = page.evaluate("() => document.querySelector('character-editor-panel').content.characters[0].name")
    generator = _EndingGenerator(name)
    monkeypatch.setattr(ai_builder, "build_task_text_generator", lambda *args, **kwargs: generator)
    page.locator("input[name='ab_mode'][value='one_shot']").check()
    page.locator("#ab_send").click()
    page.wait_for_selector("#ab-messages [data-apply]")
    assert "推測: 〜だろう。 / 〜かもしれん。" in page.locator("#ab-messages").text_content()
    page.wait_for_selector("#ai-job-bar", state="hidden")
    page.locator("#ab-messages [data-apply]").click()
    page.wait_for_selector("#ab-messages [data-undo]")
    ui.settle()
    page.locator("character-editor-panel .panel-master-item", has_text=name).first.click()
    ui.settle()
    kinds = page.locator(".cf-ending-kind").evaluate_all("(els) => els.map((e) => e.value)")
    examples = page.locator(".cf-ending-examples").evaluate_all("(els) => els.map((e) => e.value)")
    assert dict(zip(kinds, examples, strict=True))["conjecture"] == "〜だろう。 / 〜かもしれん。"


def test_reconcile_shows_nested_values(ui):  # noqa: F811
    html = ui.page.evaluate(
        """() => customElements.get('reconcile-panel').prototype.proposalHtml.call(
          { stage: 'characters', sceneEntries: () => [] },
          { characters: [{ name: '西谷', endings: [{ kind: 'normal', examples: ['〜じゃ。'] }] }] })"""
    )
    assert "〜じゃ。" in html and "[object Object]" not in html
