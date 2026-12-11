# core/service/process/production
"""
作品から成果物を作る処理。

- scene_recorder: 演出付きの原稿から、言語ごとのシーンの音声(mp3)を作る(Dramaturgy EditorのRecordingタブ。docs/architecture.md 8節)

台詞・演出付きの原稿は、AI Editorの工程(core.service.process.genai.ai_builder)で作る。旧来の制作の流れ(main.py。あらすじ → 台詞 →
原稿 → 音声を作業ファイルで行う)は、2026-12-12に削除した(同じ工程がGUI・公開APIにそろったため)。
"""
