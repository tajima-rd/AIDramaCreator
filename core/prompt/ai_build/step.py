# core/prompt/ai_build/step.py
"""
AI Editorの工程(右側のタブ)と、相談相手のエージェント・タスクの対応表(QIDMのSTEP_PROMPTSにあたる)。
チャットは今開いているタブの工程に結び付く。プロンプトの無い工程(available=False)は、タブを並べるが選べない。
シーンごとの工程(per_scene=True。Scenes・Script・Direction・Translation)は、右側で選んだシーンが対象で、会話もシーンごとに分ける。
"""


class BuildStep:
    """keyは工程の識別子(会話の記録にも使う)、role_nameは相談相手の職能(モデル定義YAMLの区画名の単数形)、
    task_codeはそのタスク(AgentTask.code)。per_sceneはシーンごとの工程か。per_languageは言語ごとの工程か(Translation。
    会話も言語ごとに分ける。記録する工程の名前は「key:言語」)。"""

    def __init__(
        self,
        key: str,
        label: str,
        role_name: str,
        task_code: str,
        available: bool,
        per_scene: bool = False,
        per_language: bool = False,
    ):
        self.key: str = key
        self.label: str = label
        self.role_name: str = role_name
        self.task_code: str = task_code
        self.available: bool = available
        self.per_scene: bool = per_scene
        self.per_language: bool = per_language


# 並びがタブの順。工程を足すときは、ここと、工程のプロンプト(このパッケージ)と、提案の反映(ai_builder)を足す
BUILD_STEPS: list[BuildStep] = [
    BuildStep("proposal", "Proposal", "scriptwriter", "draft_proposal", True),
    BuildStep("characters", "Characters", "scriptwriter", "create_character", True),
    BuildStep("groups", "Groups", "scriptwriter", "create_character_group", True),
    BuildStep("relationships", "Relationships", "scriptwriter", "create_relationship", True),
    # 役の重さ・演じ方を踏まえてあらすじを書けるように、配役はあらすじの前(2026-12-28ユーザー決定)。
    # 声を選ぶタスク(assign_voice)も、この工程で担う(core.prompt.ai_build.casting)
    BuildStep("casting", "Casting", "casting_director", "cast_character", True),
    BuildStep("synopsis", "Synopsis", "scriptwriter", "write_synopsis", True),
    # 全シーンを1回で書かせると応答の長さの上限に達するので、1シーンずつ(2026-12-16ユーザー決定)
    BuildStep("scenes", "Scenes", "scriptwriter", "write_synopsis", True, per_scene=True),
    BuildStep("script", "Script", "scriptwriter", "write_dialogue", True, per_scene=True),
    BuildStep("direction", "Direction", "director", "direct_scene", True, per_scene=True),
    # 訳文(StageManager。シーンごと・言語ごと。2026-12-14ユーザー決定)
    BuildStep("translation", "Translation", "stage_manager", "translate", True, per_scene=True, per_language=True),
]


def find_step(key: str) -> BuildStep:
    """工程(使えないものはValueError)。"""
    step = next((s for s in BUILD_STEPS if s.key == key), None)
    if step is None:
        raise ValueError(f"工程 '{key}' はありません")
    if not step.available:
        raise ValueError(f"工程 '{step.label}' はまだ用意していません")
    return step
