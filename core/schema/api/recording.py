# core/schema/api/recording.py
"""
音声の生成(core.service.api.recording。Dramaturgy EditorのRecordingタブ)のDTO。音声はシーンごとに1つのmp3で、
<プロジェクト>/recordings/<作品のid>/<言語>/<シーンのid>.mp3に置く。読み込む作品は編集用の下書き(draft_id)のもの。
"""

from typing import Literal, Optional

from pydantic import BaseModel

from core.schema.formats.recording_setting import RecordingSetting


class RecordingLanguageInfo(BaseModel):
    code: str  # 言語のコード(例: ja)
    source: Literal["text", "translation"]  # 読み上げる原稿の項目(音声にする文・その言語の訳文)


class RecordingSceneInfo(BaseModel):
    scene_id: str
    act_number: int  # 幕の番号(1から)
    scene_number: int  # 幕の中のシーンの番号(1から)
    title: Optional[str] = None
    line_count: int  # 台詞の数
    problems: list[str] = []  # 音声を作るのに足りないもの(空なら作れる)
    notices: list[str] = []  # 作れるが確かめるとよいこと(読む言語の声が無く、既定の声で読む演者)
    readings: list[str] = []  # 音声合成に渡す文で、用語辞書の読みに置き換える語(「表記→読み」)
    recorded: bool  # 音声があるか
    recorded_at: Optional[str] = None
    size: Optional[int] = None  # 音声のファイルの大きさ(バイト)
    download_name: str  # ダウンロードするときの名前(scene-01-題.mp3。番号は作品を通した並び)


class RecordingListResult(BaseModel):
    languages: list[RecordingLanguageInfo]  # 作品で作れる言語
    language: Optional[str] = None  # 一覧の言語(作れる言語が無ければNone)
    scenes: list[RecordingSceneInfo]
    recorded_total: int = 0  # 作品の音声の数(すべての言語。Reset Recordingsで消える数)


class RecordingCreateRequest(BaseModel):
    draft_id: str  # 原稿を読む編集用の下書き
    dramaturgy_id: str
    scene_id: str
    language: str


class CastVoiceProfileInfo(BaseModel):
    cast_id: str
    name: str  # 人物の名前(画面の表示用)
    profile: str = ""


class RecordingSettingInfo(BaseModel):
    """音声の共通設定。castsは作品の今の配役すべて(声の基準が無ければ空文字)。"""

    common: str = ""
    casts: list[CastVoiceProfileInfo] = []


class RecordingSettingSuggestRequest(BaseModel):
    draft_id: str  # 配役・人物を読む編集用の下書き
    current: RecordingSetting = RecordingSetting()  # 画面の今の入力(未保存でもよい。提案に活かす)


class RecordingSettingSuggestResult(BaseModel):
    setting: RecordingSettingInfo  # 提案(保存はしていない)
    warnings: list[str] = []


class RecordingResetResult(BaseModel):
    deleted: int  # 消した音声の数(すべての言語)
