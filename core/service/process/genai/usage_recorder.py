# core/service/process/genai/usage_recorder.py
"""
生成AIを呼んだ時間を、作品ごとに記録する(core.infra.store.genai_usage_store)。作品のために生成AIを呼ぶ処理は、送信の部分だけを
recorded_usageで囲む(新しい処理を足すときも同じ)。提供元に依存しないよう、生成器の中ではなく呼ぶ側で測る。
"""

import logging
import sqlite3
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Optional

from core.infra.store import genai_usage_store

SPEECH_TASK = "speech"  # 音声合成(エージェントのタスクではないので、ここで名前を決める)

_logger = logging.getLogger(__name__)


class UsageCounter:
    """囲んだ中の送信の数。1回でないとき(音声の台詞ごとの送信)は、呼ぶ側が数える。"""

    def __init__(self, calls: int):
        self.calls: int = calls


@contextmanager
def recorded_usage(
    db_path: str,
    dramaturgy_id: str,
    task: str,
    scene_id: Optional[str] = None,
    language: Optional[str] = None,
    calls: int = 1,
) -> Iterator[UsageCounter]:
    """囲んだ部分の時間を記録する。失敗した送信も(待った時間なので)残し、例外はそのまま投げる。
    記録に失敗しても、生成AIの返事は捨てない(ログに残すだけ)。"""
    counter = UsageCounter(calls)
    started = time.monotonic()
    succeeded = False
    try:
        yield counter
        succeeded = True
    finally:
        seconds = time.monotonic() - started
        if counter.calls:  # 1回も送らずに失敗した(声の設定の誤り等)ときは残さない
            try:
                genai_usage_store.add_usage(
                    db_path, dramaturgy_id, task, counter.calls, seconds, succeeded, scene_id, language
                )
            except sqlite3.Error as exc:
                _logger.warning("生成AIを呼んだ時間を記録できませんでした: %s", exc)
