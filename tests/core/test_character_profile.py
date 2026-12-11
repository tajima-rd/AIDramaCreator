# tests/core/test_character_profile.py
"""人物設定の文章(core.prompt.character_profile)。サンプルの作品の人物から作る。生成AIは呼ばない。"""

from pathlib import Path

from core.infra.io.model_definition_reader import read_model_definition
from core.prompt.character_profile import character_profile

SAMPLE_DRAMA_DIR = Path(__file__).resolve().parents[2] / "apps" / "sample_data" / "令和但馬道中膝栗毛" / "drama"


def test_profile_has_attributes_speech_style_biography_and_own_relationships():
    model = read_model_definition(SAMPLE_DRAMA_DIR)
    kiichi = next(c for c in model.characters if c.name == "加藤 喜一")
    profile = character_profile(kiichi)
    for expected in (
        "# 加藤 喜一（かとう きいち）",
        "* 年齢: 27歳",
        "## 職業とキャリア",
        "* **現在の職業**: システムエンジニア",
        "【喜一の小学校時代】",
        "父親：加藤 誠一（かとう せいいち）",
        "旅の相棒（後に）：水野 弥千代（みずの やちよ）（呼び方: キミ、口調: タメ口）",
        "## 話し方",
        "* 一人称: オレ",
        "* 語尾(推測): 「〜だろう。」「〜かもしれない。」",
    ):
        assert expected in profile
