# core/genai/gemini/generator.py
"""
Google Geminiによる文章生成・音声合成・埋め込み(genai.generatorの抽象の具象)。
"""

import json
import re
import time
from collections.abc import Callable
from typing import Any, Optional, Union

import requests
from google import genai
from google.genai import errors, types

from ..audio_converter import is_wav, pcm_to_wav
from ..generator import (
    Attachment,
    EmbeddingConfig,
    EmbeddingGenerator,
    EmbeddingPurpose,
    Message,
    OutputTruncatedError,
    PromptInput,
    SpeechConfig,
    SpeechGenerator,
    StructuredT,
    TextConfig,
    TextGenerator,
    VoiceInfo,
    instruction_text,
    parse_structured,
    to_messages,
)
from ..prompt import Prompt
from ..rate_limit import RateLimitError, TransientError, call_with_policy, log_usage

PROVIDER = "Gemini"

DEFAULT_TEXT_MODEL = "gemma-4-31b-it"
DEFAULT_SPEECH_MODEL = "gemini-3.8-flash-lite-tts"
DEFAULT_EMBEDDING_MODEL = "gemini-embedding-2"


def _quota_kind(details: Any) -> str:
    """429の詳細(QuotaFailureのquotaId・quotaMetric)から、上限の種類。"""
    text = json.dumps(details, ensure_ascii=False) if not isinstance(details, str) else details
    ids = " ".join(re.findall(r'"(?:quotaId|quotaMetric)":\s*"([^"]+)"', text)) or text
    if re.search(r"PerDay|per_day|PerProjectPerDay", ids):
        return "rpd"
    if re.search(r"[Tt]oken", ids):
        return "tpm"
    if re.search(r"[Rr]equest", ids):
        return "rpm"
    return "unknown"


def _retry_delay(details: Any) -> Optional[float]:
    text = json.dumps(details, ensure_ascii=False) if not isinstance(details, str) else details
    match = re.search(r'"retryDelay":\s*"([\d.]+)s"', text)
    return float(match.group(1)) if match else None


def classify_error(exc: Exception) -> Optional[Exception]:
    """Geminiの例外を、上限(RateLimitError)・一時的な失敗(TransientError)に直す。どちらでもなければNone。"""
    if not isinstance(exc, errors.APIError):
        return None
    if exc.code == 429:
        kind = _quota_kind(exc.details)
        return RateLimitError(kind, None if kind == "rpd" else _retry_delay(exc.details), str(exc.status or ""))  # type: ignore[arg-type]
    if exc.code in (500, 503, 504):
        return TransientError(f"{exc.code} {exc.status}", _retry_delay(exc.details))
    return None


Usage = tuple[Optional[int], Optional[int], Optional[int]]


def _usage(response: Any) -> Usage:
    """(入力, 返事の本文, 推論)のトークン数。推論(thoughts)も出力の上限(max_output_tokens)に数えられる。"""
    meta = getattr(response, "usage_metadata", None)
    if meta is None:
        return None, None, None
    return (
        getattr(meta, "prompt_token_count", None),
        getattr(meta, "candidates_token_count", None),
        getattr(meta, "thoughts_token_count", None),
    )


def _send[T](generator: Any, call: Callable[[], T], usage_of: Callable[[T], Usage]) -> T:
    """最小間隔を空けて送り、上限なら待って送り直す。送った量を記録する。"""
    started = time.monotonic()
    result = call_with_policy((PROVIDER, generator.model_name), call, classify_error, generator.policy, generator.label)
    input_tokens, output_tokens, thinking_tokens = usage_of(result)
    log_usage(
        PROVIDER, generator.model_name, generator.label, input_tokens, output_tokens, time.monotonic() - started, thinking_tokens
    )
    return result
# 声の一覧(2026-10-02に、言語ごとの声を含めて約2,000件をページに分けて返すことを確かめた)
VOICES_URL = "https://generativelanguage.googleapis.com/v1beta/voices"
_VOICES_PAGE_SIZE = 1000

# 埋め込む文章の役割 → GeminiのtaskType
EMBEDDING_TASK_TYPES = {"document": "RETRIEVAL_DOCUMENT", "query": "RETRIEVAL_QUERY"}


def _client(api_key: str) -> genai.Client:
    """APIの版はv1betaにする。google-genai 3.xの既定はv1で、プレビューのモデル(gemini-embedding-2-preview等)が404になり、
    音声合成のspeech_metadata・speech_configも「Unknown name」で断られた(2026-12-28、2.8.0→3.12.0。2.8.0の既定はv1beta)。"""
    return genai.Client(api_key=api_key, http_options=types.HttpOptions(api_version="v1beta"))


