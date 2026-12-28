# core/prompt/ai_build/speech_share.py
"""
シーンの話す割合(Scene.speech_shares。docs/architecture.md 10節)を、生成AIへの指示に使う形にする。Script・Scenesの工程が使う。

- 割合は台詞の文字数の割合。指定の無い配役は「おまかせ」(残りの割合の中で生成AIが配分する)
- 0%の配役は、そのシーンに登場しない(話させず、その場にいる人物としても書かせない。ほかの人物が話題に出すのはよい)
- 話せる人物が1人だけなら、指定にかかわらず100%(作品の配役が1人だけのときは、0%の指定も効かない)
- 全員に指定があって合計が100%でない(配役を消した後等)ときは、比を保って100%に直す
画面のspeech_share.jsも同じ決まりで見せる。
"""

from typing import Optional

from core.model.drama import Cast, Dramaturgy, Scene


def absent_casts(dramaturgy: Dramaturgy, scene: Scene) -> list[Cast]:
    """シーンに登場しない(0%の)配役。"""
    if len(dramaturgy.casts) == 1:
        return []
    zero = {share.cast.id for share in scene.speech_shares if share.percent == 0}
    return [cast for cast in dramaturgy.casts if cast.id in zero]


def absent_names(dramaturgy: Dramaturgy, scene: Scene) -> list[str]:
    return [cast.character.name for cast in absent_casts(dramaturgy, scene)]


def speaking_casts(dramaturgy: Dramaturgy, scene: Scene) -> list[tuple[Cast, Optional[int]]]:
    """シーンで話せる配役と、その割合(%。おまかせならNone)。"""
    absent = {cast.id for cast in absent_casts(dramaturgy, scene)}
    casts = [cast for cast in dramaturgy.casts if cast.id not in absent]
    if len(casts) == 1:
        return [(casts[0], 100)]
    percents = {share.cast.id: share.percent for share in scene.speech_shares}
    shares = [(cast, percents.get(cast.id)) for cast in casts]
    given = [percent for _, percent in shares if percent is not None]
    total = sum(given)
    if shares and len(given) == len(shares) and total != 100:
        return [(cast, round((percent or 0) * 100 / total)) for cast, percent in shares]
    return shares


def share_lines(shares: list[tuple[Cast, Optional[int]]], target_chars: int) -> list[str]:
    """話す割合の目安の文。割合の指定が1つも無ければ空。"""
    given = [percent for _, percent in shares if percent is not None]
    if not given:
        return []
    rest = 100 - sum(given)
    lines = []
    for cast, percent in shares:
        if percent is not None:
            text = f"{percent}%(約{round(target_chars * percent / 100)}字)"
        elif rest > 0:
            text = f"おまかせ(おまかせの人物を合わせて、残りの{rest}%の中)"
        else:
            text = "指定なし(残りの割合が無いので、利用者が求めたときのほかは話させない)"
        lines.append(f"* {cast.character.name}: {text}")
    return lines
