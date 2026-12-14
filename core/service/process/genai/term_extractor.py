# core/service/process/genai/term_extractor.py
"""
台本からの用語の収集(Term EditorのCollect from Script。docs/architecture.md 13節)。

**1回に読むのは1シーン**(シーンの題と「人物: 台詞」)。作業補助の生成AIに、固有名詞と思われる言葉を種類・読み・短い説明つきで挙げさせる。
作品全体は画面がシーンを1つずつ順に頼んで集める(進み具合を見せ、止められるように。シーンが1000を超えても1回の依頼が長くならない)。
用語辞書は変えない(候補から利用者がApply・Apply Allで選んだものを、画面が見出しとして保存する)。

- 読むのは編集用の下書き(draft_idがあれば。Dramaturgy Editorでまだ確定していない台詞も拾う)か、確定した作品モデル
- 台本に無い言葉(生成AIの作り事)と、用語辞書にその言語の表記で載っている言葉は候補から外す(載っている言葉は名前を返す)
- 読みの書き方は台本の言語で決める(日本語=かな、中国語=ピンイン(広東語=粤拼)、韓国語=ハングル、ほか=発音の綴り)
- 出力が上限で切れたら(2026-12-14: 約2万字を1回で送ると、出力の上限8192トークンを推論が使い切った)、台詞を半分に分けて送り直す
"""

from typing import Optional

from core.genai import Message, OutputTruncatedError, TextConfig, TextGenerator
from core.model.drama.term import ReadingScheme, TermKind
from core.project.project import Project
from core.prompt import term_extraction as prompts
from core.prompt.ai_build.direction import ordered_lines
from core.prompt.scene_translation import language_name
from core.service.process.edit import drama_draft_editor, term_editor
from core.service.process.genai.generator_builder import build_task_text_generator

MAX_OUTPUT_TOKENS = 8192


class TermCandidate:
    """用語の候補1つ。scenesは出てくるシーン(例: 1-2 リフト乗り場)、occurrencesは台本に出てくる回数。"""

    def __init__(
        self, text: str, kind: TermKind, reading: str, scheme: ReadingScheme, description: str, scenes: list[str], occurrences: int
    ):
        self.text: str = text
        self.kind: TermKind = kind
        self.reading: str = reading
        self.scheme: ReadingScheme = scheme
        self.description: str = description
        self.scenes: list[str] = scenes
        self.occurrences: int = occurrences


class ExtractionOutcome:
    def __init__(self, language: str, candidates: list[TermCandidate], registered: list[str], warnings: list[str]):
        self.language: str = language  # 台本の言語(候補の表記の言語)
        self.candidates: list[TermCandidate] = candidates
        self.registered: list[str] = registered  # 用語辞書に載っていたので外した言葉
        self.warnings: list[str] = warnings


def reading_scheme(language: str) -> ReadingScheme:
    """台本の言語の読みの書き方。"""
    if language == "ja":
        return ReadingScheme.KANA
    if language in ("zh-HK", "yue") or language.startswith("yue-"):
        return ReadingScheme.JYUTPING
    if language == "zh" or language.startswith("zh-"):
        return ReadingScheme.PINYIN
    if language == "ko" or language.startswith("ko-"):
        return ReadingScheme.HANGUL
    return ReadingScheme.RESPELLING


def _scene_lines(act, scene) -> tuple[str, list[str]]:
    """シーンの見出し(例: 1-2 リフト乗り場)と、送る台本の行(シーンの題と「人物: 台詞」)。"""
    label = f"{act.order + 1}-{scene.order + 1}" + (f" {scene.title}" if scene.title else "")
    return label, [f"## シーン {label}"] + [f"{line.cast.character.name}: {line.text}" for line in ordered_lines(scene)]


def _kind(value: str) -> TermKind:
    try:
        return TermKind((value or "").strip().lower())
    except ValueError:
        return TermKind.OTHER


def _ask(generator: TextGenerator, title: str, language: str, lines: list[str]) -> list[prompts.TermCandidateDraft]:
    """シーンの台本(先頭はシーンの見出し)を送って候補を受け取る。出力が上限で切れたら、台詞を半分ずつに分けて送り直す
    (どちらにも見出しを付ける)。"""
    try:
        reply = generator.generate_structured(
            [Message(role="user", text=prompts.extraction_context(title, language, lines))],
            prompts.TermExtractionReply,
            system_instruction=prompts.extraction_prompt(),
        )
        return reply.terms
    except OutputTruncatedError as exc:
        heading, body = lines[:1], lines[1:]
        if len(body) <= 1:
            raise ValueError(
                "生成AIの出力が長さの上限に達して途中で切れました(台詞を1行ずつに分けても切れました)。"
                "作業補助の生成AIの設定(Project > Preferences)を確かめてください。"
            ) from exc
        half = len(body) // 2
        return _ask(generator, title, language, heading + body[:half]) + _ask(generator, title, language, heading + body[half:])


def extract_terms(project: Project, dramaturgy_id: str, scene_id: str, draft_id: Optional[str] = None) -> ExtractionOutcome:
    """作品の1つのシーンの台本から用語の候補を集める。作品・シーンが無い・台本の言語が無い・台詞が無ければValueError。
    生成AIの失敗はその例外のまま。"""
    db_path = project.layout.project_db_path
    model = drama_draft_editor.load_draft_model(db_path, draft_id) if draft_id else drama_draft_editor.load_model(db_path)
    dramaturgy = next((d for d in model.dramaturgies if d.id == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError(f"作品が見つかりません: {dramaturgy_id}")
    language = dramaturgy.input_language
    if not language:
        raise ValueError("作品の制作の言語(Input Language)を、Dramaturgy EditorのPropertiesタブで設定してください。")
    found_scene = next(((a, s) for a in dramaturgy.acts for s in a.scenes if s.id == scene_id), None)
    if found_scene is None:
        raise ValueError(f"シーンが見つかりません: {scene_id}")
    label, lines = _scene_lines(*found_scene)
    if len(lines) <= 1:
        raise ValueError(f"シーン{label}には台詞がありません。")

    # 同じ言葉を繰り返し並べ続けて上限に達しないよう、温度を下げる
    generator = build_task_text_generator(
        project, prompts.TASK, TextConfig(temperature=0.2, max_output_tokens=MAX_OUTPUT_TOKENS)
    )
    drafts: dict[str, prompts.TermCandidateDraft] = {}
    for item in _ask(generator, dramaturgy.title, language_name(language), lines):
        text = (item.text or "").strip()
        if text and text not in drafts:
            drafts[text] = item

    registered_texts = {
        f.text.strip() for term in term_editor.list_terms(db_path) for f in term.forms if f.language == language
    }
    scheme = reading_scheme(language)
    candidates: list[TermCandidate] = []
    registered: list[str] = []
    missing: list[str] = []
    for text, item in drafts.items():
        if text in registered_texts:
            registered.append(text)
            continue
        # 台詞に出てくる回数(題だけに出てくる言葉は1回)
        occurrences = sum(line.count(text) for line in lines[1:]) or (1 if text in lines[0] else 0)
        if not occurrences:
            missing.append(text)
            continue
        candidates.append(
            TermCandidate(
                text,
                _kind(item.kind),
                (item.reading or "").strip(),
                scheme,
                (item.description or "").strip(),
                [label],
                occurrences,
            )
        )
    warnings = []
    if missing:
        warnings.append(f"シーン{label}: 台本に見つからない言葉を外しました: {'、'.join(missing)}")
    return ExtractionOutcome(language, candidates, registered, warnings)