def build_contents(messages: list[Message]) -> list[types.Content]:
    """メッセージ列をGeminiの会話(ロールはuser/model)にする。添付はテキストの前に置く。"""
    return [
        types.Content(
            role="model" if m.role == "assistant" else "user",
            parts=[
                *(types.Part.from_bytes(data=a.data, mime_type=a.mime_type) for a in m.attachments),
                types.Part.from_text(text=m.text),
            ],
        )
        for m in messages
    ]


def build_speech_contents(text: Union[str, Prompt], style: Optional[str] = None) -> list[types.Content]:
    """音声合成の要求。読み上げる文は「## Transcript:」の下に置き、読み方の指示(style)は本文と別のspeech_metadataで渡す
    (Google AI Studioの音声合成の見本の形。2026-12-28、gemini-3.8-flash-ttsで確かめた: 指示を本文に書くと、指示が長いほど
    台詞を2〜3回繰り返して読んだ。speech_metadataに分けると、同じ指示でも1回だけ読んだ)。"""
    transcript = text.to_text() if isinstance(text, Prompt) else text
    part = types.Part(
        text="## Transcript:\n" + transcript,
        speech_metadata=types.SpeechMetadata(style=style) if style else None,
    )
    return [types.Content(role="user", parts=[part])]


def schema_in_prompt(model_name: str) -> bool:
    """構造化出力で、形(JSON Schema)をresponse_schemaで縛らずに指示の文で伝えるモデルか。

    Gemini APIのGemmaは、response_schemaで出力を縛ると、文の途中から同じ語を繰り返して出力の上限まで止まらないことがある
    (2026-10-02、gemma-4-31b-itで企画書の応答の型を渡して確認。JSONで返すことだけを指定し、形を指示の文に書くと約1分で正しく返った)。
    """
    return model_name.lower().startswith("gemma")


def schema_instruction(schema: type[StructuredT]) -> str:
    """応答の形を指示の文で伝えるときの節。"""
    return (
        "# 出力の形\n次のJSON Schemaに合うJSONだけを返す(前後に説明やコードの囲みを付けない)。\n"
        + json.dumps(schema.model_json_schema(), ensure_ascii=False)
    )


class GeminiTextGenerator(TextGenerator):
    def __init__(self, api_key: str, model_name: str = DEFAULT_TEXT_MODEL, config: Optional[TextConfig] = None):
        super().__init__(model_name, config)
        self.client = _client(api_key)

    def accepts_attachment(self, mime_type: str) -> bool:
        # GeminiはPDF・画像・テキストを直接読める(Word・Excelは読めない)
        return mime_type == "application/pdf" or mime_type.startswith(("image/", "text/"))

    def build_config(
        self,
        system_instruction: Optional[Union[str, Prompt]],
        schema: Optional[type[StructuredT]] = None,
    ) -> types.GenerateContentConfig:
        c = self.config
        instruction = instruction_text(system_instruction)
        in_prompt = schema is not None and schema_in_prompt(self.model_name)
        if in_prompt:
            instruction = "\n\n".join(part for part in (instruction, schema_instruction(schema)) if part)
        return types.GenerateContentConfig(
            temperature=c.temperature,
            top_p=c.top_p,
            top_k=c.top_k,
            max_output_tokens=c.max_output_tokens,
            thinking_config=(
                types.ThinkingConfig(thinking_level=c.thinking_level.value)
                if c.thinking_level is not None else None
            ),
            tools=[types.Tool(url_context=types.UrlContext())] if c.use_url_context else None,
            system_instruction=instruction,
            response_mime_type="application/json" if schema is not None else None,
            response_schema=None if in_prompt else schema,
            # Pythonの関数をツールとして渡さないため、自動の関数呼び出しは使わない
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )

    def generate(
        self,
        prompt: PromptInput,
        *,
        system_instruction: Optional[Union[str, Prompt]] = None,
        attachments: Optional[list[Attachment]] = None,
    ) -> str:
        contents = build_contents(to_messages(prompt, attachments))
        config = self.build_config(system_instruction)

        def call() -> tuple[str, Any]:
            texts, last = [], None
            for chunk in self.client.models.generate_content_stream(model=self.model_name, contents=contents, config=config):
                last = chunk
                if chunk.text:
                    texts.append(chunk.text)
            return "".join(texts).strip(), last

        text, _ = _send(self, call, lambda result: _usage(result[1]))
        return text

    def generate_structured(
        self,
        prompt: PromptInput,
        schema: type[StructuredT],
        *,
        system_instruction: Optional[Union[str, Prompt]] = None,
        attachments: Optional[list[Attachment]] = None,
    ) -> StructuredT:
        contents = build_contents(to_messages(prompt, attachments))
        config = self.build_config(system_instruction, schema)
        response = _send(
            self,
            lambda: self.client.models.generate_content(model=self.model_name, contents=contents, config=config),
            _usage,
        )
        candidates = getattr(response, "candidates", None) or []
        if candidates and candidates[0].finish_reason == types.FinishReason.MAX_TOKENS:
            raise OutputTruncatedError(
                "生成AIの出力が長さの上限に達して途中で切れました。送り直すと通ることがあります。"
            )
        return parse_structured(response.text or "", schema)


