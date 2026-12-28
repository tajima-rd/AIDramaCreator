# 残タスク

## 現状を大きく変えずに、適切なパッケージへ切り分ける

方針: 制作の流れと動作は変えず、置き場所と重複だけを整理する。移動先はユーザーと確認してから行う。

- [x] `main.py`のAPIキーの直書きを消す
- [x] プロンプトの部品を`core/genai/prompt.py`に一本化し、`core/model/prompt.py`を削除する
- [x] `core/prompts.py` → `core/prompt/drama_production/`
- [x] `core/function.py` → `core/service/process/production/`
- [x] `core/utils.py`(未使用の`AudioUtility`)を削除する
- [x] QIDMの骨組みに残るQIDM固有の記述を消す(DomainはDramaへ仮に置き換え)
- [x] [qidm_reuse.md](qidm_reuse.md) のA群と、それが依存するB群を持ち込む
- [x] `requirements/`(base・api・dev・rag-ja)と`pyproject.toml`
- [x] CLAUDE.mdの構成表・厳守ルールをAIDCに合わせて書き直す

## 次に行うこと

- [x] `.venv`に`requirements/dev.txt`を入れる
- [ ] 参考資料のサンプル(PDF・DOCX)を用意する。無いとRAGのテスト3件がskipになる
  (`tests/reference_samples/`か環境変数`AIDC_REFERENCE_SAMPLE_DIR`。第三者の論文はリポジトリに入れない)

## 設計(future_design.mdの項目)

- [x] 台本からの遡り修正(Tools > Reconcile from Script...)を実装する([architecture.md](architecture.md) 11節)
- [x] 変更の記録を手で編集する画面と、制作報告書(第1報・第2報…、Markdown・PDF)を実装する([architecture.md](architecture.md) 12節)

