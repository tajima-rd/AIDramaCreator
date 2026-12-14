# core/genai/rate_limit.py
"""
提供元の上限(1分あたりの回数・入力トークン数、1日あたりの回数)への備え。提供元に依存しない部品で、具象(gemini/等)が使う。

- RequestPolicy: 送り方の決まり(同じモデルへの送信の最小間隔・送り直しの回数・1回の待ちの上限)
- RateLimitError: 上限にかかって、送り直しても通らなかった(kindは上限の種類、retry_afterは提供元が示す待ち時間)
- call_with_policy: 最小間隔を空けて送り、上限(と提供元の一時的な失敗)なら待って送り直す。1日の上限は待っても
  回復しないので送り直さない
- 送った量・上限にかかったことは、ロガー`core.genai.usage`に残す(本文・キーは残さない)

最小間隔は、プロセスの中で同じ(提供元, モデル)への送信をまとめて数える(複数の画面・スレッドから同時に送っても空く)。
"""

import logging
import random
import threading
import time
from collections.abc import Callable
from typing import Literal, Optional

usage_logger = logging.getLogger("core.genai.usage")

LimitKind = Literal["rpm", "tpm", "rpd", "unknown"]
LIMIT_LABELS = {
    "rpm": "1分あたりの回数",
    "tpm": "1分あたりの入力トークン数",
    "rpd": "1日あたりの回数",
    "unknown": "回数・量",
}


class RequestPolicy:
    """送り方の決まり(生成器ごと)。"""

    def __init__(self, min_interval: float = 2.0, max_retries: int = 3, max_wait: float = 60.0, base_wait: float = 5.0):
        self.min_interval: float = min_interval  # 同じモデルへの送信の最小間隔(秒)
        self.max_retries: int = max_retries  # 上限・一時的な失敗のときに送り直す回数
        self.max_wait: float = max_wait  # 1回の待ちの上限(秒)
        self.base_wait: float = base_wait  # 提供元が待ち時間を示さないときの最初の待ち(回ごとに倍にする)


DEFAULT_POLICY = RequestPolicy()


class RateLimitError(RuntimeError):
    """上限にかかった。kindは上限の種類、retry_afterは提供元が示す待ち時間(秒。1日の上限・不明ならNone)。"""

    def __init__(self, kind: LimitKind, retry_after: Optional[float], detail: str = ""):
        self.kind: LimitKind = kind
        self.retry_after: Optional[float] = retry_after
        self.detail: str = detail
        message = f"生成AIの上限({LIMIT_LABELS[kind]})にかかりました。"
        if kind == "rpd":
            message += "今日はこれ以上送れません(翌日に回復します)。"
        elif retry_after is not None:
            message += f"{round(retry_after)}秒ほど待ってから、もう一度送ってください。"
        super().__init__(message + (f"({detail})" if detail else ""))


class TransientError(RuntimeError):
    """提供元の一時的な失敗(混雑の503等)。送り直すと通ることがある。"""

    def __init__(self, message: str, retry_after: Optional[float] = None):
        super().__init__(message)
        self.retry_after: Optional[float] = retry_after


_gate_lock = threading.Lock()
_gates: dict[tuple[str, str], threading.Lock] = {}
_last_sent: dict[tuple[str, str], float] = {}


def _gate(key: tuple[str, str]) -> threading.Lock:
    with _gate_lock:
        return _gates.setdefault(key, threading.Lock())


def wait_turn(key: tuple[str, str], min_interval: float, sleep: Callable[[float], None] = time.sleep) -> None:
    """同じ(提供元, モデル)への前の送信から、min_interval秒が経つまで待つ。"""
    if min_interval <= 0:
        return
    with _gate(key):
        wait = _last_sent.get(key, -1e9) + min_interval - time.monotonic()
        if wait > 0:
            sleep(wait)
        _last_sent[key] = time.monotonic()


def call_with_policy[T](
    key: tuple[str, str],
    call: Callable[[], T],
    classify: Callable[[Exception], Optional[Exception]],
    policy: RequestPolicy = DEFAULT_POLICY,
    label: str = "",
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """callを最小間隔を空けて呼ぶ。classifyは提供元の例外をRateLimitError・TransientError(どちらでもなければNone)に直す。
    上限・一時的な失敗なら待って送り直し、送り直しても通らなければRateLimitError(または元の例外)を投げる。"""
    attempt = 0
    while True:
        wait_turn(key, policy.min_interval, sleep)
        try:
            return call()
        except Exception as exc:
            problem = classify(exc)
            if problem is None:
                raise
            kind = problem.kind if isinstance(problem, RateLimitError) else "transient"
            usage_logger.warning(
                "limit provider=%s model=%s task=%s kind=%s retry_after=%s attempt=%d",
                key[0], key[1], label or "-", kind, problem.retry_after, attempt + 1,
            )  # fmt: skip
            if kind == "rpd" or attempt >= policy.max_retries:
                if isinstance(problem, RateLimitError):
                    raise problem from exc
                raise
            wait = problem.retry_after
            if wait is None:
                wait = policy.base_wait * (2**attempt) + random.uniform(0, 1)
            sleep(min(wait, policy.max_wait))
            attempt += 1


def log_usage(
    provider: str,
    model: str,
    label: str,
    input_tokens: Optional[int],
    output_tokens: Optional[int],
    seconds: float,
    thinking_tokens: Optional[int] = None,
) -> None:
    """送った量の記録。output_tokensは返事の本文、thinking_tokensは推論に使った量(分かる提供元だけ。出力の上限に数える提供元がある)。"""
    usage_logger.info(
        "usage provider=%s model=%s task=%s input_tokens=%s output_tokens=%s thinking_tokens=%s seconds=%.1f",
        provider, model, label or "-", input_tokens, output_tokens, thinking_tokens, seconds,
    )  # fmt: skip