class GeminiSpeechGenerator(SpeechGenerator):
    def __init__(self, api_key: str, model_name: str = DEFAULT_SPEECH_MODEL, config: Optional[SpeechConfig] = None):
        super().__init__(model_name, config)
        self.client = _client(api_key)
        self._api_key = api_key

    def list_voices(self, language_code: Optional[str] = None) -> list[VoiceInfo]:
        """GET /v1beta/voices(ページを辿ってすべて)。language_codeを渡すと、その言語の声だけ。"""
        voices: list[VoiceInfo] = []
        token: Optional[str] = None
        while True:
            params: dict[str, object] = {"page_size": _VOICES_PAGE_SIZE}
            if language_code:
                params["language_code"] = language_code
            if token:
                params["page_token"] = token
            response = requests.get(
                VOICES_URL, headers={"x-goog-api-key": self._api_key}, params=params, timeout=60
            )
            response.raise_for_status()
            body = response.json()
            voices.extend(
                VoiceInfo(
                    item["id"],
                    item.get("display_name"),
                    item.get("language_code"),
                    item.get("gender"),
                    item.get("pitch"),
                    item.get("accent"),
                    item.get("persona"),
                    item.get("context"),
                    item.get("description"),
                )
                for item in body.get("voices", [])
                if item.get("id")
            )
            token = body.get("next_page_token") or body.get("nextPageToken")
            if not token:
                return voices

    def build_config(self, voice: str) -> types.GenerateContentConfig:
        return types.GenerateContentConfig(
            temperature=self.config.temperature,
            response_modalities=["audio"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
                )
            ),
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )

    def synthesize(self, text: Union[str, Prompt], voice: str, style: Optional[str] = None) -> bytes:
        # 音声はストリームで分割されて届くため、PCMをつないでから1つのWAVにする。
        contents = build_speech_contents(text, style)
        config = self.build_config(voice)

        def call() -> tuple[bytes, Optional[str], Any]:
            data = bytearray()
            mime_type, last = None, None
            for chunk in self.client.models.generate_content_stream(model=self.model_name, contents=contents, config=config):
                last = chunk
                if not chunk.parts:
                    continue
                inline = chunk.parts[0].inline_data
                if inline and inline.data:
                    data.extend(inline.data)
                    mime_type = inline.mime_type
            return bytes(data), mime_type, last

        data, mime_type, _ = _send(self, call, lambda result: _usage(result[2]))
        if mime_type is None:
            raise ValueError("生成AIから音声データが返されませんでした。")
        return bytes(data) if is_wav(mime_type) else pcm_to_wav(bytes(data), mime_type)


class GeminiEmbeddingGenerator(EmbeddingGenerator):
    batch_size = 100  # batchEmbedContentsの1回あたりの上限

    def __init__(self, api_key: str, model_name: str = DEFAULT_EMBEDDING_MODEL, config: Optional[EmbeddingConfig] = None):
        super().__init__(model_name, config)
        self.client = _client(api_key)

    def build_config(self, purpose: EmbeddingPurpose) -> types.EmbedContentConfig:
        return types.EmbedContentConfig(
            task_type=EMBEDDING_TASK_TYPES[purpose],
            output_dimensionality=self.config.dimensions,
        )

    def _embed(self, texts: list[str], purpose: EmbeddingPurpose) -> list[list[float]]:
        # 文字列の一覧をそのまま渡すと、1つの内容の複数の部分として1つの埋め込みにまとめるモデルがある
        # (gemini-embedding-2等のマルチモーダルの埋め込み。「埋め込みの数が文章の数と合いません」になった)。
        # 文章ごとにContentを分けて渡す
        contents = [types.Content(parts=[types.Part(text=t)]) for t in texts]
        config = self.build_config(purpose)
        response = _send(
            self,
            lambda: self.client.models.embed_content(model=self.model_name, contents=contents, config=config),
            lambda _: (None, None, None),
        )
        return [list(e.values or []) for e in response.embeddings or []]

    def embed_texts(self, texts: list[str], purpose: EmbeddingPurpose) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), self.batch_size):
            batch = texts[start : start + self.batch_size]
            embeddings = self._embed(batch, purpose)
            if len(embeddings) != len(batch):
                # Contentを分けてもまとめて1つにするモデルでは、1件ずつ埋め込む
                embeddings = [e for text in batch for e in self._embed([text], purpose)]
            vectors += embeddings
        return vectors