- [x] `core/model/`の作品・エージェントのクラスと属性([model_design.md](model_design.md)、2026-09-30)
- [ ] 各クラスの機能(メソッド)の定義
- [x] モデル定義YAML(`apps/sample_data`)から制作の流れを実行する(仲介`_model_definition_project.py`、`plot_001`で完走、2026-09-30)
- [x] ~~演じ方を入れた音声での完走チェックと残りの4シーン(main.py)~~(2026-12-12、旧来の制作の流れ(main.py)を削除したので不要になった)。音声の確認はRecordingタブの項目で行う
- [x] ~~制作の流れで、原稿をモデル定義YAMLに書き戻す~~(2026-12-12、旧来の制作の流れ(main.py)を削除したので不要になった)。原稿はDirectionの工程でモデルに入る
- [x] 旧来のモデル`core/schema/formats/_legacy_drama.py`を削除する(2026-12-12、旧来の制作の流れと一緒に削除)
- [ ] Projectの作り直しの残り(GUIを開発しながら決める。[future_design.md](future_design.md)「Projectの作り直し」)
- [x] 作品モデル(`core/model/drama`)のDB: 正本・版・下書き([database_design.md](database_design.md)、2026-10-01)
- [x] 作品モデルのDBを公開API(`drama_model`・`drama_draft`)から使えるようにする(2026-10-01)
- [x] ~~制作の流れ(main.py)をDBの正本から読むようにする~~(2026-12-12、旧来の制作の流れ(main.py)を削除したので不要になった)
- [x] エージェントの再設計(`BaseAgent`・`AgentTask`、作品が所有、DB・YAML・Agentsタブ。2026-10-01)
- [x] エージェントの既定の2段(システム既定`core/default/agents/`・プロジェクトのユーザー既定)と、Agentsタブの既定の読み込み(2026-10-02)
- [ ] システム既定の文面(役割・厳守事項・禁止事項・タスク)の見直し(暫定。ユーザー)
- [x] 作品があるプロジェクトへの取り込みで`key`が衝突する(2026-12-12。Import > Model Definition YAML...で要素ごとにYAML優先・DB優先を選ぶ)
- [x] エージェントの情報からSystemを組み立てる`core/prompt`の共通の部品(`agent_instruction.py`)と、生成AIを呼ぶ処理(`service/process/genai`)
- [x] ~~制作の流れ(main.py)のプロンプトをエージェントの情報から組み立てる形へ移す~~(2026-12-12、旧来の制作の流れ(main.py)を削除したので不要になった)
- [ ] SQLiteの残り: Datasetの台帳と作品の結び付け(台帳の`drama_id`は地図の補助情報のDatasetで使っている。作品ごとのDatasetの一覧等は未実装)
- [x] Web GUIの枠(`apps/AIDC-Console`: メニューバー・Tree・パネル、Project Overview・Data Viewer。2026-10-01)
- [x] GUI: EditメニューとDramaturgy Editor(Properties・Acts)、Treeの作品の一覧(2026-10-01)
- [x] GUI: Dramaturgy Editorに人物・場所・シーン等のタブを足す(Casts・Locations・Scenes)
- [ ] GUI: Treeに作品の中(Act→Scene等)を並べるか(ユーザーと相談)
- [x] 文章生成の設定を作品作り用(`creative_llm`)と作業補助用(`assistive_llm`)に分ける(2026-10-02)
- [x] GUI: 人物パネル(Characters・Groups・Relationships。プロジェクト全体)と企画書の登場人物の取り込み(2026-10-02)。[architecture.md](architecture.md) 9節
- [ ] 企画書の取り込みの矛盾の理由の保存・再確認(仕組みは保留)
- [x] 新しい声の一覧の識別子(例: `ja-jp-advisor-1`)で音声合成できるかを確かめる(2026-12-12、ユーザーがRecordingタブで音声を作って確認)
- [x] 企画書のモデル(`Proposal`)とモデル定義YAML、Dramaturgy EditorのProposalタブ(2026-10-01)
- [x] GUI: AI Editor(生成AIと相談しながら作るパネル。Proposalの工程、対話とワンショット下書き。2026-10-02)
- [x] AI Editorを本物の生成AIで確かめる(Gemma`gemma-4-31b-it`で、ワンショット・対話・質問。1回に約50秒。2026-10-02)
- [ ] AI Editor: 利用者が「提案だけ聞かせて」と言っても、生成AIが企画書の変更を提案(proposal)してしまう(Applyしなければ入らないので実害は無い)。
  指示を直すか(ユーザーと相談)
