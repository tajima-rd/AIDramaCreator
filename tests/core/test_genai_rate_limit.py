# tests/core/test_genai_rate_limit.py
"""
生成AIの上限への備え(core.genai.rate_limit・Geminiの429の読み取り)のテスト。提供元は呼ばない。

- 429の詳細から上限の種類(RPM・TPM・RPD)と待ち時間を読む
- 上限・一時的な失敗なら示された時間だけ待って送り直し、送り直しても通らなければRateLimitError。1日の上限は送り直さない
- 同じモデルへの送信の間を最小間隔だけ空ける。送った入力・出力のトークン数を記録する
"""

import logging
from types import SimpleNamespace

import pytest
from google.genai import errors
from pydantic import BaseModel

from core.genai.gemini.generator import GeminiTextGenerator, classify_error
from core.genai.rate_limit import RateLimitError, RequestPolicy, call_with_policy, wait_turn


def _quota_error(quota_id, delay="37s", code=429):
    details = [{"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaId": quota_id}]}]
    if delay:
        details.append({"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": delay})
    return errors.ClientError(code, {"error": {"code": code, "status": "RESOURCE_EXHAUSTED", "message": "quota", "details": details}})


@pytest.mark.parametrize(
    ("quota_id", "kind", "retry_after"),
    [
        ("GenerateContentInputTokensPerModelPerMinute-FreeTier", "tpm", 37.0),
        ("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "rpm", 37.0),
        ("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "rpd", None),
    ],
)
def test_classify_quota_errors(quota_id, kind, retry_after):
    problem = classify_error(_quota_error(quota_id))
    assert isinstance(problem, RateLimitError)
    assert (problem.kind, problem.retry_after) == (kind, retry_after)


def test_classify_other_errors():
    assert classify_error(errors.ClientError(400, {"error": {"code": 400, "status": "INVALID_ARGUMENT"}})) is None
    assert classify_error(ValueError("x")) is None
    assert classify_error(errors.ServerError(503, {"error": {"code": 503, "status": "UNAVAILABLE"}})) is not None


def _flaky(failures, error):
    state = {"calls": 0}

    def call():
        state["calls"] += 1
        if state["calls"] <= failures:
            raise error
        return "ok"

    return call, state


def test_retries_after_the_given_delay_then_succeeds():
    sleeps = []
    call, state = _flaky(2, _quota_error("GenerateContentInputTokensPerModelPerMinute"))
    policy = RequestPolicy(min_interval=0)
    assert call_with_policy(("Gemini", "m"), call, classify_error, policy, sleep=sleeps.append) == "ok"
    assert state["calls"] == 3 and sleeps == [37.0, 37.0]


def test_gives_up_after_max_retries_with_capped_wait():
    sleeps = []
    call, state = _flaky(99, _quota_error("GenerateContentInputTokensPerModelPerMinute", delay="120s"))
    policy = RequestPolicy(min_interval=0, max_retries=3, max_wait=60)
    with pytest.raises(RateLimitError) as caught:
        call_with_policy(("Gemini", "m"), call, classify_error, policy, sleep=sleeps.append)
    assert state["calls"] == 4 and sleeps == [60, 60, 60]
    assert caught.value.kind == "tpm" and "1分あたりの入力トークン数" in str(caught.value)


def test_daily_limit_is_not_retried():
    sleeps = []
    call, state = _flaky(99, _quota_error("GenerateRequestsPerDayPerProjectPerModel"))
    with pytest.raises(RateLimitError) as caught:
        call_with_policy(("Gemini", "m"), call, classify_error, RequestPolicy(min_interval=0), sleep=sleeps.append)
    assert state["calls"] == 1 and sleeps == [] and caught.value.retry_after is None


def test_other_errors_are_raised_at_once():
    call, state = _flaky(99, errors.ClientError(400, {"error": {"code": 400, "status": "INVALID_ARGUMENT"}}))
    with pytest.raises(errors.ClientError):
        call_with_policy(("Gemini", "m"), call, classify_error, RequestPolicy(min_interval=0), sleep=lambda s: None)
    assert state["calls"] == 1


def test_min_interval_between_sends():
    sleeps = []
    key = ("Gemini", "interval-test")
    wait_turn(key, 2.0, sleeps.append)
    wait_turn(key, 2.0, sleeps.append)
    assert len(sleeps) == 1 and 1.5 < sleeps[0] <= 2.0
    wait_turn(("Gemini", "other-model"), 2.0, sleeps.append)  # 別のモデルは数えない
    assert len(sleeps) == 1


class _Answer(BaseModel):
    value: str


def test_gemini_generator_retries_and_logs_usage(caplog):
    generator = GeminiTextGenerator(api_key="dummy", model_name="test-model")
    generator.label = "write_dialogue"
    generator.policy = RequestPolicy(min_interval=0, base_wait=0)
    response = SimpleNamespace(
        text='{"value": "はい"}',
        candidates=[],
        usage_metadata=SimpleNamespace(prompt_token_count=1234, candidates_token_count=56, thoughts_token_count=789),
    )
    call, state = _flaky(1, _quota_error("GenerateContentInputTokensPerModelPerMinute", delay="0s"))

    def generate_content(**kwargs):
        call()
        return response

    generator.client = SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
    with caplog.at_level(logging.INFO, logger="core.genai.usage"):
        assert generator.generate_structured("質問", _Answer).value == "はい"
    assert state["calls"] == 2
    text = caplog.text
    assert "kind=tpm" in text and "task=write_dialogue" in text
    assert "input_tokens=1234 output_tokens=56 thinking_tokens=789" in text
