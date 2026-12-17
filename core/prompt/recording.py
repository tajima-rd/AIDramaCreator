# core/prompt/recording.py
"""
音声の生成(Dramaturgy EditorのRecordingタブ)で、演出付きの台詞(Dialogue)1つを音声合成に渡す指示。
構成(AUDIO PROFILE・THE SCENE・DIRECTOR'S NOTES・TRANSCRIPT)は、削除した旧来の音声の生成(2026-12-12まで)から引き継いだもの。
生成AIは呼ばない。

- 見出しに番号を付けない素のMarkdownにし、「TRANSCRIPTだけを、その言語で読む」と明記する。
- **利用者が書いた設定(人物の名前・演じ方・話す速さ・訛り・場所・状況)は渡さない**(どの言語でも)。渡すと、音声合成がそれを
  読み上げたり、それを元に台本に無い台詞を作って話したりした(2026-10-06の実験。日本語専用の声に日本語の設定と英語の台本を渡すと
  設定を読んで台本を日本語に訳し戻し、日本語の台本でも設定から作った前置きを話した。渡さなければ台本どおりに読んだ。docs/known_issues.md)。
  渡すのは、Directionの工程の英語の演出(話し方・速さ・強弱・感情)とト書き、声の性別と、音声の共通設定(下)だけ。
- **音声の共通設定**(作品ごと。無くてもよい。core.schema.formats.recording_setting)は、すべての台詞に同じ文でAUDIO PROFILEに入れ、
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


def speech_prompt(
    cast: Cast, dialogue: Dialogue, text: str, language: str, profile: str = "", common: str = ""
) -> str:
    """台詞1つの音声合成の指示。textは読み上げる文(音声にする文か訳文。感情タグを含む)。languageは読む言語の名前
    (例: 한국어 (ko))。profile(その配役の声の基準)・common(全員に共通の指示)は音声の共通設定(空なら演出だけで読ませる)。"""
    direction = dialogue.direction
    gender = VOICE_GENDERS.get(cast.voice_gender.value) if cast.voice_gender else None
    parts = ["# AUDIO PROFILE", f"A {gender} voice." if gender else "A natural speaking voice."]
    parts += [p for p in (profile, common) if p]
    if dialogue.action:
        parts += ["", "# THE SCENE", dialogue.action]
    notes = [
        "Keep the voice, age, accent, energy and base tone of the AUDIO PROFILE the same in every line. "
        "The notes below only shade this line; where they differ, the AUDIO PROFILE wins."
        if profile or common
        else None,
        f"Style: {direction.style}" if direction.style else None,
        f"Dynamics: {direction.dynamics}" if direction.dynamics else None,
        f"Emotion: {direction.emotion}" if direction.emotion else None,
        f"Pace: {direction.pace}" if direction.pace else None,
        f"Language: {language}. Read ONLY the text under TRANSCRIPT aloud, exactly as written, in this language. "
        "Do not read the profile, these notes or the headings.",
    ]
    parts += ["", "# DIRECTOR'S NOTES", *[n for n in notes if n]]
    parts += ["", "# TRANSCRIPT", text]
    return "\n".join(parts)
