# core/schema/formats/recording_setting.py
"""
音声の共通設定(<プロジェクト>/recordings/<作品のid>.yaml。docs/architecture.md 8節)。

作品のすべてのシーン・台詞の音声合成に、同じ文で渡す指示と、声の自由度。シーンごとに声の調子が変わらないようにするためのもので、
無くてもよい(無ければ台詞ごとの演出だけで音声にする)。作品モデルではなく音声を作るときの設定なので、DB・作品の版には入れない。
"""

from typing import Literal

from pydantic import BaseModel, Field

# 声の自由度(音声合成のtemperature)。値との対応はcore.service.process.production.scene_recorder
RecordingFreedom = Literal["lowest", "low", "standard", "high"]


class CastVoiceProfile(BaseModel):
    cast_id: str
    profile: str = ""  # その配役の声の基準(英語。年齢感・声の質・話しぶり・訛り・速さ)


class RecordingSetting(BaseModel):
    freedom: RecordingFreedom = "standard"
    common: str = ""  # すべての配役に共通の指示(英語)
    casts: list[CastVoiceProfile] = Field(default_factory=list)
