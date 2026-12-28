# core/prompt/recording.py
"""
音声の生成(Dramaturgy EditorのRecordingタブ)で、演出付きの台詞(Dialogue)1つを音声合成に渡す、読み方の指示(style)。
読み上げる文(感情タグ入りの台詞か訳文)は指示と分けて渡す(SpeechGenerator.synthesizeのstyle)。生成AIは呼ばない。

- **指示を読み上げる文に混ぜない**(2026-12-28)。見出し(AUDIO PROFILE・DIRECTOR'S NOTES・TRANSCRIPT)付きの1つの文で送っていたところ、
  gemini-3.8-flash-ttsが、指示が長いほど台詞を2〜3回繰り返して読んだ(1行の音声が2〜5倍の長さ)。Geminiのspeech_metadataに分けると、
  同じ指示でも1回だけ読んだ。
- **利用者が書いた設定(人物の名前・演じ方・話す速さ・訛り・場所・状況)は渡さない**(どの言語でも)。渡すと、音声合成がそれを
  読み上げたり、それを元に台本に無い台詞を作って話したりした(2026-10-06の実験。日本語専用の声に日本語の設定と英語の台本を渡すと
  設定を読んで台本を日本語に訳し戻し、日本語の台本でも設定から作った前置きを話した。渡さなければ台本どおりに読んだ)。
  渡すのは、声の性別、音声の共通設定(下)、Directionの工程の英語の感情と速さ、読む言語だけ。
- 台詞ごとには、その台詞だけの陰影(感情・速さ・読み上げる文の感情タグ)を渡す。ト書き・話し方・強弱は作品モデルに無い
  (台詞ごとにトーンが変わり、台本に無い台詞を作る誘因になった。2026-12-28ユーザー決定)。
- **音声の共通設定**(作品ごと。無くてもよい。core.schema.formats.recording_setting)は、すべての台詞に同じ文で入れ、
  台詞ごとの演出より優先させる(演出は台詞ごとに書かれるので、それだけではシーンごとに声の調子が変わった。2026-12-16ユーザー)。
  読み上げられないよう英語だけにする(非英語の文字はcheck_englishが断る)。
"""

import unicodedata
from collections.abc import Iterable

from core.model.drama import Cast
from core.model.drama.script_element import Dialogue

VOICE_GENDERS = {"male": "male", "female": "female", "neutral": "gender-neutral"}


def check_english(texts: Iterable[str]) -> None:
    """音声の共通設定の指示に英語(ラテン文字)でない文字があればValueError(音声合成が設定を読み上げることがある)。"""
    for text in texts:
        found = next((c for c in text if c.isalpha() and not unicodedata.name(c, "").startswith("LATIN")), None)
        if found:
            raise ValueError(
                f"音声の共通設定は英語で書いてください(「{found}」があります)。英語でないと、音声合成が設定を読み上げることがあります。"
                "日本語で書いたまま「自動設定」を押すと、内容を活かして英語に直します。"
            )


def speech_style(cast: Cast, dialogue: Dialogue, language: str, profile: str = "", common: str = "") -> str:
    """台詞1つの読み方の指示(読み上げない)。languageは読む言語の名前(例: 한국어 (ko))。profile(その配役の声の基準)・
    common(全員に共通の指示)は音声の共通設定(空なら演出だけで読ませる)。"""
    direction = dialogue.direction
    gender = VOICE_GENDERS.get(cast.voice_gender.value) if cast.voice_gender else None
    parts = [f"A {gender} voice." if gender else "A natural speaking voice.", *(p for p in (profile, common) if p)]
    if profile or common:
        parts.append(
            "Keep this voice, age, accent, energy and base tone the same in every line; "
            "the emotion and pace below only shade this line."
        )
    if direction.emotion:
        parts.append(f"Emotion: {direction.emotion.strip().rstrip('.')}.")
    if direction.pace:
        parts.append(f"Pace: {direction.pace.strip().rstrip('.')}.")
    parts.append(f"Language: {language}.")
    return "Style: " + " ".join(parts)
