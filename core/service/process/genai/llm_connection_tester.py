# core/service/process/genai/llm_connection_tester.py
"""
文章生成(LLM)の設定で、実際に短い文章を生成できるかを確かめる(Preferencesの接続テスト)。
保存前の設定を試せるよう、プロジェクトに保存された設定ではなく渡された設定を使う。
"""

import copy
import time
from typing import Optional

from core.project.project import LlmSetting, Project

from .generator_builder import build_text_generator
from .llm_role import LlmRole

TEST_PROMPT = "Reply with the single word: OK"


class LlmConnectionTestOutcome:
    def __init__(self, ok: bool, message: str, response_text: Optional[str], elapsed_seconds: float):
        self.ok: bool = ok
        self.message: str = message
        self.response_text: Optional[str] = response_text
        self.elapsed_seconds: float = elapsed_seconds


def check_llm_connection(project: Project, setting: LlmSetting) -> LlmConnectionTestOutcome:
    """settingで生成器を作って短い文章を生成させる。失敗しても例外にせず、理由を返す。
    作品作り・作業補助のどちらの設定も同じ方法で試す(役割は生成器の作り方に関わらない)。"""
    start = time.perf_counter()
    try:
        trial = copy.copy(project)  # 確かめる設定だけを差し替えた写し(元のプロジェクトは変えない)
        trial.creative_llm = setting
        generator = build_text_generator(trial, LlmRole.CREATIVE)
        text = generator.generate(TEST_PROMPT)
    except Exception as exc:  # 接続・認証・モデル名の誤り等、原因を問わず利用者に見せる
        return LlmConnectionTestOutcome(
            ok=False,
            message=f"{type(exc).__name__}: {exc}",
            response_text=None,
            elapsed_seconds=time.perf_counter() - start,
        )
    return LlmConnectionTestOutcome(
        ok=True,
        message="生成できました。",
        response_text=text,
        elapsed_seconds=time.perf_counter() - start,
    )
