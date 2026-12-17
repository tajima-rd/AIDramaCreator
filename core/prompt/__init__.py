# core/prompt
"""
用途ごとのプロンプト(生成AIに「何を聞くか」)と、生成AIに返させる構造(pydanticのスキーマ)。

プロンプトを組み立てる部品(Section・TextBlock等)と生成器(「どう聞くか」)はcore.genaiにある。
このパッケージは生成AIを呼ばない(呼ぶのはcore.service.process)。

- ai_build/: AI Editorの工程(Proposal・Characters・Synopsis・Scenes・Casting・Script・Direction)のプロンプト
- character_profile: 人物設定の文章(各工程が共通に使う)
- ほかは用途ごとに1ファイル(recording・scene_translation・script_reconcile・proposal_comparison・production_report・character_import・reference_search)
"""
