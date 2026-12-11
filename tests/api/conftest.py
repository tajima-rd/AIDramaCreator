# tests/api/conftest.py
"""
APIの結合テストで共通に使うfixture。

- fake: AI Editorの生成AI(ai_builder.build_task_text_generator)を偽物に差し替える。state["generator"]に
  返す生成器(tests.api.test_ai_build._FakeGenerator等)を入れ、state["tasks"]に呼ばれたタスクが残る。
  別の処理の生成AIを差し替えるテスト(遡り修正・制作報告書・訳文)は、同じ名前のfixtureをそのファイルで定義して上書きする
"""

import pytest

from core.service.process.genai import ai_builder


@pytest.fixture
def fake(monkeypatch):
    state = {"tasks": [], "generator": None}

    def build(project, task_code, config=None):
        state["tasks"].append(task_code)
        return state["generator"]

    monkeypatch.setattr(ai_builder, "build_task_text_generator", build)
    return state
