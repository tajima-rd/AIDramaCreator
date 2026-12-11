# core/prompt/character_profile.py
"""
人物設定の文章: 人物(Character)を、生成AIに渡すMarkdownにする。AI Editorの各工程・企画書の登場人物の取り込み・訳文等が共通に使う
(当初は制作の流れの台詞の生成のプロンプトにあった。2026-12-12に制作の流れ(main.py)を削除したので、ここへ移した)。
"""

from core.model.drama import Character, SentenceEndingKind

# 語尾の種類の、人物設定の文章での呼び名
ENDING_KIND_NAMES = {
    SentenceEndingKind.NORMAL: "通常",
    SentenceEndingKind.CONJECTURE: "推測",
    SentenceEndingKind.QUESTION: "疑問",
    SentenceEndingKind.NEGATION: "否定",
    SentenceEndingKind.COMMAND: "命令",
    SentenceEndingKind.REQUEST: "依頼",
    SentenceEndingKind.EXCLAMATION: "感嘆",
}


def character_profile(character: Character) -> str:
    """
    人物(Character)を、生成AIに渡す人物設定の文章(Markdown)にする。
    人物関係は、この人物から見たもの(source)だけを書く(相手から見た関係は、相手の人物設定に書かれる)。
    """
    lines = [f"# {character.name}" + (f"（{character.reading}）" if character.reading else "")]
    lines += [
        f"* {label}: {value}"
        for label, value in (
            ("性別", character.gender),
            ("年齢", character.age),
        )
        if value
    ]
    speech = character.speech_style
    if speech.first_person or speech.tone or speech.endings or speech.description:
        lines += ["", "## 話し方"]
        lines += [
            f"* {label}: {value}"
            for label, value in (("一人称", speech.first_person), ("口調", speech.tone))
            if value
        ]
        for ending in speech.endings:
            examples = "".join(f"「{example}」" for example in ending.examples)
            lines.append(f"* 語尾({ENDING_KIND_NAMES[ending.kind]}): {examples}")
            if ending.description:
                lines.append(f"  {ending.description}")
        if speech.description:
            lines.append(speech.description)
    for characteristic in character.characteristics:
        lines += ["", f"## {characteristic.item}"]
        if characteristic.definition:
            lines.append(f"（{characteristic.item}とは: {characteristic.definition}）")
        if characteristic.description:
            lines.append(characteristic.description)
        for feature in characteristic.features:
            head = f"* **{feature.item}**" + (
                f"（{feature.definition}）" if feature.definition else ""
            )
            lines.append(f"{head}: {feature.value}" if feature.value else head)
            if feature.description:
                lines.append(f"  {feature.description}")
    if character.biographies:
        lines += ["", "## 経歴"]
        for biography in character.biographies:
            period = biography.period.label if biography.period.label else ""
            lines.append(f"* 【{period}】{biography.episode}")
    own = [r for r in character.relationships if r.source is character]
    if own:
        lines += ["", "## 人物関係"]
        for relationship in own:
            target = relationship.target
            name = target.name + (f"（{target.reading}）" if target.reading else "")
            period = (
                f"【{relationship.period.label}】"
                if relationship.period and relationship.period.label
                else ""
            )
            ways = [
                f"{label}: {value}"
                for label, value in (
                    ("呼び方", relationship.form_of_address),
                    ("口調", relationship.tone),
                )
                if value
            ]
            address = f"（{'、'.join(ways)}）" if ways else ""
            lines.append(f"* {period}{relationship.label}：{name}{address}")
            if relationship.description:
                lines.append(f"  {relationship.description}")
    return "\n".join(lines)