- [x] AI Editorの人物の工程(Characters・Groups・Relationships。2026-10-02)
- [x] AI EditorのSynopsisの工程(作品全体と幕のあらすじ。2026-10-05)
- [x] AI EditorのScenesの工程(シーンの題・あらすじ。2026-10-05)
- [x] AI EditorのScriptの工程(読み上げ台本。1シーンずつ台詞を書く。2026-10-05)
- [x] AI EditorのDirectionの工程(演出付きの原稿・訳文。1シーンずつ。2026-10-05)
- [x] AI EditorのSynopsis・Scenes・Script・Directionを本物の生成AIで確かめる(2026-12-12、ユーザーが実際に使って問題なしと確認)
- [x] 作品のモデルの演出付きの原稿から音声を作る処理(Dramaturgy EditorのRecordingタブ。2026-10-05)
- [x] Recordingタブを本物の音声合成で確かめる(2026-12-12、ユーザーが実際に使って問題なしと確認)
- [x] Dramaturgy EditorのScenesタブで台詞の編集と訳文の作成(Plot・Script・Translation。2026-10-05)
- [x] 訳文を作る担当の整理(Directionは訳さず、ScenesタブのTranslation(StageManager)で言語ごとに作る。2026-10-06)
- [x] 作品の言語のプルダウンと、言語ごとの訳文(いくつでも。2026-10-06)
- [x] 言語ごとの声(CastsタブのVoices by Language)と、音声合成への指示の修正(利用者の書いた設定を渡さない。2026-10-06)
- [x] 配役の演じ方(説明・訛り等)を音声に効かせる方法: Recordingタブの音声の共通設定(英語の声の基準・自動設定。2026-12-16)
- [ ] 音声の共通設定を本物の音声合成で確かめる: シーンごとの声の調子がそろうか(2026-12-28にト書き・話し方・強弱をなくし、temperatureを送らず、指示をspeech_metadataで分けた後の確認。台詞を繰り返さず1回で読むことは、TEST_PROJECT_01 (2)のシーン1の4行で確かめた)
- [x] ~~`main.py`の音声の生成をRecordingと同じ処理に移す~~(2026-12-12、旧来の制作の流れ(main.py)を削除したので不要になった)
- [ ] シーンの話す割合を本物の生成AIで確かめる(指定した割合にどれだけ近づくか、0%の人物があらすじ・台詞に出てこないか)
- [ ] 企画書で既存の人物を指定したときと、配役を渡したあらすじを、本物の生成AIで確かめる(人物の設定に沿うか、名前を変えたり外したりしないか)
- [ ] AI Editorの工程を足す(効果音・環境音・BGM等。モデルの属性から)
- [x] 企画書のYAMLの読み込み(ProposalタブのImport from YAML。フォームに入れ、Saveで下書きへ。2026-10-01)
- [ ] GUI: 準備の5項目(future_design.md「GUIで扱う制作の準備」)
- [x] GUIの検証の手順(`tests/gui`。playwrightとChromeで主なパネルとタブを開き、JSのエラーが無いことを確かめる。2026-12-12)
- [ ] CLIの要否(保留。作るなら公開APIの上に作る。`main.py`は2026-12-12に削除した)
- [ ] 対話方式の制作(保留。パッケージの移行が終わってから)

## 用語辞書([architecture.md](architecture.md) 13節)

- [x] 辞書の表・Term Editor・CSV・別のプロジェクトからの取り込み(2026-12-14)
- [x] 台本から固有名詞の候補を集める(Collect from Script。2026-12-14)
- [ ] `Character.reading`をモデルから外し、辞書へ移す(人物の取り込み・AI EditorのCharactersが作る読みの書き込み先、人物設定の文章での読みの引き方、
      Character Editorの読みの欄、サンプルのYAML)。生成AIが作った読みを、確定前の下書きの段階で辞書へ書くかは相談して決める
- [x] 本文の中で読みが当たる所を探す(2026-12-14。`term_reading_finder.py`)
- [x] 辞書を使う: 音声合成の前の読みの置き換え(2026-12-15。台本は変えず、音声合成に渡す文で読みに置き換える)
- [ ] 辞書を使う: 執筆・翻訳の指示への用語(説明・訳語の表記)の受け渡し
- [ ] 本文の全角・半角の違い(「ＫＡＺＡＯ」と「KAZAO」)を照合で同じとみなすか。読みの文字だけの括弧書き(「（えーと）」)を注記と見分けるか
- [x] 作品のすべてのシーンの台詞・原稿・訳文のリセットと、音声のリセット(2026-12-15)
- [ ] 場所(`Location`)の名前の読みを辞書で引く

## UIの多言語化(アルファ版の公開の前に。[architecture.md](architecture.md) 8節「画面の言語」)

- [x] ①仕組み(`static/i18n.js`・翻訳ファイル・言語の切り替え・抜けの検査)と、`app.js`・Report Editorの移行(2026-12-12)
- [x] ②残りのパネルの移行(2026-12-12。全パネル。画面のテストの英語の検査を全パネルに広げた)
- [ ] ③サーバーのメッセージ(エラー・注意。約250か所)をキーと変数で作り、`Accept-Language`で訳す(形はユーザーと確認してから)
- [ ] ④英語の訳の見直し(ユーザー)

