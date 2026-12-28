# アーキテクチャ(確定済みの設計判断)

ここには**確定した**設計判断と落とし穴だけを書く。未決定の構想は [future_design.md](future_design.md)。

## 1. API方式

- 将来のWebアプリ化に備え、システム(`core/`)はインターフェースに依存しない。
  どのインターフェースも、`core/` の公開APIを通して機能を使う。
- 公開APIの形(識別子・DTO・リソースの単位)とインターフェースの実装は未決定([future_design.md](future_design.md))。

## 1.1 基本的な構成はQIDMに寄せる(2026-09-29ユーザー決定)

- `core/`のパッケージ構成は、別プロジェクトQIDMの構成に寄せる。持ち込んだQIDMの骨組み
  (`core/project/`・`core/schema/`・`core/service/`・`core/infra/`・`api/`)は、これから中身が入るので維持する。
- **`service/api`と`service/process`の2層を維持する。**
  - `service/api`: 公開API。
  - `service/process`: 内部の処理。
- 再利用できるQIDMの部品は [qidm_reuse.md](qidm_reuse.md)。ただし、QIDM固有の概念(Domain等)は持ち込まない。

### パッケージ構成

| パッケージ | グループ | 役割 |
| --- | --- | --- |
| `model/` | A | ドラマを構成するオブジェクト |
| `project/` | A | プロジェクトの定義のみ(操作は`infra/store`・`service/process`) |
| `prompt/` | A | 用途ごとのプロンプトと、生成AIに返させる構造。生成AIは呼ばない。`ai_build/`=AI Editorの工程、`character_profile`=人物設定の文章 |
| `genai/` | (独立) | 生成AIの汎用ライブラリ(2節) |
| `gis/` | (独立) | 地理情報(GIS)の汎用ライブラリ(2.2節) |
| `infra/io/`・`infra/store/` | B | 外部とやり取りする形式との変換(モデル定義YAML)・内部状態の永続化(`*_store`) |
| `service/process/` | B | 内部の処理。`production/`=作品から成果物を作る処理(Recordingタブの`scene_recorder`)、`edit/`=プロジェクト・設定・Datasetの手順、`genai/`=生成AIを使う処理 |
| `service/api/` | C | 公開API。リソースの一覧はCLAUDE.mdの構成表(`project`・`drama_draft`・`ai_build`・`production_report`等) |
| `schema/` | C | 契約(pydantic)。`api/`=公開APIのDTO、`formats/`=ディスクに残るファイル形式 |
| `api/`(core外) | C | インターフェース: HTTP |

### 依存方向(2026-09-29ユーザー決定、QIDMに合わせる)

- インターフェース(`api`等)→`service/api`→`service/process`→`infra`→A(`model`・`project`)の一方向。
  `schema`は契約・ファイル形式の型として各層から参照される。
- A(`model`・`project`)は`infra`・`service`・`schema`・`genai`をimportしない。`infra`は`service`を、
  `service/process`は`service/api`をimportしない。
- **インターフェース(`api/`)は`core.service.api`と`core.schema`だけを使う**(2026-12-12)。公開APIが投げる例外の型(`ProjectNotFoundError`・
  `DraftNotFoundError`・`RateLimitError`等)は`core/service/api/__init__.py`から、録音の`MEDIA_TYPE`は`service/api/recording`から受け取る。
- `prompt`は`genai.prompt`(プロンプトの部品)と`model`だけを使う。プロジェクトの作品モデル全体(`infra`の`ModelDefinition`)は受け取らず、
  使う一覧(人物・まとまり・人物関係等)を呼ぶ側から引数で受け取る。`genai`の型(声の一覧の`VoiceInfo`等)は、使う属性だけを書いた
  `Protocol`で受ける(`ai_build/casting.py`の`VoiceFacts`。2026-12-12)。
- `genai`はパッケージの外を一切importしない。生成AIを呼ぶのは`service/process`。
- `gis`もパッケージの外を一切importしない。使うのは`infra`・`service`(`model`は使わない。形はWKTの文字列で持つ)。

### ファイルの命名規則(2026-09-29ユーザー決定、QIDMに合わせる)

- **A. 静的な状態の定義**(`model`・`project`・`prompt`): 定義する概念の単数形の名詞。役割の接尾辞は付けない。1ファイルに1系統の定義。
- **B. 動的な処理**(`infra/io`・`infra/store`・`service/process`): 「対象_役割」(例: `scene_recorder`)。
  フォルダ名は役割ではなく処理の分野。
- **C. 外部との境界**(`schema`・`service/api`・`api`): `schema/api`・`service/api`・`api/routers`は同じリソース単位の
  単数形の名詞で1対1に対応させる。
- **共通**: 英小文字のsnake_case。内部専用のモジュールは先頭に`_`。
- **型注釈**(2026-09-30ユーザー決定): `Optional[X]`・`Union[A, B]`(`typing`)で書く。`X | None`・`A | B`(`|`で並べる書き方)は使わない
  (読み込むツールが対応していないことがあるため)。ruffのpyupgradeの`UP007`・`UP045`は無効にしている(`pyproject.toml`)。パッケージは現在の規模ではなく、長期的な責務の境界で切る
  (1ファイルだけのパッケージでもよい)。

## 2. 生成AIライブラリ(`core/genai/`)は独立させる

- 他のプロジェクトでも使う独立したライブラリの候補なので、パッケージの外(`core.*`等)をimportしない。
  どの設定・APIキーを使うかは使う側が決め、値として`factory`に渡す。
- 抽象の契約は`generator.py`(`TextGenerator`・`SpeechGenerator`・`EmbeddingGenerator`)。
  具象は`gemini/`・`openai_compatible/`(llama.cpp・Ollama・Open WebUI)。提供元の違いは`factory.py`に集める。
- 提供元の具象は任意の依存(google-genai等)を必要とするため、使うときに初めてimportする。
- 音声合成は現状Geminiのみ(`SPEECH_CLIENTS`)。
- **音声合成は、読み上げる文と読み方の指示(`style`)を分けて受け取る**(`SpeechGenerator.synthesize(text, voice, style)`。2026-12-28)。
  指示を読み上げる文に混ぜると、gemini-3.8-flash-ttsは指示が長いほど台詞を2〜3回繰り返して読んだ(全く同じ読みが続き、1行が2〜5倍の長さ。
  生成時間も延びた)。Geminiは、読み上げる文を「## Transcript:」の下に置き、指示を`Part.speech_metadata.style`で渡す(Google AI Studioの見本の形)。
  分けると、同じ指示でも1回だけ読んだ。このモデルは`system_instruction`を受け付けない(400)。
- **google-genaiは3.12.0**(2026-12-28に2.8.0から。`speech_metadata`は3.x)。3.xはAPIの既定の版がv1で、プレビューのモデル
  (`gemini-embedding-2-preview`等)が404、音声合成の`speech_config`・`speech_metadata`が「Unknown name」になるので、
  clientはv1betaを明示する(`gemini/generator._client`)。
- **構造化出力の落とし穴**(2026-10-02、Gemini APIの`gemma-4-31b-it`で確認):
  - Gemmaは、出力の形を`response_schema`で縛ると、文の途中から同じ語を繰り返して出力の上限まで止まらないことがある
    (上限を決めていないと10分以上返らなかった)。Gemini用の生成器は、モデル名が`gemma`で始まるときは`response_schema`を渡さず、
    JSONで返すことだけを指定し、形(JSON Schema)を指示の文に足す(`gemini/generator.py`の`schema_in_prompt`)。この形で約1分で正しく返った。
  - JSONモードでもコードの囲み(```json … ```)を付けて返すモデルがあるので、構造化出力は最初の`{`から最後の`}`までを読み直す
    (`generator.py`の`parse_structured`。Gemini・OpenAI互換の両方)。
  - 生成AIを呼ぶ処理は、応答の長さに上限(`TextConfig.max_output_tokens`)を設け、繰り返しに陥っても上限で止めて
    「途中で切れた」(`OutputTruncatedError`)と知らせる(AI Editorは8192。長いシーンのScriptと、Directionは増やす。10節)。

### 2.1 文章生成は作品作り用と作業補助用の2つ(2026-10-02ユーザー決定)

- `project.yaml`の`genai`は、文章生成を`creative_llm`(作品作り。台詞・演出等、品質が要る。課金のある高機能な生成AIを想定)と
  `assistive_llm`(作業補助。骨組みの作成等。課金の無い生成AI(Google AI StudioのGemma・手元のllama.cpp等)を想定)に分けて持つ。
  GUIはProjectパネルのGenerative AIタブで2つの欄に分ける。旧来の`genai.llm`は読まない(互換性は考えない)。
- **タスクごとにどちらを使うかは、処理の側の対応表1か所で決める**(`core/service/process/genai/llm_role.py`の`TASK_LLM_ROLES`。
  タスクは`AgentTask.code`で示し、エージェントに属さない処理も同じ名前空間のcodeを足す)。作業補助に回すタスクは作業の過程で増えるので、
  タスクを足す・役割を移すときは表だけを直す。モデル(`core/model`)には持たせない。生成器は`generator_builder.build_task_text_generator`
  (タスクから)か`build_text_generator(project, LlmRole)`で作る。
- **未設定の役割を、もう一方の役割で代わりに動かさない**(作業補助が未設定なら、作品作り(課金あり)で黙って動かさずにエラーにし、
  設定を促す)。表に無いタスクもエラーにする。
- 既存のタスクは、2026-10-02時点ですべて`creative`(それまでの動きのまま)。作業補助に回すタスクは、作るときに決める。

### 2.2 GISの機能は`core/gis/`に集める(2026-10-02ユーザー決定)

- 地理情報の処理(形の検査・変換、ファイル形式の読み書き、空間の関係)は`core/gis/`に置く。`core/genai`と同じく、他のプロジェクトでも
  使える独立したライブラリとし、パッケージの外をimportしない(パッケージの中は相対import。`tests/core/test_gis_independence.py`)。依存はshapelyだけ。
- **分け方は機能の種類**: `geometry.py`(WKTの検査・正規化、GeoJSONとの変換)・`feature.py`(地物の型)・`io/`(`geopackage.py`・`kml.py`)・
  `analysis/`(`containment.py`=点を含む面。後に距離・隣接等)。edit・view・analysisの用途で分ける案は採らなかった(地図の表示はGUIの役目で、
  GeoJSONとの変換は表示と編集の両方が使い、境界がはっきりしないため)。
- **Location・SiteFlow等のAIDCの意味づけは使う側に残す**: 層の名前による振り分け(`infra/io/geodata_reader.py`)、移動の端点の検査
  (`infra/io/model_definition_reader.py`)、下書きへの部分YAML(`service/process/edit/geodata_importer.py`)。

### 2.3 提供元の上限への備え(2026-12-10ユーザー決定・第1段階を実装)

Geminiの上限(1分あたりの回数RPM・入力トークン数TPM、1日あたりの回数RPD)にかかると、一括処理・遡り修正が失敗した(当面の問題はTPM)。
- **送り方の決まりは`core/genai/rate_limit.py`**(提供元に依存しない部品。生成器の`policy`): 同じ(提供元, モデル)への送信の**最小間隔は既定2秒**
  (プロセスの中でまとめて数える)。上限・一時的な失敗(500・503・504)なら、提供元が示す待ち時間(無ければ5秒から倍々)だけ待って送り直す
  (**最大3回、1回の待ちは60秒まで**)。**1日の上限は送り直さない**(待っても回復しない)。送り直しても通らなければ`RateLimitError`(上限の種類と待ち時間)。
- Geminiの429は、詳細のquotaId・quotaMetricから種類を、RetryInfoのretryDelayから待ち時間を読む(`gemini/generator.py`の`classify_error`)。
- **送った量を記録する**: 応答の`usage_metadata`の入力・出力のトークン数と、上限にかかったことを、ロガー`core.genai.usage`に残す
  (処理の名前は生成器の`label`。タスクの識別子・speech・embedding)。`api/main.py`がこのロガーを標準エラー(`server.log`)へ出す。本文・キーは残さない。
- **HTTPでは429**: `api/main.py`の共通の例外ハンドラが`RateLimitError`を429にし、`X-AIDC-Limit`(rpm・tpm・rpd・unknown)と、待てば回復するときは
  `Retry-After`を付ける。生成AIを呼ぶrouterは、429を502に変えずに通す。
- **画面は待って同じものを送り直す**(`app.js`の`withRateLimitRetry`。`Retry-After`のあるときだけ、最大3回、残りの秒数を表示): Draft All Scenes/Directions・
  Record All・遡り修正。一括処理では送り直しを失敗の回数に数えず、1日の上限なら止める。
- **1回の送信を小さくする**: 遡り修正のScenesは1シーンずつ送る(全シーンを1回で送ると、TPMと応答の長さの上限にかかる。Draft All Scenesを分けたのと
  同じ理由)。各工程は企画書・人物の設定を重ねて送らず、シーンの一覧は題・場所の名前・あらすじだけにする。AI EditorのScenesも、場所の説明は
  「作品で使う場所」に1回だけ書く(シーンでは名前だけ)。遡り修正のCastingは声の一覧を送らない(声は変えない)。
- 第2段階(未実装): TPMの枠に合わせて待つ(Preferencesで上限を設定)。第3段階(未実装): 一括処理の資料の抜粋・話す人物だけの設定・Record Allの
  行ごとの音声の再利用。

## 3. APIキー

- **リポジトリにキーを置かない。** コードへの直書き・project側の設定ファイルへの保存もしない。
- キーは利用者のホームの`~/.aidc/secrets.env`(`AIDC_SECRETS_PATH`で変更可)に保存し、そこからだけ読む。シェルの
  環境変数(`GEMINI_API_KEY`等)からは読まない(2026-09-29ユーザー決定)。
  キーの名前は提供元と接続先から決まる(`generator_builder.api_key_name`。例: `AIDC_GEMINI_API_KEY`)。

## 4. 作品とエージェントのモデル(`core/model/`)

- 作られる作品は`core/model/drama/`、作品作りに参加するエージェントは`core/model/agent/`に定義する(2026-09-30ユーザー決定)。
  中のクラスの構成は2026-10-01にユーザーが承認した([model_design.md](model_design.md)。**暫定**と書いた箇所は暫定のまま)。
- **クラスは素のクラスで書き、`dataclass`は使わない**(2026-09-30ユーザー。2026-12-12に、QIDMから持ち込んだもの(独立したライブラリの
  `core/genai`も含む)をすべて素のクラスにした)。明示的な`__init__`と型付きの属性で書き、値として比べる必要があるもの(生成AIの設定・
  メッセージ・資料の断片等)だけ`__eq__`(必要なら`__hash__`)を明示的に書く。モデルに`dataclass`が合わない理由は、`__eq__`が値の比較に
  なって識別子で同一性が決まるエンティティと食い違うことと、属性が外から書き換えられて不変条件をメソッドで守らせにくいこと。pydanticにも
  しない(pydanticは`core/schema/`の契約・ファイル形式の役割)。各エンティティは`__init__`で`self.id = new_id()`を振る。
- **`core/model/`には純粋なモデルだけを置く**(2026-09-30ユーザー決定)。API・生成AI・ファイル・DBに関わるもの(ファイルのパス・
  Datasetのfile_id・生成AIへの指示・生成器・pydantic・読み書き)を置かない。`core.model`は`core.model`の外をimportしない。
- エージェントのモデルには、エージェントどうしのやり取り(発注・提案・相談)と、動かす手段(生成AIの種類等)を置かない。
- **エージェントは生成AIが担う職能で、抽象クラス`BaseAgent`の下に置く**(2026-10-01ユーザー決定)。プロンプトを組み立てるための情報
  (役割・性格づけ・厳守事項・禁止事項・タスク`AgentTask`)を属性として持ち、プロンプトの文は持たない(組み立ては`core/prompt`)。
  作品ごとに書き換える(`Dramaturgy.agents`。作品の下書き・版・DBに入る)。Producerは利用者本人なのでモデルに置かない。
- **エージェントの既定は、システム既定(`core/default/agents/`のYAML。正本)とプロジェクトのユーザー既定(`<プロジェクト>/user_default/agents/`)
  の2段**(2026-10-02ユーザー決定)。プロジェクトの作成時にシステム既定を複製する。既定のYAMLは`core`の側に置く(プロジェクトの作成は
  `core`の処理で、インターフェース(`apps`)に依存しないため。当初`apps/AIDC-Console/default/`に置いたものを移した)。
  詳細は[model_design.md](model_design.md)「`core/model/agent/`」。

## 5. 実験用のプロジェクトと、旧来の形(2026-10-01ユーザー決定)

- 実験用のプロジェクトは`Project/TEST_PROJECT_##`(リポジトリ直下、`##`は01からの連番)に、`apps/sample_data/`を複製して作る
  (作品のディレクトリ(例: `令和但馬道中膝栗毛/`)の`drama/`・`agent/`を`model/`に、`apps/sample_data/project.yaml`を直下に)。`apps/sample_data/`を直接`root_dir`にしない。`Project/`はgitの管理外。
- 旧来の形(`apps/sample_project`のテキストのファイル、`<root_dir>/project/`の下の構成)は使わない。互換性は考えず、移行が済んだものは
  設計も含めて残さない。`apps/sample_project`と旧来の`Project`(`_legacy_project.py`)は削除した。

## 5.1 旧来の制作の流れの削除(2026-12-12ユーザー決定)

- `main.py`(テキストの作業ファイル`work/`・`sound/`で、あらすじ → 台詞 → 原稿 → 音声を通すスクリプト)と、それだけが使っていた
  プロンプト(`core/prompt/drama_production/`)・工程(`core/service/process/production/`の`dialogue_generator`・`scene_generator`・
  `sound_generator`・`_model_definition_project`)・旧来のモデル(`core/schema/formats/_legacy_drama.py`。30声の表`GeminiVoice`を含む)を削除した。
- 理由: 同じ工程が、新しいモデルとDBの正本で、GUI・公開APIにそろった(AI EditorのScript・Direction、Recordingタブ)。旧来の音声の指示は
  人物の設定(演じ方)を音声合成に渡しており、Recordingタブでやめた形(8節「音声合成への指示」)と食い違っていた。
- 共通に使う人物設定の文章(`character_profile`)は`core/prompt/character_profile.py`へ移した。CLIが要るようになったら、公開APIの上に作る。

## 6. 生成AIに識別子を決めさせない・出力例に具体的な値を書かない(2026-09-29ユーザー決定)

- `scene_id`等の識別子はシステムが決める。生成AIの出力に含まれていても使わず、システムが付け直す。
  旧来の原稿の生成(2026-12-12に削除)で、出力例に`scene_id: "scene_000"`と書いたところ、生成AIが`scene_001`に変え、
  ファイル名と原稿の中身が食い違った(AI Editorの工程は、生成AIに要素を名前・番号で指させ、識別子は付けさせない。10節)。
- プロンプトの出力例(`OutputFormat`のテンプレート)は、記入欄(`<…>`)で書く。具体的な値を書くと、
  生成AIがそのまま写す(`title`、16件すべての`context`が出力例と同じになった)。

## 7. SQLite

- SQLiteを使う。ただし、QIDMのdomain.dbとは構造も目的も異なる。QIDM由来の記述(Domain・Run・domain.db等)を
  流用しないこと。

### 作品モデル(`core/model/drama`)のDB(2026-10-01ユーザー決定)

テーブルの定義と実装の場所は [database_design.md](database_design.md)(2026-10-01承認・実装)。

- **DBが正本**。モデル定義YAMLは、取り込み・書き出しと、生成AIとの受け渡しに使う。
- 対象は`core/model/drama`と、作品が所有するエージェント(`core/model/agent`。2026-10-01から)。Datasetの台帳は後で。
- **版と下書きの単位は、プロジェクトの作品モデル全体**(Dramaturgyごとにしない)。人物・人物関係はProjectが持ち、
  複数の作品から参照されるため。
- 3つの層: ①今の状態(正本。作品のテーブル)・②下書きの履歴・③版。
- **提案はApplyしても下書きにだけ入る**(QIDMのdraftsと同じ)。下書きはDBに置き、Apply・直接編集・Undoのたびに
  作品モデル全体の写しを1版ずつ積む(Undoは1つ前と同じ内容を新しい版として積み、履歴は消さない)。
- **正本を変える経路は、下書きの確定だけ**。YAMLの取り込みも、下書きを作って確定する。
- **確定=版の作成**。確定すると①を書き換え、③に版を1つ足す(明示的な保存は確定が兼ねる)。
- 下書きの元にした版(`base_version`)が今の版と違えば、確定を拒否する(作り直してもらう。差分の統合は後で考える)。
- ②・③の写しはモデル定義YAMLの文字列。プロジェクト全体を写すため、モデル定義YAMLの最上位に`dramaturgies:`の一覧を足す。
- 置き場所はプロジェクトの`project.db`(Datasetの台帳と同じDB)。
- **project.dbはGeoPackageとしても読める**(2026-10-02ユーザー決定)。場所(`location`)と場所の間の移動(`site_flow`)は形の列を持ち、
  QGIS等でそのまま開ける。GISの道具からの編集は、KML・GeoPackageの取り込み・書き出しで下書きを通す(書き出しは保留)。詳細は
  [database_design.md](database_design.md)「GeoPackage」。

### モデル定義YAMLの取り込み(Import > Model Definition YAML...。2026-12-12ユーザー決定・実装)

- モデル定義YAMLのファイル(1つ、または分割したファイルをまとめて)を、編集用の下書き(Dramaturgy Editor等と共通)に重ねる。確定はSave Version。
- **keyの衝突**: 下書きの中身のkeyは書き出すたびに種類と通し番号(`act_001`等)で振られるので、別の作品のYAMLのkeyと重なる
  (以前は「Actのkey 'act_001' が2つあります」で断っていた)。取り込む前にサーバーが調べ(`apply: false`)、衝突があれば**要素ごとに**選んでもらう:
  - **YAML優先**: YAMLの要素で、同じkeyの既存の要素を上書きする(既存のidを保つ。既存を参照している所はそのまま)。
  - **DB優先**: 既存の要素はそのまま残し、YAMLの要素はkeyを付け替えて(`act_001_2`等)別の要素として足す(YAMLの中の参照`{ref: key}`も付け替える)。
  - idが既存の要素と同じなら同じ要素なので聞かない(keyは既存に合わせ、YAMLの中の参照も合わせる)。種類は要素を持つ一覧の名前で見分ける。
  - 選ばれていない衝突が残れば、何も変えずに409。本文をそのまま送る`/import`も、衝突があれば409(`import-definition`で選んで取り込む)。
- Apply・直接編集には使わない(画面・生成AIは今の中身のkeyで要素を指すため。database_design.mdの重ね合わせの規則のまま)。
- 実装: `core/infra/io/model_definition_patch.py`の`key_conflicts`・`resolve_key_conflicts`、`drama_draft_editor.import_conflicts`・`import_yaml(choices=)`、
  API`POST /projects/{id}/drama-drafts/{draft_id}/import-definition`(`texts`・`apply`・`choices`)、画面`static/model_import.js`。

### 場所の地図の取り込み(2026-10-02ユーザー決定・実装)

- 対象はKML(Google マイマップの書き出しの`.xml`も)・KMZ・GeoPackage。**作品ごとに取り込む**(場所・移動の実体はプロジェクトに入り、
  作品はファイルにあるものを参照する。シリーズの別の作品の場所まで並ばないように)。形の決まりは`apps/AIDC-Console/templates/README.md`。
- 層(KMLのフォルダ・GeoPackageの表)の名前が`Location`・`SiteFlow`(大文字・小文字と`_`・空白を無視)のものが場所・移動、それ以外はすべて補助情報。
- **取り込み直しはファイルの内容で置き換え**: 場所は属性`id`が同じものを更新し、作品の参照(`locations`・`site_flows`)はファイルのもので
  置き換える(プロジェクトの実体は消さない)。移動は`id`か、この作品の移動のうちorigin・destinationが同じものを更新する。
- 移動のorigin・destinationは、線の始点・終点を含む場所の面から決める。**どの面にも入らない・2つ以上の面に入る端点があれば、取り込み全体を断る**
  (問題のある線をすべて示す。下書きは変わらない)。
- **補助情報は、作品に割り当てたDataset**(`<取り込んだファイル名>_補助情報.gpkg`。`dataset_registry.drama_id`に作品のid)として保存する。
  Datasetは下書きを通らず、すぐに保存される(取り込み直すと同じファイルを上書きする)。
- KMLはGDAL(LIBKML)ではなく標準のXMLで読む(LIBKMLはExtendedDataの`id`・`description`とKML自体の要素を同じ列にまとめ、
  Google マイマップの書き出しで値が混ざるため)。GeoPackageもsqlite3で読む(形式の読み書きは`core/gis/io/`の`kml.py`・`geopackage.py`、層の振り分けは`core/infra/io/geodata_reader.py`)。
  依存はshapelyだけで、GDALは要らない(GDALで変換したGeoPackageも読める。属性の名前は大文字・小文字を区別しない)。
- 実装: `core/service/process/edit/geodata_importer.py`(下書きへの部分YAML)、公開APIは`drama_draft.import_geodata`
  (`POST /projects/{id}/drama-drafts/{draft_id}/import-geodata`。ファイルはbase64)、GUIはLocationsタブのImport KML / GeoPackage...。

### Projectの役割(2026-10-01ユーザー決定)

- `Project`(`core/project/project.py`、project.yaml)は、プロジェクトのメタ情報(id・名前・日時)と設定(生成AIの接続先等)だけを持つ。
  作品モデル(作品・人物・人物関係・時点・場所)はProjectのクラスに持たせず、DBの正本として扱う(組み立てた結果は`ModelDefinition`)。
- `ModelDefinition`の置き場所は`core/infra/io`(モデル定義YAMLの読み込み結果)のままでよい。

### 作品モデルの公開API(2026-10-01ユーザー決定)

- 既存の`project`・`dataset`と同じ作り方: HTTPはYAMLでやり取りし(`api/yaml_io.py`)、`/projects/{project_id}/...`の下に置く。
- リソースは`drama_model`(正本と版。読むだけ)と`drama_draft`(下書きの作成・一覧・中身・履歴・取り込み・Apply・直接編集・
  Undo・確定・破棄)の2つ。`service/api`・`schema/api`・`api/routers`に同名のファイルを置く。
- 作品の中身のDTOは、モデル定義YAMLの形(`DramaturgyDefinition`)で兼ねる(取り込み・生成AIとの受け渡し・GUIが同じ形)。要素は`id`で特定する。
- 部分的な反映は**idで重ねる部分YAML**: 変えたい部分だけをモデル定義YAMLの形で渡し、下書きの中身に重ねる
  (同じidの要素は上書き、idの無い要素は追加、削除は明示的に書く)。細かい規則は [database_design.md](database_design.md)。

## 8. Web GUI(AIDC Console)(2026-10-01ユーザー決定)

- GUIは`apps/AIDC-Console/`に、QIDM Console(QIDMの`apps/QIDM`)にならって作る。ビルド不要の素のHTML/CSS/JSで、
  `static/vendor/js-yaml.min.js`をベンダリングする。APIサーバー(`api/main.py`)が`/app`に静的ファイルとしてmountする。
- 画面の構成: 上部にメニューバー、左にTree、右にパネルの入れ物(main-area。一度に1つのパネル)。**Propertiesの区画は置かない**。
- **画面の言語(UIの多言語化。2026-12-12ユーザー決定・第1段階を実装)**: 画面の文字列(メニュー・見出し・項目名・ボタン・状態・選択肢・説明・
  通知・確認)は、英語と日本語のどちらでも完全に出す。アルファ版の公開はこれが済んでから。将来ほかの言語も足せるようにする。
  - 文字列はコードに書かず、キーで引く(`static/i18n.js`の`t("キー", {変数})`)。文は言語ごとの翻訳ファイル`static/i18n/<言語>.json`
    (i18nextのJSONと同じ形: 入れ子のキー、変数は`{{name}}`、数で変わる文は`_one`/`_other`。翻訳の支援サービスがそのまま読める)。
    言語の一覧は`static/i18n/index.json`。**言語を足すには、翻訳ファイルを1つ置き、一覧に1行足す**(コードは変えない)。
  - 訳の無いキーは英語の文で出す。キーは文字列のリテラルで書く(組み立てない。種類ごとに変える文は、キーの対応表を書く)。
  - `t()`が返すのは素の文字列で、HTMLに入れるときは呼ぶ側で`escapeHtml`する。
  - 言語は右上のプルダウンで選ぶ(各言語はその言語の名前で出す)。ブラウザに覚え、既定はブラウザの言語。切り替えると、メニュー・Tree・
    開いている画面を描き直す。`html`の`lang`も合わせる(ボタン・プルダウンは本文の書体を明示する。英語でChromeの既定のセリフ体にならないように)。
  - **日本語を選んだときは、ボタン・見出しも含めてすべて日本語**(2026-12-12ユーザー決定。以前の「操作・見出しは英語、説明は日本語」は廃止)。
    英語の表示名は下の用語の決まりに従い、日本語は対応する言葉を当てる(Save=保存、Save Version=版を確定、Reload=再読み込み、Delete=削除、
    Import=取り込む、Export=書き出す、Download=ダウンロード、Finalize=発行、Draft(生成AI)=下書き、Dramaturgy=作品、○○ Editor=○○エディタ)。
  - 作品の言語(台本・訳文)・生成AIへの指示・報告書の中身と出力は、画面の言語とは別(画面の言語で変えない)。作品の言語の名前は、
    ブラウザの`Intl.DisplayNames`で画面の言語の名前を出す(例: 英語の画面で「Japanese · 日本語 (ja)」。言語ごとの翻訳は要らない)。
  - 抜けの検査: `tests/core/test_console_i18n.py`(使われているキーがすべての言語にある・言語どうしでキーと変数がそろう・使われていないキーが無い)と、
    画面のテスト`tests/gui`を英語・日本語の両方で走らせる。英語のテストは作品の中身も英語にし、開いた画面ごとに、操作の文字(ボタン・タブ・見出し・
    項目名・表の見出し・ダイアログの題)に日本語が無いことを確かめる(報告書の中身・見出しに添える説明・地図の層の切り替えは除く)。開いたまま言語を
    切り替えられることも確かめる。
  - 職能の名前(Researcher・Scriptwriter・CastingDirector等)は、エージェントの役の名前として、どの言語の画面でも英語のまま出す。
  - 地理院タイルの出典表示(「地理院タイル」へのリンク)は、利用条件の表記なので訳さない。
  - サーバーから来る文(エラー・注意、AI Editorの工程の名前、フォルダの一覧の起点の名前、提案の「変わる所」、録音の「足りないもの」等)は
    第3段階で訳す(今はサーバーの言語のまま)。
  - 進め方: ①仕組みと`app.js`・Report Editor(2026-12-12済み)→ ②残りのパネル(2026-12-12済み。翻訳のキーは約1,060)→ ③サーバーのメッセージ(キーと変数で作り、`Accept-Language`で
    言語を受け取って公開APIの側で訳す。形は②の後に確認する)→ ④英語の訳の見直し(ユーザー)。
- **ボタンの表示名の用語**(2026-12-11ユーザー了承): 同じ操作には同じ言葉を、1つの言葉には1つの意味だけを当てる。
  - Delete=物そのものを消す(詳細画面では名詞をつけない。何を消すかは確認の文で示す)。Unassign=紐付けを外すだけ(Assignと対)。
    Clear=入力や中身を空にする。Select All / Select None=選択。
  - Add=一覧の末尾に足す。Insert=位置を選んで挟む。New=メニューから作り始める。Create=作成の画面で確定する。
  - Save=保存(画面の中で保存の対象が1つなら名詞をつけない)。Reload=取り直す(Refresh・Updateは使わない)。
  - Import / Export=読み戻せる形式(プロジェクト・YAML・CSV・地図)。Download=出力するだけの形式(PDF・Markdown)。
  - 生成AIの動詞はDraft・Propose・Check・Translate。「with AI」はつけない(アイコンで示す)。
  - Record=音声の収録だけに使う。変更の記録への登録はAdd to Change Log。Direction=演出だけに使う(移動の向きはSite Flow)。
    Site Flowの向きの欄はFlow、地図の矢印の層はFlow Arrows(2026-12-12。以前はDirectionと書いていた)。
  - (英語の表示名)見出し・項目名・状態・選択肢のラベル(空の選択肢の(Not Set)・(None)等、一覧の(No Name)・(Untitled)等の仮の名前も)も
    この決まりで書く。地図の背景はGSI Tiles(帰属表示の「地理院タイル」はそのまま)。
  - 末尾の「...」は、押した後にさらに入力や選択が必要なもの。
- **アイコン**(2026-12-11ユーザー決定・実装): 無料・オープンソースのLucide(ISC License)のSVGを使う(PNGにしない。拡大しても粗くならず、
  色を`currentColor`で文字に合わせられるため)。
  - 置き場所は`static/vendor/lucide/`。外部のものは`vendor/`にライセンス文と一緒に置き、**使うものだけ**を入れる。ファイル名は用途の名前
    (`save.svg`・`ai_single.svg`等。Lucideの元の名前はSVGの`class`に残る)。`scripts/console/build_icon_sprite.py`で`icons.svg`
    (`<symbol id="ファイル名">`の集まり)にまとめ、`app.js`の`iconSvg(名前)`で参照する。アイコンを足したらスクリプトを実行し直す。
  - ボタンは**アイコン+文字**(`iconLabel`)。アイコンだけにするのは、行の「×」(消す)・行の上に挿入する「+」・Move Up / Move Downだけ
    (`btn-icon`クラスと`iconOnlyAttrs`のtitle・aria-label)。タブ・メニューバーの最上段・Cancel等の流れを選ぶだけのボタンには付けない。
  - キーに関するものは`key`、生成AIを呼ぶものは`ai_all`(全シーンをまとめて)・`ai_single`(1件ずつの提案・確認)・`generate`(選んだものを書く)。
  - 処理中に文字を差し替えるときは`setButtonLabel`・`buttonLabel`を使う(`textContent`に代入するとアイコンが消える)。
- QIDMのGUIのファイルは、実行時に参照せず**複製して直す**(別リポジトリに依存しないため)。
- **APIサーバーの既定のポートは8100**(QIDMの8000と競合するため。`scripts/server/start.sh`の`AIDC_SERVER_PORT`・
  `core/project/project.py`の`DEFAULT_SERVER_BASE_URL`・`app.js`の`DEFAULT_SERVER_BASE_URL`・`apps/sample_data/project.yaml`を揃える)。
- **Connect to Serverの既定の接続先はページ自身のオリジン**(`location.origin`。`file://`等で開いたときだけ`DEFAULT_SERVER_BASE_URL`)。
  APIサーバーはCORSを許していないため、`localhost:8100/app/`で開いて`127.0.0.1:8100`へ接続すると別オリジンとなりfetchが失敗する。
- パネルはShadow DOMを使わない(light DOM)Custom Elementとし、`app.css`の共通クラス(`.field`・`.btn`・`.panel-*`等)を使う。
- **Web GUIはChromeを前提とする**(2026-12-11ユーザー決定)。Chromeにしかない機能を使ってよく、ほかのブラウザ向けの代わりは作らない。
- **プルダウン(`<select>`)はボタンと並べて違和感の無い見た目に統一する**(2026-12-11ユーザー決定・実装)。`app.css`の要素`select`の
  規則が既定で、置き場所(`.field`の中か外か)で見た目を変えない。
  - 高さはボタンと共通の`--control-height`(34px)。`.btn`は`min-height`、`select`は`height`で使う。小さいボタンの行
    (`.panel-master-bar`・`.folder-picker-bar`・`.rc-scene-tools`)は、行ごと`--control-height-sm`(24px)に替える。
    余白と文字から決まる高さに任せないのは、選択肢の日本語が`.btn`の文字(Arial)に無く代わりの文字で描かれる分や、
    画面の拡大率による丸めで、ボタンと1〜2pxずれるため。
  - 文字の大きさ・枠(1px・`--border`)・角はボタンと同じ。背景は編集できるとき白(`--surface`)、読み取り専用(`disabled`)のとき
    灰色(`--control-readonly-bg`)。**背景は必ず明示する**: 枠を指定するとChromeは部品としての描画をやめ、背景を指定しないと
    ボタンの灰色(#efefef)になる(以前、`.field`の中のselectだけが灰色になっていた原因)。
  - **日付(`input[type=date]`)もプルダウンと同じ**高さ・文字の大きさ・枠・背景にする(Report Editorの報告日は段階のプルダウンと並ぶ)。
    Chromeの既定では日付だけ等幅の文字になるので、selectと同じ部品の既定の文字(`font: -webkit-small-control`)に戻す。
  - **ファイルの欄(`input[type=file]`)の「Choose File」のボタン**も、`::file-selector-button`で`.btn`と同じ高さ・文字・枠・背景にする。
- メニュー: Project・**Edit**・**Import**・**Tools**・Connection(2026-12-11ユーザー決定。Importは2026-12-12にEditの隣に足した。ファイルから下書きへの取り込み。
  今は`Model Definition YAML...`だけ。下の「モデル定義YAMLの取り込み」)。**Editは作品を開いて直す画面(○○ Editor)、Toolsは決まった手順で
  処理を進める道具**。Editに`New Dramaturgy...`(題・幕数・言語。空の幕を持つ作品を作り、すぐに確定する)、`Dramaturgy Editor`(Treeで選んだ作品。
  QIDMのDomain Editorにあたる)・`Location Editor`(下の「地図の上での場所の編集」)・`Character Editor`・`Report Editor`(制作報告書と変更の記録。12節)、
  `AI Editor`(生成AIと相談しながら作る。10節)。Toolsに`Reconcile from Script...`(11節)。
  - **Editの並び(2026-12-14ユーザー決定・実装)**: 先頭にプロジェクトのPoolの画面`Character Editor`・`Term Editor`(13節)、区切り線の下に作品の画面(`New Dramaturgy...`・
    `Copy Dramaturgy...`・`Dramaturgy Editor`|`Location Editor`・`Report Editor`|`AI Editor`)。Location Editorは、場所の扱いが決まるまで作品の画面に置く
    ([future_design.md](future_design.md)「ProjectとDramaturgyの情報の整理」)。
- **Tree(2026-12-14ユーザー決定・実装)**: `Project`(Projectパネル)の下に`Character Pool`(Character Editorを開く)・`Term Dictionary`(Term Editorを開く。13節)の枝、`Dramaturgies`・`Datasets`。
  Poolの枝の下に人物を1件ずつは並べない(Character Editorに一覧がある)。`Location Pool`の枝は、場所の扱いが決まるまで置かない。
  - プロジェクトの設定はProjectパネル(General(基本設定)・Generative AI(生成AI)・Datasets(データセット)のタブ)に集める。
    `Project > Project Settings...`(プロジェクトの設定...)はGeneralタブを開く。プロジェクトのフォルダの付け替え(Update Path...)はGeneralタブの
    Pathの欄(Connectionメニューから移した)。Generalタブの下に、データセットの数・プロジェクトID等の読み取り専用の情報の節を置く。
  - **タブ・メニューの名前は中身に合わせる**(2026-12-12ユーザー指摘・承認): 以前のProjectパネルは、設定のタブが「Overview」、概要のタブが
    「Summary」(中の見出しは「Overview」)、パネルの題が「Project Overview」で、名前と中身が食い違っていた。設定を持つタブは英語General・
    日本語「基本設定」に揃える(Projectパネル・Dramaturgy EditorのProperties・ScenesタブのシーンのPlotを改名)。Location Editorの左の一覧の
    切り替えは「Scenes & Locations(シーンと場所)」(中身はシーンの順が主)。メニューのPreferences...はProject Settings...(アプリ全体の設定の
    Base Folder...と区別)。
    `Project > Base Folder...`(新しいプロジェクトを作る場所の既定)は、すべてのプロジェクトに共通するアプリ全体の設定で、
    プロジェクトを開いていなくても変えられるよう、Projectメニューに残す。
- **Dramaturgy Editorは編集用の下書きを通す**(正本を変えるのは下書きの確定だけ、7節): 題が`Dramaturgy Editor`のopenな下書きを
  プロジェクトに1つ持ち、各タブのSaveは部分YAMLの直接編集(`edit`)、ヘッダーの`Save Version`が確定(版を1つ作る。QIDMのSave Schemaに
  あたる。未確定の変更があれば緑)。確定したら新しい版から下書きを作り直す。下書きの元の版が古ければ、変更が無ければ黙って、
  あれば利用者に確かめてから破棄して作り直す。Saveのたびに確定する案(Saveごとに版が増える)は採らなかった。
- 幕数は、Actsタブでの幕の追加・削除で決める(Propertiesに数の欄は置かない)。
- タブ: General(基本設定。当初Properties)・Proposal(企画書)・Agents(エージェント)・Locations・Acts・Scenes・Recording。Agentsタブは作品のエージェントの文面を書き換える。
  - **言語はプルダウンで選ぶ**(2026-10-06ユーザー決定・実装): Input Language・Output Language(とNew Dramaturgyの同じ欄)は、システム既定の
    言語の一覧(`core/default/languages.yaml`。BCP 47のコード・その言語での名前・英語の名前。日本語・英語・中国語(簡体字・繁体字)・韓国語・
    フランス語・スペイン語等18)から選ぶ。API: `GET /languages`。一覧に無い今の値も選択肢に残す。
  - **訳文は言語ごとにいくつでも持つ**(2026-10-06ユーザー決定): 観光地向けに少なくとも日本語・英語・中国語・韓国語、多くはフランス語・
    スペイン語も要る。Output Languageは**既定の音声の言語**(AI EditorのCastingで声を選ぶ言語、ScenesタブのTranslationの最初の言語)で、作品の
    モデルは変えない(1つのまま)。原稿の台詞は`Dialogue.translations`(言語と訳文の組の一覧。同じ言語は1つ)を持つ(旧`translated_text`は廃止)。
  - Casts: 配役ごとの既定の声(Actor)に加え、**Voices by Language(言語ごとの声)**(2026-10-06ユーザー決定・実装): 既定の声の言語以外の作品の
    言語(制作の言語・既定の音声の言語・訳文のある言語と、設定済み・利用者が足した言語)ごとに、その言語の声の一覧から選ぶ(「既定の声を
    使う」も選べる)。一覧は丸ごと置き換えて保存する。配役のLanguageも言語のプルダウン。
    配役のLanguageは**既定の声の言語のコード1つ**(複数の言語を並べない。ほかの言語はVoices by Language)。配役の詳細のSaveは1つで、配役・演者の
    既定の声・言語ごとの声をまとめて保存する(2026-11-26。ボタンが分かれていて、配役のSaveで足した言語が消えた不具合から)。足した言語は、
    声を選んで保存するまで描き直しても残す。AI EditorのCastingが一覧に無い言語(例: `ja, en, zh`)を返したら外して注意し、Castsタブは
    一覧に無い配役の言語を警告して作品の言語として扱う。
  - Recording(2026-10-05ユーザー決定・実装): 言語を選び、演出付きの原稿(`Scene.elements`の`Dialogue`)から**シーンごとに1つの音声(mp3)**を作る。
    シーンごとのRecordと、作れるシーンを順に作る**Record All**(1シーンずつ要求する。Stopで今のシーンの後に止まる)。生成した音声はタブで再生・ダウンロードできる。
    - **生成は画面を離れても続け、どこからでも進み具合を見て止められる**(2026-12-14ユーザー決定・実装。「止まらなくてよいが、止める方法が無く
      進み具合が分からなくなるのが問題」): 生成の処理はパネルの外(`RecordingJob`、dramaturgy_editor_panel.js)が持ち、作品・言語・下書きは
      始めたときのものを使う(Treeで別の作品に切り替えても混ざらない)。進み具合・Stop・処理中の編集のロックは共通の仕組み(「生成AIの処理中のロック」)。
      ページを閉じる・読み直すと、送信中の1シーンだけはサーバーで作り終え、残りは作らない。
    - 足りないものには、原稿が今の台詞と食い違う行(ScenesタブのScriptで原稿の後に台詞を直した)も入る。
    - 言語は、制作の言語(Input Language。原稿の音声にする文を読む)・既定の音声の言語(Output Language)・作品のどこかの台詞に訳文のある
      言語と、演者に言語ごとの声(Voices by Language)のある言語(どれもその言語の訳文を読む。言語の一覧の順)。言語ごとの声だけがあり訳文が
      まだ無い言語も並べ、シーンに「訳文がありません(ScenesタブのTranslationで作れます)」とまとめて示す(2026-11-26。Castsで言語を足しても
      Recordingに出ず、訳文が要ることが分からなかったため)。
    - **足りないものがあるシーンは断る**(課金の無駄を防ぐ): 台詞が無い・演出付きの原稿の無い台詞・その言語の文(訳文)の無い台詞・声の決まっていない配役。
      一覧でシーンごとに示し、Recordを押せなくする(サーバーも音声合成を呼ばずに400)。
    - 台詞の順に、演者(`Actor`)の声で台詞1行ずつ音声合成し、台詞の後の間(`pause_after`。Short=300ms・Medium=700ms・Long=1500ms、
      無ければShort)を挟んでつなぐ(pydub・ffmpeg)。**声は、演者に読む言語の声(`Actor.voices`)があればそれ、無ければ既定の声**
      (`voice_name`。提供元・モデルが空なら演者の既定、それも空ならproject.yamlの`genai.tts`)。既定の声の言語(配役の言語、無ければ作品の
      Output Language)と違う言語を既定の声で読む演者は、シーンごとに知らせる(作れるが確かめるとよいこと。`notices`)。
    - **音声合成への指示**(`core/prompt/recording.speech_style`。2026-10-06ユーザー決定「自動で直す」・実験で確認。2026-12-28に形を変更):
      読み上げる文(感情タグ入りの台詞か訳文)とは分けて、読み方の指示(`style`。2節)として、声の性別・音声の共通設定・Directionの演出
      (英語の感情と速さ)・読む言語を1つの文で渡す。見出し(AUDIO PROFILE・DIRECTOR'S NOTES・TRANSCRIPT)付きの1つの文で送る旧い形は、
      台詞を繰り返して読んだのでやめた。**利用者が書いた設定
      (人物の名前・演じ方・話す速さ・訛り・場所・状況)は、どの言語でも渡さない**。渡すと、音声合成がそれを読み上げたり、それを元に台本に
      無い台詞を作って話したりした(日本語専用の声に日本語の設定と英語の台本 → 設定を読み、台本を日本語に訳し戻した。日本語の台本でも、
      設定から作った前置きを話した(2回とも)。設定を渡さなければ、日本語・英語とも、日本語専用の声でも台本どおりに読んだ)。
    - **音声の共通設定**(2026-12-16ユーザー決定・実装。任意): 言語の欄の下で、全員に共通の指示・配役ごとの声の基準を決め、すべてのシーンの
      台詞に同じ文で渡す(読み方の指示の中。台詞ごとの演出と食い違えばこちらを優先させる)。演出は台詞ごとに書き下ろされ、台詞は1行ずつ別々に
      合成するので、共通の基準が無いとシーンごとに声の調子が変わったため(1人の案内役の166行で、話し方の文が166通り、訛りに触れたのは22行)。
      - 保存先は`<プロジェクト>/recordings/<作品のid>.yaml`(`schema/formats/recording_setting`・`recording_setting_store`)。音声を作るときの設定なので、
        DB・版・下書きには入れない。音声のフォルダの外なので、Reset Recordingsでも残る。すべて既定に戻して保存するとファイルを消す。
      - **指示は英語だけ**(上の「利用者の設定は渡さない」と同じ理由)。ラテン文字でない文字があれば、保存も録音も断る(`recording.check_english`)。
      - **ト書き・話し方(Style)・強弱(Dynamics)は、作品モデルから項目ごとなくした**(2026-12-28ユーザー決定)。台詞ごとに違う話し方・強弱を
        音声合成に渡すと、台詞は1行ずつ別々に合成するので、台詞ごとに声を作り直してトーンがそろわなかった。ト書き(動作・様子)は、台本に無い
        台詞を作って演じる誘因になる。音声に渡さないと成果物のどこにも使われない(台本のPDFは台詞だけ)ので、Directionの工程・両エディタ・
        CSV・DBからも外した。声の基準はこの共通設定にまとめ、台詞ごとには感情・速さ・音声にする文の感情タグだけを渡す。
      - **temperatureは送らない**(提供元の既定。2026-12-28ユーザー決定)。以前は「自由度」の4段階をtemperatureにしていた(最小0.3〜高い1.4)。
        最小(0.3)にすると、gemini-3.8-flash-ttsが読み終えても止まらず、同じ台詞を繰り返したり台本に無いことや別のシーンのようなことを話したりした
        (出力が台詞の2〜5倍の長さで、生成時間もそれだけ延びた)。トーンもそろわなかった。そのため、自由度の欄ごとなくした。
      - **自動設定**: 配役と、人物の設定のうち声に影響するもの(性別・年齢・口調・話し方・人物像。経歴・人物関係・一人称・語尾は除く)から、
        生成AI(作品作り。タスク`suggest_recording_setting`)が英語の指示を提案して欄に入れる。保存は利用者がする。欄の今の内容(日本語でもよい)を
        活かして英語に直す。
      - 保存していない入力はタブを移っても残り、録音を始めると先に保存する。
      - API: `GET`・`PUT /projects/{id}/recordings/{作品のid}/setting`、`POST .../setting/suggest`(提案だけを返す)。
    - **Reset Recordings**(2026-12-15ユーザー決定・実装): 作品の音声を、訳文の分も含めすべての言語の分まで消す(`DELETE /projects/{id}/recordings/{作品のid}`。
      フォルダごと。取り消せない。生成中は押せない)。ボタンの数は一覧の`recorded_total`(すべての言語の音声の数)。
    - **保存先はプロジェクトのフォルダ**: `<プロジェクト>/recordings/<作品のid>/<言語>/<シーンのid>.mp3`(`recording_store`)。生成し直すと上書きし、
      失敗したら前の音声を残す。作品の版(Save Version)とは結び付けない。原稿は編集用の下書き(画面に出ている内容)から読む。
    - API: `GET /projects/{id}/recordings`(言語と、シーンごとの足りないもの・音声の有無)・`POST .../recordings`(1シーンを作る。音声合成の失敗は502)・
      `GET .../recordings/{作品}/{言語}/{シーン}.mp3`(音声。`filename`=保存するときの名前)・
      `GET .../recordings/{作品}/{言語}/archive.zip`(その言語の音声の一括ダウンロード)。処理は`core/service/process/production/scene_recorder.py`。
    - **ダウンロードの名前**(2026-12-28ユーザー要望・実装): `scene-01-題.mp3`(一覧の`download_name`)。番号は**作品を通したシーンの順番**(幕ごとに
      1へ戻すと、幕の違うシーンが同じ番号になり順に並ばない)。2桁で、100シーン以上なら桁を増やす。題が無ければ番号だけ。Chromeはリンクの`download`属性より
      応答の`Content-Disposition`の名前を優先するので、名前は応答にも付ける。一括ダウンロード(Download All)は、選んでいる言語の、今の作品にあるシーンの
      音声だけを同じ名前でzipに入れる。書き出しなので、生成AIの処理中も使える。
  - Locations(2026-10-02): 作品が参照する場所と、その間の移動(SiteFlow)。地図の取り込み(Import KML / GeoPackage...。7節)、
    他の作品からの取り込み(下)、場所の名前・案内・事実を書き換え(場所はプロジェクトで共有)、
    移動の向きを決める。形は表示だけ(編集はLocation Editorか取り込みで)。**Make Scenes**は、シーンの無い場所から選んだ幕にシーンを機械的に作る
    (題=場所の名前、場所=その場所。生成AIは使わない)。並びは移動を辿った順(入ってくる移動が無い場所から深さ優先。どの移動にも
    つながらない場所は末尾)。
    **他の作品からの取り込み**(2026-12-17ユーザー決定・実装): Import from Another Dramaturgy...で、同じプロジェクトの他の作品を選び、
    場所をチェックで選ぶ。参照を共有するのではなく**複製**する(新しい場所としてプロジェクトに入り、片方を直してももう片方は変わらない。
    作品ごとに案内すること等を変えられる)。選んだ場所どうしをつなぐ移動も複製する。この作品にすでにある場所(同じ参照、または名前と形が
    同じ)は選べず、名前だけが同じ場所は初めは選ばない。補助情報のDatasetは取り込まない。複製・参照の追加は1回の部分YAMLで送る
    (`static/location_import.js`)。
    **場所の削除**(2026-12-12ユーザー決定・実装): 一覧の下の行(Make Scenesの右)のゴミ箱のボタンで、選んだ場所を作品から外す。
    **シーンが使っている場所は外さない**(先にシーンを削除する。トーストで知らせる)。その場所に出入りする移動の参照も一緒に外す。
    外した後に**どこからも参照されない場所(他の作品の場所・シーン・状況・移動の参照が無い)は、プロジェクトからも消す**
    (出入りする移動もどこからも参照されなければ一緒に消す。他の作品が使う移動が残るなら場所も残す)。参照の数え方は
    `dramaturgy_editor_panel.js`の`countModelRefs`(下書きの中身の`{ref: key}`を数える)。作品の参照の差し替えとプロジェクトからの削除は1回の部分YAMLで送る。
  - Scenes(2026-10-02): すべての幕のシーンの一覧と、題・あらすじ・場所の編集、挿入・削除(削除したら同じ幕のorderを詰める)。
    **シーンの挿入**(2026-12-11ユーザー決定・実装): Add Sceneで右の欄に挿入のフォーム(Act・Position・題・あらすじ・場所)を出す。
    Positionは「先頭/Scene nの後」で、既定は選んでいるシーンの後(無ければ最後の幕の末尾)。後ろのシーンのorderを1つずつずらし、
    幕のorderを0からの連番に詰め直す(1回の直接編集。`dramaturgy_editor_panel.js`の`sceneInsertPatch`。AI EditorのScenesも同じ)。
    台詞・演出付きの原稿はシーンの中(`scene_id`で結び付く)、音声は`<シーンのid>.mp3`なので、シーンと一緒に動き、別にずらさない。
    「Act n · Scene m」の番号は読み出すたびに数え直す。挿入の前に書き出したCSVは、番号と`scene_id`が食い違うので取り込みで断られる(書き出し直す)。
    **シーンの並べ替え**(2026-12-11ユーザー決定・実装): **Move Up / Move Down**(選んだシーンを幕の中で1つずつ。**幕の境目で止める**)は
    **シーンの一覧の直下**に置く(一覧のすぐ下の方が直感的に使えるため。ScenesタブではAdd Sceneと並べ、地図の画面では「シーンの順」の一覧と
    「シーンの無い場所」の境目の手前)。**Move To**(Act・Position。幕をまたげる)はシーンの詳細(ScenesタブのPlot・地図の画面のScene)のOrderの欄。
    AI EditorのScenesには付けない。Scenesタブの一覧は、地図の画面と同じく**一覧の中だけでスクロール**し(一覧全体はスクロールしない)、
    下のボタンの行(Add Scene・Move Up・Move Down。3つともアイコンだけ)は常に見える。描き直してもスクロールの位置を保ち、選んだ行が見えなければ見える所まで送る
    (右の詳細を描いた後に送る。先に送ると一覧の高さが決まる前で、選んだ行がはみ出す)。
    **あらすじ(Generalのタブ(当初Plot)のSynopsis)の無いシーンは、一覧で薄いピンク(`--incomplete-bg`)にする**(2026-12-11ユーザー決定・実装)。Make Scenesで
    場所から作った直後のシーン(題=場所の名前だけ)のように、書き足す所が残っているシーンを見分けるため。押した直後だけでなく、あらすじを書くまで続く。
    地図の画面の「シーンの順」の一覧も同じ。マウスを重ねたとき・選んだときの色はそちらを優先する。
    Move ToのPositionは動かすシーンを除いた並びで数える(表示のScene nは今の番号)。部分YAMLは`sceneMovePatch`: 同じ幕ならorderを付け直すだけ、
    幕をまたぐときは元の幕から消し、移す先の幕へ**同じidで中身ごと**足す(台詞・演出付きの原稿・訳文も動き、音声・提案のシーンのidも変わらない)。
    どちらの幕もorderを0からの連番に詰め直す(1回の直接編集)。ドラッグ&ドロップは、一覧のスクロールと描き直しで作りが複雑になるので、
    必要になってから考える。挿入と同じく、並べ替えの前に書き出したCSVは取り込みで断られる。
    シーンの詳細はGeneral(基本設定。当初Plot)・Script・Translationのタブに分ける(2026-10-05ユーザー決定・実装):
    - Script: 台詞の行(話者=配役・台詞)の編集・追加・削除(AI EditorのScriptの工程の右側と同じ部品)。**演出付きの原稿があっても編集できる**。
      台詞を消すと、その行の原稿(演出・訳文)も同じ直接編集で消す。文言を変えた行の原稿は残し、「原稿と食い違う」と示す
      (原稿の音声にする文から感情タグと空白を除いたものが台詞と違う)。Recordingは食い違う行のあるシーンを作らない(Directionで作り直す)。
    - Translation: **言語を選び**(制作の言語以外の一覧。既定はOutput Language。訳文のある行の数も示す)、台詞ごとの原稿のその言語の訳文
      (`Dialogue.translations`。Recordingでその言語の音声を作るときに読む)を編集する。**Translate**で生成AIが
      シーンの全行を選んだ言語へ訳して欄に入れる(下書きは変えない。確かめて直してからSave)。担当はStageManagerのタスク`translate`
      (model_design.md。作品のもの、いなければユーザー既定)。訳すのは原稿の音声にする文(感情タグ入り。同じ所に同じタグを挿ませ、
      一覧に無いタグは外す)で、原稿が無い・今の台詞と食い違うなら台詞。Saveは、原稿のある行は訳文の一覧のその言語だけを書き換え
      (ほかの言語の訳文は残す。空にするとその言語の訳文を消す)、原稿の無い行は訳文を書いたときだけ台詞のままの原稿を作る。Input Languageが要る。
      API: `POST /projects/{id}/drama-drafts/{draft_id}/scene-translation`(訳文を返すだけ)。処理は`core/service/process/genai/scene_translator.py`、
      プロンプトは`core/prompt/scene_translation.py`。
  - **シーンと台詞のCSV**(2026-12-08ユーザー決定・実装): Export CSVで作品のすべてのシーン(題・あらすじ)と台詞を1つのCSVに書き出し、表計算ソフトで
    直してImport CSVで戻す。ボタンはScenesタブと、AI EditorのScenes・Script(`script_csv.js`)。
    - 行の種類(`type`)はシーンの行`scene`と台詞の行`line`に分ける(1行にまとめると、最初の台詞の行を消したときに題・あらすじまで消えるため)。
    - 取り込みは、**変わる内容を見せて確かめてから**下書きに入れる。誤りが1つでもあれば、行の番号を示して全体を断る。
    - CSVにあるシーンだけを変え、シーンは増減しない。台詞の行はそのシーンの台詞の全体(並びが話す順、CSVに無い台詞は削除、`line_id`の無い行は追加)。
      `scene_id`の無い行は番号か上の行のシーンに入る。消した台詞の原稿も消え、話者を変えた台詞は原稿の配役も変わる。規則の詳細は処理のdocstring。
    - 書き出しはBOM付きUTF-8、読み込みはUTF-8とShift_JIS(CP932)。
    - API: `GET|POST /projects/{id}/drama-drafts/{draft_id}/script-csv`(POSTは`apply: false`で確かめるだけ)。処理は
      `core/service/process/edit/script_csv_editor.py`、CSVの形は`core/infra/io/script_csv_converter.py`。
  - **演出付きの原稿のCSV**(2026-12-10ユーザー決定・実装): Export/Import Direction CSV。台詞1行に1行で、音声にする文・演出(感情・速さ・後の間)を直す。
    ボタンはScenesタブと、AI EditorのDirection。APIは上と同じで`kind: direction`(既定は`script`)。
    - 行は`line_id`で台詞に対応付ける。台詞は増減しない(足すのはScriptのCSV)。CSVに無い台詞の原稿はそのまま。話者・台詞の列は参考で取り込まない。
    - 原稿の無い台詞は何か書いたときだけ原稿を作り、空の欄はその属性を消す(画面のDirectionのSaveと同じ)。原稿を消すのはClear Direction。
    - 処理は`core/service/process/edit/direction_csv_editor.py`。
  - **台本のPDF**(2026-12-10ユーザー決定・実装): Download PDFで、作品のすべてのシーンの台本(題名・全体の文字数と分の目安、シーンごとに見出し・場所・
    文字数・あらすじ、話者と台詞)をA4のPDFにする。読む・印刷するための書き出しで、取り込みは無い。ボタンはAI EditorのScriptとScenesタブ。
    - PDFはサーバーが作る(`GET .../drama-drafts/{draft_id}/script-pdf?dramaturgy_id=`。将来のWebアプリでも同じに使えるよう、ブラウザの印刷ではなくした)。
      依存に`reportlab`を足した。
    - 書体はPDFの標準の日本語書体(CIDフォント。本文=HeiseiMin-W3、見出し・話者=HeiseiKakuGo-W5)で、書体のファイルは埋め込まない。
      この書体に無い文字(絵文字など)は表示されない。
    - 対象は下書きの内容なので、CSVと同じく未保存の入力があれば先に保存を求める。文字数の数え方は画面と同じ(空白・改行を除く。350字=1分。
      サーバーの`script_pdf_exporter.CHARS_PER_MINUTE`と画面の`SCRIPT_CHARS_PER_MINUTE`は揃えて変える)。
    - シーンは見出しと最初の台詞だけをまとめてページを送り、残りの台詞はページをまたいで続ける。
    - 処理は`core/service/process/edit/script_pdf_exporter.py`、PDFの形は`core/infra/io/script_pdf_writer.py`。
  - ScenesタブのシーンのDirection(2026-12-10ユーザー決定・実装): AI EditorのDirectionと同じ、台詞ごとの演出付きの原稿の編集(Plot・Script・
    Direction・Translation)。AI Editorで付けた演出を、Dramaturgy Editorでも確かめて直せるようにした。
  - エージェントは利用者が足さない(既定から読み込む。2026-10-02ユーザー決定)。New Dramaturgyはユーザー既定の6職能を必ず入れ、
    Agentsタブを開いたとき足りない職能はユーザー既定から自動で下書きに読み込む(未確定の変更になる)。追加・削除の操作は置かない。
  - Reset to User Default=作品のエージェントをユーザー既定で置き換える。Save as User Default=今の入力をユーザー既定にする。
    Reset to System Default=ユーザー既定をシステム既定に戻す(作品は変えない)。空にした項目はシステム既定になる(部分YAMLの`null`)。
  - Actor(演者)は出さない(置き場所は保留)。幕の`order`は0から連番で、削除したら詰める。
- New Dramaturgy・Copy Dramaturgyは別の下書きで作品を足して確定するため、Dramaturgy Editorの下書きに未確定の変更があれば断る(先にSave Versionを求める)。
- **作品のコピー(Edit > Copy Dramaturgy...。2026-12-17ユーザー指示・実装)**: 同じ企画・前提・指示・事実のまま、登場する人物(ガイド等)を
  替えた別の作品を作るためのもの。Treeで選んだ作品を写し、題を付けてすぐに確定する。
  - **写さないもの**(ユーザー指定): 台詞(Script)・演出付きの原稿(Direction)・訳文(Translation)・シーンのあらすじ。シーンは場所と結び付いた殻
    (題・順番・場所・時期・状況・想定再生時間)として残す。
  - それ以外はすべて写す(指定の無いものを消さない): 企画書・前提・作品と幕のあらすじ・登場人物と人物関係の参照・配役と演者の声・エージェント・
    時間の位相・翻訳の方針。人物を替えるのは写した後に利用者が行う(台詞が無いので、配役の削除・追加が自由にできる)。
  - 人物・人物関係・時点はプロジェクトのものを共有し、**場所と移動は複製する**(Locationsタブの「他の作品からの取り込み」と同じ考え方。
    作品ごとに案内すること等を変えられる)。
  - 作品モデルの外のもの(音声とその共通設定・AI Editorの会話・制作報告書と変更の記録・地図の補助情報のDataset)は写さない。
  - 実装: `core/service/process/edit/dramaturgy_copier.py`、API`POST /projects/{id}/drama-drafts/{draft_id}/copy-dramaturgy`
    (`dramaturgy_id`・`title`)、画面は`app.js`の`actionCopyDramaturgy`(New Dramaturgyと`commitNewDramaturgy`を共有)。

### プロジェクトの場所と持ち運び(Project > Browse...・Base Folder・Import/Export Project。2026-12-10ユーザー決定・実装)

- **フォルダはサーバーが一覧にして選ばせる**: ブラウザは選んだフォルダのパスをページに教えないので、Create・Open・Save As・
  Update Path...(ProjectパネルのGeneralタブ)の`Browse...`は、サーバーのPCのフォルダをサーバーに一覧にしてもらって選ぶ(`GET /workspace/folders?path=`、
  隠しフォルダは出さない。`project.yaml`があるフォルダは◆project)。起点(`GET /workspace`のshortcuts)は基準フォルダ・ホーム・
  リポジトリの`Project/`(実験用)・USB等(Linuxは`/proc/mounts`で`/media`・`/run/media`・`/mnt`の下にマウントされている所、
  macOSは`/Volumes`、WindowsはC以外のドライブ)。
  - 一覧はサーバーのPCのフォルダの名前を見せるので、サーバーを手元(127.0.0.1)で起動する今の使い方が前提。Webアプリにするときは、
    見せる範囲を基準フォルダの下に絞るか、zipのやり取りだけにする。
- **基準フォルダ**(`Project > Base Folder...`): 新しいプロジェクトを作る・取り込んだプロジェクトを置く既定の場所。プロジェクトに属さない設定で、
  `~/.aidc/workspace.yaml`(`core/infra/store/workspace_store.py`)。既定は`~/AIDC_Projects`(リポジトリの`Project/`は実験用のため)。無ければ作る。
  Create・Save Asは「場所(Location)+フォルダ名」で入れ、フォルダ名はプロジェクトの名前から作る(使えない文字は`_`)。
- **持ち運びはzip**(`Export Project...`=`GET /projects/{id}/export`、`Import Project...`=`POST /projects/import`の本文がzipそのもの)。
  ブラウザを通すので、ブラウザのPCのUSBからでも使え、将来のWebアプリでも同じ形で使える。プロジェクトの中のパスは相対なので、移しても壊れない。
  - zipの中は「<フォルダ名>/」の下に一式。`project.db`はSQLiteのbackupで写したものを入れる(書き込みの途中を写さない)。
  - 取り込みは基準フォルダの下に展開する(名前はzipの中のフォルダ名、重なれば「名前 (2)」)。`project.yaml`はzipの直下かただ1つのフォルダの直下。
    展開は基準フォルダの中の一時フォルダで行い、済んでから名前を付ける。絶対パス・`..`・シンボリックリンクのあるzipは断り、展開後の大きさ・
    ファイル数に上限を置く。UTF-8の印の無い名前(古いWindowsのzip)はCP932として読む。
- **同じプロジェクトは2か所に登録できない**(レジストリは`project_id`→場所): 開く・取り込むプロジェクトと同じ`project_id`が、別の場所
  (`project.yaml`が実在する所)で登録済みなら409を返し、利用者に選んでもらう。
  - Import: `mode=copy`=新しい`project_id`の別のプロジェクトにする、`mode=replace`=登録を取り込んだほうに付け替える(元のフォルダは消さない)。
  - Open: `replace: true`で登録を付け替えて開く(USBのプロジェクトを直接開く場合)。登録されている場所をそのまま開き直すのは確かめない。
- 処理は`core/service/process/edit/workspace_editor.py`(フォルダの一覧・起点・基準フォルダ)、`project_archive_editor.py`(zip)、
  zipの形は`core/infra/io/project_archive_converter.py`。GUIは`static/project_files.js`。

### 地図の上での場所の編集(Edit > Location Editor。2026-10-02ユーザー決定・実装)

- **Leaflet + Leaflet-Geoman(無料版)**を`static/vendor/`にベンダリングする(どちらもMIT。ビルド不要の1ファイル)。頂点をクリックして描く形で十分なため
  (ペンで描く手書きは要らない。頂点の間引きもしない)。背景は地理院タイル(既定は標準)とOpenStreetMap。タイルの取得にはインターネットが要る。
- Treeで選んだ作品が対象。**面を描くとLocation、線を描くとSiteFlow**。選んだ地物の属性(Locationは名前・住所・案内・事実、SiteFlowは名前・向き)を右の欄で書く。
- 保存の経路はDramaturgy Editorと同じ: **Saveで編集用の下書きへ(直接編集)、Save Versionで確定**。地図の変更はSaveまで画面の中だけにあり、
  Save Versionは先にSaveする。画面とサーバーは形をGeoJSONでやり取りし、WKTへの変換はサーバー(`core/gis/geometry.py`)で行う
  (緯度・経度の順の取り違えを画面に持ち込まない)。
- **保存は「画面の地図の状態を取り込む」のと同じ規則**(`geodata_importer.build_patch`を共通に使う。`core/service/process/edit/location_map_editor.py`):
  移動のorigin・destinationは線の始点・終点を含む面から決め、**どの面にも入らない・2つ以上の面に入る端点があれば保存全体を断る**(面を動かして
  端点が外れた場合も同じ。移動を未接続のまま残すことはしない)。地図から消した場所・移動は作品の参照から外す(プロジェクトの実体は消さない)。
  形の無い場所・移動は地図に出ないので参照をそのまま残す(一覧のDraw Shapeで面を描ける)。
- **補助情報(作品のDatasetのGeoPackage)は表示だけ**。Datasetは下書きを通らずにすぐ保存されるため、同じ地図で保存の時機が異なると紛らわしい。
  編集は、困ったときに改めて考える。地図の上では黒の実線(面は薄い黒の塗り)で描き、Location(青)・シーンの無い場所(灰色の点線)・選んだもの・移動(赤・橙)と見分ける(2026-12-12ユーザー指示。ピンクは赤と見分けにくかった)。
- **補助情報の面からLocationを作る**(Convert to Location。2026-12-11ユーザー指示・実装): 面をクリックしたバルーンに、地物の属性の表と、
  Locationの属性(Name・Address・Instruction・Description)ごとに地物のどの属性を入れるかのプルダウンを出す。補助情報の属性は自由
  (雛形では`name`・`description`だけ)なので、まだ選んでいなければ同じ名前(大文字・小文字は区別しない)の属性を選んでおき、選んだ対応は
  層ごとに覚える(同じ層の面を続けて変換するとき選び直さない。画面を開き直すと忘れる)。idとkeyは保存のときに作られる。Nameが空なら
  「新しい場所 N」。作ったLocationは描いた面と同じ扱い(Saveで下書きに入る)。補助情報の地物は残す(Datasetは書き換えない)。点・線は対象外。
- **画面の構成とシーン**(2026-12-11ユーザー決定・実装): **「左の一覧(選ぶ)| 地図 | 右の詳細(選んだものの属性と操作)」の3列**。
  左右の幅は境目のドラッグで変える(`app.js`の`attachSplitter`。`--lm-left-width`・`--lm-right-width`をブラウザに覚える)。
  - **地図の画面を開いている間は、アプリのTreeを隠す**(Treeは地図の作業では意味が無いため)。パネルが`#main-area`に出入りするとき
    (`connectedCallback`・`disconnectedCallback`)にbodyのクラス`lm-tree-hidden`を付け外しする。ヘッダーのShow Tree / Hide Treeで出せる
    (開いたまま作品を選び直すため)。Treeの中身を地図の一覧に差し替える方法は取らない(アプリ全体の部品なので、戻し忘れ・食い違いが起きやすい)。
  - **ツールバー**(2026-12-11ユーザー決定・実装): ヘッダーの下、3列の上に横幅いっぱいの帯(`.lm-toolbar`。Dramaturgy Editorのタブの行と同じ位置)を
    置き、**アイコンだけのボタン**を並べる。Import KML / GeoPackage...(Dramaturgy EditorのLocationsタブと同じ取り込み。共通の処理は`app.js`の
    `importMapFile`。地図に保存していない変更があれば、捨ててよいかを確かめる)と、Fit All(すべての地物が見えるように地図を合わせる)、
    背景地図の不透明度のスライダー(2026-12-12ユーザー決定・実装。0〜100%、既定100%。地図の右上で切り替える背景地図のすべてに同じ値を当て、
    ブラウザに覚える(`aidc.lm.baseOpacity`)。ダブルクリックで100%に戻す。場所・移動・補助情報の層には効かない)。
    Show Tree・Save・Save Versionはヘッダーに残す。
  - **属性テーブル**(2026-12-12ユーザー決定・実装): ツールバーのAttribute Table(tableのアイコン。押している間は押された見た目)で、
    3列(左の一覧・地図・右の編集)を隠し、代わりに属性テーブルを出す。もう一度押すと地図に戻る(地図は消さずに隠すだけなので、表示の位置は保つ)。
    表示中はFit All・背景地図の不透明度を押せなくする。上のタブでScenes・Site Flows・Locationsを切り替え、セルを直接直す。
    - 列: Scenes=Scene(番号。見るだけ)・Title・Synopsis・Location(保存済みの場所から選ぶ)、Site Flows=Name・Origin → Destination(見るだけ)・
      Direction、Locations=Name・Address・Instruction・Description・Scenes(使っているシーン。見るだけ)。形(WKT)は出さない(地図で直す)。
      行の追加・削除はしない(場所・移動は地図で描き、シーンは一覧から足す)。地図との連動(行を選んで地図で選ぶ等)は今は作らない。
    - **文字は折り返す**(`.attr-table`。`.data-table`は折り返さないので別に作った)。直せるセルは内容に合わせて高さが伸びる入力欄。
      保存していない変更のある行は色を変える。
    - **保存はヘッダーのSaveの1つ**(`saveAll`): 場所・移動の変更は地図の変更と同じく地物の属性に入れて地図の保存で、シーンの変更は
      `sceneEdits`に溜めて部分の直接編集で入れる。場所のkeyは書き出すたびに振り直されるので、シーンの場所はidで持ち、保存の直前にkeyを引く。
      シーンの変更を残したまま地図に戻ると右の欄のSceneと食い違うので、戻る前に保存する(確かめてから)。
    - 形の無い場所・移動は地図の保存の対象にならない(サーバーは参照を残すだけ)ので、属性を直したもの(`attrEdited`)は、地図の保存の後に
      部分の直接編集(`locations`・`site_flows`)で入れる(地図の右の欄で直したときも同じ。以前は形の無い場所の属性の変更が保存されなかった)。
  - 縦にLocationsとSite Flowsの一覧を両方置くと作業しにくいので、左の列の一番上のプルダウンでどちらかの一覧を選ぶ
    (地図の地物をクリックすると、その種類に切り替わる)。
  - **「シーンの順」の行を選ぶと、右にScene**(題・あらすじの編集、Delete、場所の割り当て・付け替え・外す)を出し、地図でその場所を強調する。
    DeleteはDramaturgy EditorのScenesタブと同じ(台詞・原稿も消え、同じ幕の残りのorderを詰める。共通の`sceneDeletePatch`)。
    場所の属性は、地図の面かEdit LocationボタンでLocationに移って直す。Locationの詳細の、場所を使うシーンごとのEdit SceneボタンでSceneに戻る
    (操作は英語のボタンに揃え、日本語のリンクにしない。UIの形が混ざると操作が分かりにくいため。2026-12-11ユーザー指示)。
  - **左の列の一覧は、それぞれの一覧の中でスクロールする**(列全体ではスクロールしない。シーン・移動が多いと「シーンの無い場所」がはるか下に
    なるため)。「シーンの順」と「シーンの無い場所」の高さは、間の上下の境目のドラッグで分ける(`attachSplitter`の`axis = "y"`。
    `--lm-scenes-height`は一覧の欄全体に対する割合)。描き直してもスクロールの位置を保ち、選んだ行が見えなければ見える所まで送る。
  - Locationsは2つに分ける。**「シーンの順」= すべてのシーン**(幕・シーンの順。場所の無いシーンも「(No Location)」としてその位置に出す。
    1つの場所を複数のシーンが使えばそれぞれの行に出る)と、**「シーンの無い場所」**(取り込んだ順)。
    挿入でできた空のシーンと、シーンの無い場所の両方があることを前提にする。**シーンの無い場所は地図で灰色の点線**に描き分ける。
  - 場所をシーンに付ける: **一括**(Make Scenes。シーンの無い場所すべてを、移動を辿った順に選んだ幕の末尾へ新しいシーンとして足す。
    題=場所の名前。Make Scenesと同じ並び(`siteFlowOrderedLocations`)。**場所の無いシーンは埋めない**(利用者が意図して作った空の
    シーンかもしれないため))と、**個別**(場所の詳細のAdd to Sceneで、新しいシーンとして幕・位置を選んで挿入(Scenesタブと同じ挿入の規則)
    するか、場所の無いシーンに割り当てる)。**Add to Sceneはシーンの無い場所の詳細にだけ出す**(2026-12-11ユーザー決定。シーンで使っている場所に
    出すと、場所を見ながらの作業中に同じ場所のシーンを二重に作る誤操作の元になる。その最中に場所の無いほかのシーンまで考えるのは無理がある)。場所の無いシーンの行を選んでも、場所を割り当てられる(シーンの無い場所を先に、ほかのシーンも使う
    場所も選べる)。
  - **シーンから外す**: 場所の詳細の、その場所を使うシーンごとのUnassign(シーンの場所が空になり、場所は「シーンの無い場所」に戻る)。
  - シーンの編集は下書きへの直接編集で、Save Versionで確定する。**地図に保存していない変更があれば先にSaveする**(新しく描いた場所は
    Saveまでidが無く、シーンから参照できないため。Saveの後は名前で引き直す)。参照は`{ref: key}`で書き、keyは書き出すたびに振り直されるので、
    編集の直前に下書きの中身を読み、場所のidをkeyに引き直す(サーバーの地図の読み出しは変えない)。

### GUIの動作確認(2026-12-12)

- **画面を直したら`tests/gui`(`.venv/bin/python -m pytest tests/gui`)を通す**。APIのテストは画面のJSを通らないので、画面だけの誤り
  (2026-12-11〜12、AI EditorのCharacters系のタブで「characterKey is not defined」)を見逃した。
- テストはサーバーをテストの中で起動し(実レジストリに触れない)、インストール済みのChromeをplaywrightで動かす。台詞・原稿・配役のある作品を
  開き、Edit・Tools・Projectの主なパネルとタブ(Dramaturgy Editor・Character Editor・AI Editor・Location Editor・Report Editor・Reconcile・
  Project Settings)を順に開き、Import > Model Definition YAML...でサンプルの作品を取り込んで(衝突の表でDB優先を選ぶ)、捕まえていない例外(pageerror)とエラーの通知(showToastのerror)が無いことを確かめる。生成AIを呼ぶボタンは押さず、
  外部への通信(地図のタイル等)は止める。パネル・タブを足したら、このテストにも足す。
- 見た目は、環境変数`AIDC_GUI_SCREENSHOT_DIR`にフォルダを指定して走らせると、開いた画面ごとの写真(PNG)が残るので、それを見て確かめる
  (1366×768。小さい画面は必要に応じて別に確かめる)。playwrightかChromeが無ければskipする。

### 生成AIの処理中のロック(2026-12-17ユーザー決定・実装)

生成AIが処理している間は、安全のため編集をロックする。共通の仕組みは`static/ai_job.js`の`AiJob`で、下書きに関わる生成AIの処理を足すときは必ずこれを使う。

- **対象の処理**: AI Editorの送信・Send to All Scenes・一括の下書き、Reconcileの提案、人物の取り込みと矛盾の確認、ScenesタブのTranslate、Recording、
  音声の共通設定の提案、用語の収集、制作報告書の章の下書き、企画書との比較。**同時に走らせるのは1つだけ**(ほかのプロジェクトの処理も含む。課金の重なりと利用の上限を避ける)。
- **ロックするのは、プロジェクトの編集用の下書き全体**(下書きはプロジェクトに1つで、作品・人物・場所のエディタが共有するため。処理中のシーンだけを止めても、
  人物・配役が途中で変わると食い違う)。止めるのは入力・保存・反映・取り込み・Save Version。画面・タブ・選択の切り替え、閲覧、再生、書き出しは残す。
  用語辞書・Report Editor・Datasetは下書きの外なので止めない。制作報告書の章の下書き(その報告書だけを止める)と企画書との比較は、確定した版を読むので
  下書きをロックしない(`begin`の`locksDraft: false`)。用語の収集は下書きの台本を読むのでロックする。
- **止め方は2重**: 画面では、下書きを編集するパネル(`AI_LOCK_PANELS`)の入力・ボタンを止める(描き直されたものも`MutationObserver`で止める。文字の欄は
  読んで写せるようにreadOnly。見るための操作は`AI_LOCK_VIEW`か属性`data-ai-view`で残す)。さらに`apiFetch`が、処理自身の要求(引数`job`)以外の
  `drama-drafts`・`ai-build`・`recordings`への書き込みを断る(止め漏れがあっても下書きを変えられない)。
- **進み具合と停止は、どの画面でもmain-areaの上の帯**(`#ai-job-bar`)だけに出す(メニューバーのバッジと、パネルごとの表示・停止は廃止)。
  1回だけの呼び出しは途中で止められない(提供元の上限で待っている間だけ止められる)。
- **画面を離れても続く**。結果は始めた対象に入り、戻ると出る(AI Editorは処理した工程・シーンを開く。Reconcileはパネルごと取っておく)。終わったら通知する。
- **始める前に、Saveしていない入力があれば先に保存を求める**(生成AIは下書きの内容を読むため。Translateは訳文の入力だけなら求めない)。
- 終了・停止・失敗のどれでもロックは外れる。ページを読み込み直すと処理が止まり(閉じる前に確かめる)、ロックも外れる。
- **1件ずつの処理は、失敗したものを飛ばして続け、最後に一覧で示す**(Recordingも。2026-12-17)。次も失敗する見込みが高いとき(設定の誤り・接続の失敗・1日の上限・
  3回続けての失敗。`AiJob.hopeless`)だけ止める。結果の欄は共通の`aiJobResultHtml`(閉じるまで残る)。企画書との比較は、前の段階の結果を後で使うので失敗したら止める。
- 用語の候補は、閉じても残る(Term Editorの「候補を確かめる」で開き直す)。編集の途中に収集が終わったら、一覧を割り込ませずにボタンだけを出す。
- Recordingは、1シーンできるごとにその行だけを描き直す(ほかの行の再生を止めない)。
- 限界: ロックはブラウザのタブの中だけ。同じプロジェクトを別のタブで開いた場合には効かない。

### 生成AIを呼ぶボタン(2026-12-17実装)

- アイコンは2種類: 1回だけ呼ぶものは`ai_single`、何回も呼ぶもの(シーンごと等)は`ai_all`。音声合成(Recording)は`mic`。上の帯のアイコンも同じ。
  1回だけ呼ぶボタンには、呼ぶことの説明(`common.callsAi`)を付ける。
- 押したときに確かめるのは、**何回も呼ぶとき(回数を示す。始める前のダイアログで回数を示すものはそれが確認を兼ねる)**と、**今ある内容を置き換えるとき**だけ。
  1回だけで、提案を出す・空の欄を埋めるものは聞かない。

### 保存していない入力(2026-12-17ユーザー決定・実装)

**保存していない入力が消える操作の前に、どの画面でも同じ文で確かめる**(`static/unsaved_input.js`の`UnsavedInput`。続けるか、やめるか)。

- 未保存かどうかは、欄を触り始めたときの値と今の値を比べて決める(元に戻せば聞かない)。パネルごとに判定を書かなくてよい。
- 確かめる所: パネルの中のタブ・一覧の項目・Save Version・CSVの取り込み等(`UNSAVED_NAVIGATION`。クリックを先に横取りする)、Treeとメニューからの画面の移動、
  プロジェクトの切り替え、画面の言語の切り替え、ページを閉じる。やめたら、Treeの選択も元に戻す。
- **切り替えても残る入力では聞かない**: 台詞・原稿・訳文(`scene_edits.js`)、音声の共通設定、AI Editorの書きかけの指示、Reconcile、企画書との比較。
- 地図・属性テーブル、生成AIの設定、新しいDatasetのように、パネルが状態として持つ入力は、パネルの`losesInput(how)`で「その操作で消えるか」を返す。
- 新しい画面を足すとき: 普通の欄は何もしなくてよい。欄を作り直す操作(行の追加等)では`mark()`、保存して描き直さないときは`settle(root)`、下書きを読み直して
  描き直したら`clear()`を呼ぶ。絞り込み等の、保存に関係ない欄は`UNSAVED_IGNORE`に足す。画面を替える処理は、先に`confirmLeave()`を呼ぶ。

### GUI実装上の落とし穴(QIDMから引き継いだもの)

- **応答を待つ処理の結果は、始めた対象に入れる**(2026-12-17)。待つ間に利用者は別の項目・言語・タブ・画面へ移れるので、応答が来たら、
  画面がまだその対象を出しているかを確かめてから描く。別の所へ移っていれば、その画面の入力を描き直しで消さない。同じ対象を描き直すときは、
  入力を先に取っておく。回帰テストは`tests/gui/test_console_async.py`(生成AIの要求を止めておき、画面を操作してから偽の応答を返す)。
- **通知(`showToast`)は1つしか出ない**(後のものが前のものを上書きする)。失敗の原因と「どこまで進んだか」は1つの文にまとめる。
- 閉じると失うものがあるダイアログは、`openModal`に`closeOnBackdrop: false`を渡す(枠の外のクリックで閉じない)。
- **`[hidden]`属性のCSS競合**: `app.css`冒頭の`[hidden] { display: none !important; }`を削除しない
  (`display`を明示するクラスを持つ要素(`#modal-backdrop`等)が隠れなくなり、画面全体がクリック不能になる)。
- **`.toast`はクリックを透過させる**(`pointer-events: none`)。重なる位置のボタンのクリックを奪う不具合があった。
  この種の不具合はDOMの`.click()`では再現しないので、座標ベースのクリックで確かめる。トーストの種類は`error`・`warn`・`info`・`ok`の4つ
  (`showToast(message, kind)`)。完了したが確かめることがあるものは`warn`にし、赤(`error`)にしない。
- **main-areaのパネルの`display`**: Custom Elementは既定で`display: inline`のため、`#main-area > *`を一律に
  flex columnにしている(QIDMはタグ名の列挙で、追加漏れでスクロールが効かなくなった)。main-areaの直下にはパネルだけを置く。
- **`.field`と`.panel-form-row`を同じ要素に付けない**(`flex-direction`が中途半端に残る)。横並びは`.panel-form-row`の下に`.field`を並べる。
- **表**: `.data-table-wrap`(`.data-table`と組)を使い、表がその区画の主な内容なら`.data-table-wrap--fill`で残りの領域を埋める
  (直後に常に見せたいボタンがある場合は付けない)。`.panel-body`直下の他の要素は`flex-shrink: 0`で潰れない。
- **GUIのファイルは`Cache-Control: no-cache`で配信する**(`api/main.py`の`ConsoleFiles`。2026-12-08)。指定が無いと、ブラウザが更新後も古いJSを
  使い続ける。AI Editorの工程のタブはサーバーから来るので、SynopsisとScenesのタブだけが増えて中身が「まだ用意していません」になった。
- **開いているパネルはmain-areaの直下だけから探す**(`app.js`の`openedPanel`)。AI Editorは右側にDramaturgy Editor・人物パネルを埋め込むので、
  子孫から探すと埋め込みを「既に開いている」と取り違え、メニューを選んでも切り替わらない(2026-12-08)。
- **操作のボタンを表(`.data-table`)の中に置かない**(2026-12-08ユーザー)。`.data-table`は折り返さない(`white-space: nowrap`)ので、長い文があると
  右端のボタンが見切れて押せない。文とボタンを持つ一覧は、縦に積むカード(人物パネルのImport from Proposalの`.ci-card`)にする。
- **AI Editorの右側は狭い**: 埋め込むパネルは、幅が足りなければ折り返す(工程のタブは折り返し、700px以下では一覧を詳細の上に置く)。
- **テキストエリアの大きさを個々に決め打ちしない**(2026-12-08ユーザー)。共通の規則(`app.css`)で、幅は使える幅いっぱい、高さは内容に合わせ
  (`field-sizing: content`)、画面の半分を超えたら中でスクロールする(上限が無いと、低い画面で1つの欄が表示領域より大きくなる)。
  画面を直したら、1366×768と1024×600でも確かめる。
- **左右の区画の幅は境目をドラッグして変える**(`app.js`の`attachSplitter`。Treeの右と、AI Editorのチャットの右。幅はブラウザに覚え、
  ダブルクリックで既定に戻る。Treeは細くしきると隠れる)。
- **タブの中の縦スクロール**(2026-12-11ユーザー指示で全エディタを整理。`app.css`の`.panel-actions--sticky`): スクロールするのはタブの中身だけで、
  タブの行は隠れない(パネルの`.panel-tabs`はスクロールの外。Dramaturgy EditorのScenesタブの詳細は、見出しとGeneral・Script・Direction・Translationの
  タブ(`.ds-head`)を詳細の上端に残す)。**フォームを保存する行**(Save・Create・Add Scene等。同じ行のDelete・Add Line等も一緒)には
  `.panel-actions--sticky`を明示的に付け、そのフォームが見えている間はスクロールの下端に残す。保存の行は先頭に置かず、フォームの末尾に置く
  (Report Editorの報告書の行は例外で、一覧と報告書の上の行に置く。2026-12-16ユーザー指示。パネルの下では他のエディタと操作の位置が違うため。
  Scenesタブ・用語辞書の`.script-csv-bar`と同じ置き方。Change LogのAdd Entryも同じ行)。補助の操作の行(Test Connection・Move To・Location EditorのDelete・Draw Shape等)には付けない。
  - 以前は「`.panel-form`の直下の最後の子の`.panel-actions`」を暗黙に貼り付けていたが、後ろに説明を足すと外れ(Agents・Casts)、補助の行が
    偶然当てはまると貼り付いた(Test Connection・Move To)ので、明示の指定に改めた。行の後ろに説明が続いてもよい(貼り付くのは行の本来の位置より上だけ)。
  - 貼り付く範囲は行の親(フォーム)の中だけ。1つの区画に保存の行が2つあるときは、フォームを分ける(DramaturgyのLocationsは場所のフォームと
    Site Flowsのフォーム。分けないと2つの行が下端で重なる)。
  - 区画の下の余白の分だけ行を下げる量は`--scroll-pad-bottom`(`.panel-body`=14px・`.panel-detail`=0・`.ab-view`=8px・`.lm-right`=12px)。
    スクロールする区画を新しく作るときは、余白に合わせてこれを指定する。
- **一覧(左の`.panel-master`)は一覧の中だけでスクロールし、追加等のボタンは一覧の下の行に固定で置く**(2026-12-11ユーザー指示。
  Scenesタブの方式。一覧の末尾に置くと、項目が増えたときにスクロールの奥に隠れる)。`app.js`の`masterWithBar`で組み立てる。
  Dramaturgy EditorのCasts(人物を選んでAdd Cast。末尾にOpen Editor)・Locations(幕を選んでMake Scenes・選んだ場所の削除)・Acts(Add Act)・Scenes、Report Editor(段階を選んで
  New Report)、Character EditorのCharacters(Add Character・Import from Proposal...)・Groups・Relationships(AI Editorの同じ工程も)、
  ProjectパネルのDataset(Add Dataset)。ボタンの無い一覧(Agents)はそのまま。AI Editorの右側のように狭くて一覧を詳細の上に重ねるときは、
  下の行の分だけ一覧の高さの上限を足す(30%→40%)。作品全体に効く操作(地図の取り込み・CSV等)は、一覧の上の行に置く。
  - **アイコンだけのボタン**(2026-12-11ユーザー決定・実装): 一覧の下の狭い行のAdd Act・Add Scene・Move Up・Move Down・Add Cast・New Report、
    見出しの横のEdit Basic Info...(Report Editor)、入力欄の隣のDetect(API URL)・Reload(Model)、Location EditorのヘッダーのShow Tree / Hide Tree・ツールバーのImport KML / GeoPackage...・Fit Allはアイコンだけにし、
    `iconOnlyAttrs`で「名前: 説明」をtitleとaria-labelに入れる。選ぶ欄と並ぶアイコンのボタンは伸ばさない(`.panel-master-bar select ~ .btn-icon`)。
    **文字を残すもの**: Save・Delete・Stop・Save Version・Finalize等の大事な・取り消しにくい操作、フォームの中の追加(Add Line・Add Feature等。
    同じ画面に＋が並び区別しにくい)、Reload Facts・Reload Columns(同じ行に意味の違う操作が並ぶ)、Make Scenes(場所からまとめて作る。Add Sceneと区別する)。
  - **CastsタブのOpen Editor**(2026-12-11ユーザー決定・実装): 一覧の下の行の末尾に置き、Character Editorを開く(人物そのものはCharacter Editorで直すため)。
    配役を選んでいれば、Charactersタブでその人物を選んだ状態で開く(`mountCharacterEditor`の`characterKey`)。パネルはイベント
    `dramaturgy-editor-open-character-editor`で頼み、`app.js`が開く。Character Editorは主の領域を入れ替えるので、Dramaturgy Editorは閉じる
    (Editメニューから開くのと同じ)。AI Editorに埋め込んだとき(Castingの工程)は出さない(人物はAI EditorのCharactersの工程で直す)。
- **複数ファイルの保存にフォルダ選択(`showDirectoryPicker`)を使わない**(Chromeがホーム等のフォルダを拒否する)。
  サーバー側でZIPにまとめ、`saveBlobToFile`(`showSaveFilePicker`)で1回で保存する。

### Data Viewer(2026-12-17)

- 形式→表示するメソッドの対応表(`data_viewer_panel.js`の`DATA_VIEWERS`)で決める。形式を足すときは1行足す。対応表に無い形式・表示に失敗したファイルはダウンロードの案内。
- DOCX・XLSX・Markdownはブラウザの中で変換する(サーバーに変換の依存を足さない。資料の検索用の`document_reader`は本文だけを取り出すもので、
  見出し・画像・日付の書式が落ちるため表示には使わない)。ベンダリング(`static/vendor/`): docx-preview 0.4.1(JSZip 3.10.2が要る)・
  SheetJS CE 0.20.3(miniの版。npmの`xlsx`は0.18.5で止まり既知の脆弱性があるので、更新も公式の配布元 cdn.sheetjs.com から)・marked 18.4.2。
- CSVはSheetJSに読ませない(先頭の文字で別の形式と推測するため)。`app.js`の`csvToRows`で読む。
- **取り込んだ文書は信用しない**: DOCX・Markdown・HTMLは、`sandbox`(スクリプト無し)とCSP(外部の読み込み無し)の枠の中に出す(`showInFrame`)。
  変換したHTMLを画面に直接入れない。枠には`<base href="about:srcdoc">`を付ける(無いと、目次等の文書の中のリンクで枠がこの画面のURLへ移り、文書が消える)。
- GeoPackageはサーバーがGeoJSONにして返す(`geodata_reader.read_geojson_layers`。Location Editorの補助情報と共通)。表示だけで、編集はしない。

## 9. 人物パネルとCasting(2026-10-02ユーザー決定。人物パネル・企画書の取り込み・Castsタブ・AI EditorのCastingは実装済み)

前提は「世界観が先、作品は後」([overview.md](overview.md))。人物はプロジェクトに登録し、作品はそこから使う。

- **人物パネル**(プロジェクト全体。Treeで作品を選んでいなくても開ける): Characters・Groups・Relationshipsのタブ。
  どの作品からも使われない人物・設定の少ない人物(通行人A等)を、不備として扱わない(警告・必須にしない)。
- **Castsタブ**(当初の呼び名はCastingタブ)は Dramaturgy Editor(作品)に置く。流れは、①人物の設定(人物パネル)→②誰を主役・脇役にするか→③役に合う
  配役の条件→④声の選択(条件に最適な、音声合成のモデルと話者を生成AIに選ばせる)→演者(`Actor`)の決定。Actorの設定もここで行う。
  - 主役・脇役・端役は`Cast.billing`(lead・supporting・minor。2026-10-02)。台詞の無い人物には配役が無い。`Cast`の演じ方・声の性別・言語・訛りが声を選ぶ条件になる。
  - **Charactersタブ(登場人物。2026-12-14ユーザー決定・実装)**: Castsタブの前。人物はプロジェクトのCharacter Poolのもので、作品はそこから
    選んで登録する(`Dramaturgy.characters`の参照)だけ。タブでは登録(Assign)・登録の解除(Unassign)と、Character Editorを開くことだけを行い、
    人物の中身は直さない。**配役のある人物は外せない**(先にCastsタブで配役を消す)。画面で断り、サーバーもモデル定義の組み立て
    (`model_definition_reader._dramaturgy`)で「配役の人物は作品の登場人物に登録されていること」を検査して断る(取り込み・部分YAMLの直接の編集も同じ)。参照の一覧は部分YAMLで丸ごと置き換わるので、
    登録・解除の後の一覧をすべて送る。
  - Castsタブ(2026-10-02実装): 配役の一覧(作品の登場人物から足す)・役の重さ・演じ方・声の条件の編集・削除(演者も消す。台詞が使う配役は参照切れで断られる)、
    演者の声の選択(声の一覧は配役の言語、無ければ作品の言語で絞る。保存すると演者が無ければ作り、提供元・モデルは一覧を取った音声合成の設定)。
  - 声の選択の対象は人物ではなく、音声合成の話者(演者)。担うのはCastingDirectorの`assign_voice`。
  - **`Actor`は音声合成の提供元・モデル・話者を持つ**(文章生成と音声合成は仕事が違うため、「どの生成AIで動かすかはモデルに持たない」
    の例外。4節)。音声合成の設定は、声の候補として複数持てる形にする(当面は1つでよい)。
  - 話者とその特徴の一覧は`core/genai`で提供元から取得する(`SpeechGenerator.list_voices`。Geminiは`GET /v1beta/voices`。性別・声の高さ・訛り・言語・persona・
    説明)。取得の手段が無い提供元では、利用者が自分で調べて入れる(当面は許容)。2026-10-02に確かめた: Geminiは約2,100声(日本語は115声。
    年齢・職業・訛り(大阪弁等)の説明付き)をページに分けて返す。提供元・モデルごとに1時間覚えておき、言語は手元で絞る
    (`core/service/process/genai/voice_catalog.py`。公開APIは`GET /projects/{id}/voices?language=ja`)。
- **企画書との連携**: 企画書の登場人物とプロジェクトの人物を照らし合わせる。
  - 企画書の登場人物がまだ登録されていなければ、新しい人物として登録する(骨組みは作業補助の生成AIで作る。`assistive`)。
  - 登録済みの人物が新しい作品の企画書で抜擢された場合、矛盾があればその理由を示して警告し、キャンセル・統合・置き換えを選ばせる。
    キャンセルしたら、利用者が別の名前にするか矛盾を解消する。矛盾の理由は提示・保存・再確認できる必要がある(仕組みは保留)。
  - 企画書の段階で登場人物が未定(0人)でもよい。
  - 取り込みの細部(2026-10-02ユーザー承認): 同じ人物の判断は名前の完全一致(前後の空白は無視)。取り込んだ人物は作品の登場人物の参照にも加える。
    結果は確認の画面を挟まずに下書きへ入れる(Undo・編集で直す)。生成AIはScriptwriterのタスク`import_proposal_character`(骨組み・統合)と
    `check_character_conflict`(矛盾の確認)で、どちらも作業補助。置き換えは識別子を保ち、経歴・人物関係は残す。

## 10. AI Editor(生成AIと相談しながら作る。2026-10-02ユーザー決定)

- **パネル**: Edit > AI Editor(Treeで選んだ作品が対象)。QIDMのBuild Domain from Referencesと同じく、1つのパネルで
  右側のタブ(工程)を切り替えながら進める(工程ごとに別のボタンやパネルを作らない)。左側に参照する資料とチャット、右側に工程のタブと
  その内容のフォーム(直接直してSaveできる)。最初の工程はProposal(企画書)。
- **今開いているタブ(工程)に、相談相手のエージェントとタスクが結び付く**。対応表はサーバーの1か所(`core/prompt/ai_build/step.py`の
  `BUILD_STEPS`。QIDMの`STEP_PROMPTS`にあたる)。Proposal=Scriptwriterの`draft_proposal`。プロンプトの無い工程(Characters・Casting)は
  タブを並べるが選べない。エージェントは作品のもの(Agentsタブの文面)を使い、いなければプロジェクトのユーザー既定から作る。
  Systemはエージェントの節(`core/prompt/agent_instruction.py`)+工程の指示。生成AIはタスクの役割(`llm_role`)で選ぶ。
- **2つのモード**: 対話(相談しながら、必要なときだけ変える項目を提案。生成AIが空で返した項目は変えない)と、
  ワンショット下書き(要望・資料・今の内容から工程の内容を丸ごと提案。Applyすると丸ごと置き換わり、空の項目は消える)。
- **応答の形**(QIDMと同じ): 返事・提案(工程の内容の全体を返させ、変わる部分をプログラムが部分YAMLにする)・根拠・質問・注意。
  提案は必ず提案の欄に入れさせる(返事の文に書くだけにさせない)。構造化出力の項目はすべて必須にし、無い値は空文字で返させる。
- **提案はApplyするまで作品に入らない**。Applyは編集用の下書き(Dramaturgy Editor・人物パネルと共通)に重ね、Undoは下書きの最後の変更が
  その提案の反映であるときだけ戻す。確定はSave Version。
- **会話は作品ごとに1本**で、各発言はどの工程での発言かを持つ。画面に出す会話と生成AIに渡す履歴は、今の工程の発言だけ。Clearは今の工程の
  会話だけを消す。会話は`project.db`の`ai_build_message`(作品の正本は確定のたびに書き直すので、外部キーで結び付けない)。
  シーンごとの工程(`BuildStep.per_scene`。Scenes・Script・Direction・Translation)は、各発言がどのシーンでの発言か(`scene_id`)も持ち、会話・履歴・Clearはそのシーンの発言だけ
  (2026-10-05)。
  生成AIの呼び出しに失敗したら何も記録しない(送り直せる)。読めない資料は400で、生成AIの失敗(502)と区別する。
- **資料**: 生成AIがその種類をそのまま読めれば添付し、読めなければテキストにして本文に入れる(QIDMと同じ)。
  文字のファイル(CSV・テキスト・Markdown・HTML・JSON・XML。2026-12-16追加)は、読める種類でも添付せずにテキストにする(文字コードを判別し、HTMLは
  スクリプト・スタイルを除くため。`core/genai/rag/document_reader.py`)。HTML・XMLのファイルそのものは必ずダウンロードで返す(中のスクリプトが
  APIと同じオリジンで動かないように)。YAMLは、Datasetのメタデータのファイルと見分けられないので追加できない。
- 右側のフォームは、チャットの更新では描き直さない(Saveしていない入力を消さない)。Apply・Undo・Save・工程の切り替えで描き直す
  (Script・Direction・Translationの入力は描き直しても残る。下のSave All)。ほかの工程でSaveしていない入力があれば、Apply・Undoの前に確かめ、
  送信・一括の下書きの前には先に保存を求める(2026-12-17)。ApplyやUndoが断られたとき・Send to All Scenesが終わったときは、下書きが変わっていないので右側を描き直さない。
- 企画書のフォームは、Dramaturgy EditorのProposalタブと共通の部品(`proposal_form.js`の`ProposalForm`)。
- **企画書の登場人物に、登録済みの人物を使う**(2026-12-28ユーザー決定・実装): 登場人物の追加は「新規キャラクターの追加」(空の行)と
  「既存のキャラクターから追加」(プロジェクトの人物から選ぶ)に分ける。
  - 企画書は人物への参照を持たず、**名前で結び付く**(前後の空白は無視。9節の取り込みと同じ決まり)。名前を書いて一致したときも同じで、行に「登録済み」の印が出る。
  - Proposalの工程では、結び付いた人物の設定(`character_profile`)と、この作品での配役を生成AIに渡す(`proposal.proposal_context`)。
    ほかの人物は渡さない。登録済みの人物は、利用者が求めない限り、外したり名前を変えたりしないよう指示する。
  - 作品の登場人物(`Dramaturgy.characters`)には加えない(加えるのはCharactersの工程・取り込み)。
- **人物の工程は3つのタブに分ける**(2026-10-02ユーザー決定): Characters(Scriptwriterの`create_character`。人物の一覧を作り、
  まとまりと人物関係も大まかに作る)・Groups(`create_character_group`。まとまりの詳細を固める)・Relationships(`create_relationship`。
  人物関係の詳細を固める)。詳細はタブを切り替えて固める。
  - 人物・まとまり・関係はプロジェクト(世界観)のもの。生成AIには登録済みの人物・まとまり・関係と、作品の企画書・登場人物を渡す。
  - 生成AIは識別子を決めず、要素を名前で指す(人物=名前、まとまり=名前、関係=起点・相手の人物と関係の名前)。同じ名前なら更新、無ければ追加。
  - **生成AIには削除させない**(追加と更新だけ。ワンショットでも既存の要素は残す。削除は人物パネルで行う)。空の値では既存の値を消さない。
  - Charactersの工程で出てきた人物は作品の登場人物に加え、新しい人物関係は作品の参照に加える。Charactersの工程のまとまりは
    既存のメンバーを残して足し、Groupsの工程は返したメンバーで置き換える。いない人物を指すメンバー・関係は外して注意を返す。
  - 語尾(`SpeechStyle.endings`)は種類(通常・推測等)ごとに追加・更新する(2026-12-17)。返した種類は例を置き換え、返さなかった種類は残す。
    部分YAMLの語尾の一覧は丸ごと置き換わるので、今の語尾に重ねた全体を書く。特徴のように一覧の全体を返させないのは、変えない種類の
    返し忘れで語尾が消えるのを防ぐため。語尾を消すのは人物パネルで行う。
  - 経歴と人物関係の時期は扱わない(時期の設定が要る。企画書の取り込みと同じ)。
  - 右側は人物パネル(Character Editor)の該当タブを埋め込む(`loadEmbedded`。ヘッダー・タブを隠し、編集用の下書きを共有する)。
  - 提案の部分YAMLは`core/service/process/genai/ai_build_patch.py`、プロンプトは`core/prompt/ai_build/characters.py`。
- **配役の工程はCastingの1つのタブ**(2026-12-08ユーザー決定・実装。2026-10-02にCastingとAuditionの2つに分けたものを統合した): 配役・役の重さ・
  演じ方・声の条件と、条件に合う声を、1回の提案で決める。「声だけ変えたい」という相談も同じタブでできる。
  右側はDramaturgy EditorのCastsタブを埋め込む(`loadEmbedded`)。
  - 統合した理由: 右側が同じ画面で、分けておくと、条件の無い配役でも人物の設定を見ずに声だけを選べてしまった。
  - CastingDirectorの2つのタスク(`cast_character`・`assign_voice`)の文面をどちらも指示に入れる(Agentsタブの文面はそのまま効く)。
    使う生成AIは`cast_character`の役割で決まる。
  - 生成AIは配役を人物の名前で指す(同じ人物の配役があれば更新、無ければ追加)。削除させない。空の値では既存の値を消さない。
    いない人物の配役・決まりに無い値(役の重さ・声の性別)・一覧に無い声・配役の言語と違う言語の声は外して注意を返す。
    配役した人物は作品の登場人物に加える。
  - 生成AIには、企画書・登場人物の設定・今の配役と選んである声・声の一覧を渡す。声の一覧は、作品の言語(Output Language、無ければInput Language)の声。
    **作品の言語・音声合成の設定が無ければ、断らずに配役だけを決めて注意を返す**(一覧の取得の失敗はエラー)。
  - 選んだ声は演者(`Actor`)の話者・提供元・モデルにする(演者がいなければ「<人物>役の演者」を作る)。選んである声は、利用者が求めたときか
    条件に合わなくなったときだけ変えさせる。プロンプトは`core/prompt/ai_build/casting.py`、部分YAMLは`ai_build_patch.cast_patch`。
  - 統合前のAuditionの会話は、画面に出ない(DBには残る。選んだ声は作品に入っている)。
- **あらすじの工程はSynopsisのタブ**(2026-10-05ユーザー決定・実装。Castingの後、Scenesの前): Scriptwriterの`write_synopsis`で、
  作品全体のあらすじ(メタメタストーリー)と、幕ごとの題・あらすじ(メタストーリー)を書く。シーンのあらすじ(プロット)は次のScenesの工程。
  - **更新だけ**: 生成AIは今ある幕を番号(1から。`order`の順)で指し、幕を増やしも減らしもさせない(幕数は利用者がActsタブで決める)。
    無い番号の幕は外して注意を返す。空の値では既存の値を消さない(対話でもワンショットでも)。
  - **配役はあらすじの前に決める**(2026-12-28ユーザー決定・実装。工程のタブもCasting → Synopsis → Scenesの順。以前はScenesの後): 役の重さ・演じ方を踏まえて
    書けるように、SynopsisとScenesの工程に今の配役を渡す。配役が無くても断らない(順は勧めるだけで、強制しない)。
  - 生成AIには、企画書・この作品の登場人物(人物設定)・配役・作品で使う場所・今の作品と幕のあらすじ・幕のシーン(題・場所・あらすじ。食い違わないように)を渡す。
  - 右側はDramaturgy Editorの埋め込み専用のSynopsis(作品のあらすじと全部の幕の題・あらすじを1つのSaveで直す。`loadEmbedded`)。
  - 提案の部分YAMLは`ai_build_patch.synopsis_patch`、プロンプトは`core/prompt/ai_build/synopsis.py`。
- **シーンのあらすじの工程はScenesのタブ**(2026-10-05ユーザー決定・実装。Synopsisの後): Scriptwriterの`write_synopsis`で、シーンごとの題・あらすじを書く。
  - **1シーンずつ書く**(2026-12-16ユーザー決定・実装。Script等と同じ`per_scene`の工程): 全シーンを1回で書かせると、推論と返事の合計が応答の長さの
    上限(8192トークン)に達して止まったため。上でシーンを選び、会話もシーンごと。Send to Current Scene・Send to All Scenes(あらすじのあるシーン)と、
    **Draft All Scenes**(あらすじの無いシーンを順に書き、できるごとに下書きへApply)を置く。
    - 生成AIには全シーンの今の題・あらすじも参考として渡す(流れをつなぎ、重ならないように)。選んでいないシーンの提案は外して注意を返す
      (`ai_build_patch.target_scene_synopsis_patch`。遡り修正と共通)。
    - 右側は、これまでどおりすべてのシーンの一覧。シーンの選択は描き直さずに一覧の中のそのシーンを見せる(未保存の入力を保つ)。未保存の入力があれば、
      全シーンへの送信・一括の下書き・まとめての反映は先に保存を求める。
    - 「すべてのシーンを直して」のような発言も1シーンずつ届くので、このシーンに当てはめて書かせ、書く範囲の断りは書かせない。
    - 提案はシーンをidで指すので、台詞・配役が変わった後もApplyできる(`scene_base`を付けない)。
    - 1シーンずつにする前のScenesの会話(シーンを持たない)は、画面に出ない(DBには残る)。
  - **更新だけ**: 生成AIは今あるシーンを「第N幕のシーンM」(どちらも1から。`order`の順)で指し、シーンを増やしも減らしもさせない
    (シーンは利用者がScenesタブ・AI EditorのScenesのInsert Scene・Make Scenesで作る)。無い番号の幕・シーンは外して注意を返す。空の値では既存の値を消さない。
  - 場所・描く時期・状況は変えさせない(生成AIには参考として渡す)。ほかに企画書・登場人物・作品で使う場所・作品と幕のあらすじを渡す。
  - 場所は住所・案内すること(`instruction`)・事実(`description`)を渡す(Synopsisの工程も同じ。`synopsis.location_lines`)。
    シーンの場所の「案内すること」は、そのシーンで人物が聞き手に案内する内容としてあらすじに入れさせ、「事実」と食い違う内容を書かせない。
  - 右側はDramaturgy Editorの埋め込み専用の`scene_synopsis`(すべてのシーンの題・あらすじを1つのSaveで直す)。
    上の欄(Act・Position・Title)のInsert Sceneでシーンを挿入する(2026-12-11ユーザー決定・実装。Scenesタブと同じ挿入の規則)。
    保存していない題・あらすじの入力があれば、確かめたうえで同じ直接編集で一緒に保存する(描き直すと入力が消えるため)。
    生成AIの提案は作るときに番号をシーンのidに置き換えて部分YAMLにする(`ai_build_patch.scene_synopsis_patch`)ので、挿入の後にApplyしても正しいシーンに当たる
    (提案の表示の番号だけが古くなる)。
  - 提案の部分YAMLは`ai_build_patch.scene_synopsis_patch`、プロンプトは`core/prompt/ai_build/scene_synopsis.py`。
- **読み上げ台本の工程はScriptのタブ**(2026-10-05ユーザー決定・実装。Scenesの後): Scriptwriterの`write_dialogue`で、**1シーンずつ**台詞
  (`Scene.script`の話者と台詞の並び)を書く。演出付きの原稿(`Scene.elements`。Director)は扱わない(後で別の工程にする)。
  - 右側の上でシーンを選ぶ(既定は最初のシーン)。会話もシーンごとに分ける(上の「会話は作品ごとに1本」)。
  - **話者は配役済みの人物だけ**: 生成AIは人物の名前で指し、配役にいない人物の行・空の行は外して注意を返す(画面に出す提案も、反映する行だけ)。
    作品に配役が無ければ断る(Castingの工程を先に)。
  - 提案は、そのシーンの**台詞の全体**(対話でもワンショットでも)。Applyは今の行を順に書き換え(識別子を保つ)、余った行は消し、足りない行は足す。
  - **演出付きの原稿があるシーンは断る**(原稿の台詞は`Line`を識別子で参照するので、置き換えると食い違う)。
  - 生成AIには、作品と幕のあらすじ・前のシーン(あらすじと台詞の終わり5行)・次のシーンのあらすじ・対象のシーンの設定(場所の案内すること・事実、
    時期・状況・あらすじ)・話せる人物(配役の演じ方と人物設定)・今の台詞を渡す。長さは利用者の指定に従い、無ければシーンの想定再生時間(下)、それも無ければ台詞全体で350字程度
    (旧来の台詞の生成の既定と同じ)。台詞にト書き・話者の名前・括弧書きの動作を書かせない。
  - 右側はDramaturgy Editorの埋め込み専用の`script`(選んだシーンの行を、話者(配役)・台詞・削除で並べ、行を足してSave)。
    各行の「+」でその行の上に新しい行を挿入する(2026-12-10ユーザー決定・実装。ScenesタブのScriptも同じ)。
    シーン全体と行ごと(話者の下)に、文字数と読み上げの時間の目安を出す(2026-12-10ユーザー決定・実装。350字=1分で換算、空白・改行は数えない。
    `dramaturgy_editor_panel.js`の`SCRIPT_CHARS_PER_MINUTE`)。
  - **シーンごとの提案は、作った後にそのシーンの台詞・原稿・作品の配役が変わっていたらApplyを断る**(2026-12-10実装)。提案の部分YAMLは
    台詞・配役をkeyで指し、keyは下書きを書き出すたびに振り直される(台詞を挿入すると後ろの行のkeyがずれる)ため、古い提案を重ねると
    演出が別の台詞に付く。提案を作ったときのシーンの内容を`reply_json`の`scene_base`に残し、Applyで比べる(`ai_builder._scene_fingerprint`)。
  - **対話では今の台詞を原文として直す**(2026-12-16): 「内容は維持して口調と矛盾だけを直す」指示で、あらすじから書き直された(温泉の話題が丸ごと
    あらすじの話題に替わった)ため、指示を「今の台詞を直すとき」と「台詞を新しく書くとき」に分けた。直すときは、指示に当たる語句だけを替え、行の数・
    順番・話題を変えず、あらすじは矛盾を見つけるためだけに使い、あらすじとの過不足は直さずに注意へ書かせる。新しく書くのは、台詞が無いときか
    利用者がはっきり求めたときだけ。元の行が残っていない・元に無い行はプログラムが調べて注意にする(`ai_build_patch._rewrite_warnings`)。
    ワンショットはこれまでどおり新しく書く。
  - **1行の単位**(2026-12-16ユーザー決定・実装): 1行は2〜3文、140字程度。同じ人物が続けて話すときも、この長さで行を分ける。生成AIに指示し、
    新しく書いた台詞で210字を超える行は、プログラムが文の切れ目で分ける(`ai_build_patch.split_long_line`。言葉は変えない)。対話で今の台詞を
    直すときは行の数を変えず、利用者が求めたときだけ分ける。
  - **想定再生時間**(2026-12-16ユーザー決定・実装): シーンの任意の属性`expected_minutes`(分。0より大きく60以下)。350字=1分で台詞全体の文字数の目安に
    換算して生成AIに渡す。空なら既定の350字。優先順は、利用者の発言の指定 → 想定再生時間 → 既定。対話で今の台詞を直すときは、利用者が長さを
    合わせるよう求めたときだけ使う。既定より長いシーンは、応答の長さの上限も1字あたり2トークン増やす(`ai_builder._max_output_tokens`)。
    欄は「想定再生時間を追加」のボタンで開く(`scene_duration.js`)。置く所はDramaturgy EditorのScenesタブ(General・Script・シーンの挿入)、AI Editorの
    Scenes・Script、Location Editorのシーンの詳細と属性テーブル(列)。
  - **話す割合**(2026-12-28ユーザー決定・実装): シーンの任意の属性`speech_shares`(配役ごとの%。整数)。割合は行の数ではなく**台詞の文字数**で数え、
    想定再生時間から換算した文字数を添えて生成AIに渡す。
    - 指定の無い配役は「おまかせ」(残りの割合の中で生成AIが配分)。1つも指定が無ければ、これまでと同じ。
    - **0%の人物はそのシーンに登場しない**: 「話せる人物」から外し、Scenes・Scriptの両方で、その場にいる人物として書かせない(ほかの人物が話題に出すのはよい)。
      返ってきた台詞もプログラムが外す。すでにある台詞は消さず、画面で知らせる(対話でそのまま返ってきた行も残す)。
    - **話せる人物が1人だけなら、100%に固定する**(作品の配役が1人だけのとき・ほかの全員が0%のとき)。固定は値として保存せず、使うときに決める
      (後で配役が増えても、古い100%が残らないように)。
    - 合計の検査: 100%を超えるのはサーバーが断る。全員に指定して100%に満たないのは画面が断る。サーバーは断らず、比を保って100%に直して使う
      (配役を消した後に、ほかの編集までできなくならないように)。全員が0%なら台詞を書くときに断る。
    - 対話で今の台詞を直すときは、利用者が割合を合わせるよう求めたときだけ使う(想定再生時間と同じ)。
    - 決まりは`core/prompt/ai_build/speech_share.py`と、画面の`scene_speech_share.js`。置く所はDramaturgy EditorのScenesタブ(General・Script)とAI Editorの
      Scenes・Script。Scriptには指定と実際の割合を並べて出す。配役を消すと割合も消し、作品のコピーでは引き継ぐ。
  - 提案の部分YAMLは`ai_build_patch.script_patch`、プロンプトは`core/prompt/ai_build/script.py`。
  - **Draft All Scenes**(2026-12-08ユーザー決定・実装): 台詞の無いシーンを順に、1シーンに1回のワンショットで書かせる(画面側のループ。全シーンを
    1回で書かせると応答の長さの上限に達するため)。左の入力欄の要望と選んだ資料を全シーンに使う。
    - 対象は台詞も演出付きの原稿も無いシーンだけ(上書きしない)。**できるごとに下書きへ自動でApplyする**(次のシーンに前の台詞の終わり5行を渡すため)。
    - 失敗(502)したシーンは飛ばして最後に示し、もう一度押せば残りだけを書く。設定の誤り等(400)・接続の失敗・3回続けての失敗では止める。
      Stopは今のシーンが終わってから止める。別のパネルに移っても続き、終わると結果が残る(2026-12-17ユーザー決定。
      処理の間は編集をロックするので、ほかの画面の編集とぶつからない。8節「生成AIの処理中のロック」)。
    - Directionにも同じものを置く(2026-12-08ユーザー決定・実装。ボタンの名前はDraft All Directions)。対象は、台詞があって演出付きの台詞が
      1つも無いシーン。工程ごとの違いは`ai_build_panel.js`の`AI_BUILD_BATCH_STEPS`。
  - **Save All**(2026-12-08ユーザー決定・実装。Script・DirectionとDramaturgy EditorのScenesタブ): Saveしていない台詞・原稿の入力を、すべてのシーン
    まとめて下書きに保存する。**入力はシーン・タブ・パネルを切り替えても残す**(`scene_edits.js`の`SceneEdits`。ページを閉じるまで)。
    - 未保存か保存済みかを常に示し、変わっていなければSaveを押せなくする(Draft All Scenesの後に、保存済みのシーンを1つずつSaveさせてしまったため)。
    - 訳文も言語ごとに同じ仕組みで覚える(2026-12-17。`SceneEdits`の工程名は`translation/<言語>`)。ScenesタブのTranslateの訳は、頼んだシーン・言語の
      未保存の入力に入るので、待つ間に言語・シーン・画面を切り替えても、別の所に混ざらず、失われない。翻訳の方針の欄は覚えない。
    - 入力を始めた後に下書きの同じ所が別の操作で変わったら、古い入力は使わずに知らせる。未保存の入力があれば、Draft All Scenes・CSVは先に保存を求め、
      Save Versionは保存してから確定するかを確かめる。Revertで、そのシーンの入力を捨てる。
- **演出付きの原稿の工程はDirectionのタブ**(2026-10-05ユーザー決定・実装。Scriptの後。音声合成の直前の最後の工程): Directorの`direct_scene`で、
  **1シーンずつ**、台詞の1行ごとに演出付きの台詞(`Scene.elements`の`Dialogue`。台詞・配役と対応付ける)を作る。音声はこの原稿から作る。
  - 項目: 音声にする文(`text`)・演出(`direction`の感情・速さ・後の間)。ト書き・話し方・強弱は作らない(2026-12-28。8節の音声の共通設定)。
  - **音声にする文には、音声合成の感情タグ(旧来の原稿の生成と同じ18種。`direction.AUDIO_TAGS`)だけを挿ませ、台詞の文言は変えさせない**。
    感情タグを除いた文が台詞と違えば台詞のまま使い、一覧に無いタグは外して、どちらも注意を返す。
  - **訳文は作らない**(2026-10-06ユーザー決定。翻訳はStageManagerの担当で、ScenesタブのTranslationで言語ごとに作る)。今の訳文は残す。
  - 感情は音声合成への指示なので英語(声の質・年齢感・訛り等の声の基準は書かせない)。速さはSlow・Moderate・Fast、後の間はShort・Medium・Long。
  - 提案はシーンのすべての台詞の演出。演出を返さなかった台詞は今の原稿を残し、原稿が無ければ台詞のままの原稿を作る(音声に全行が要るため)。
    原稿のある台詞は識別子を保って丸ごと書き換える(空の値は消す)。無い番号は外して注意。台詞の無いシーンは断る。
  - 応答の長さの上限は16384+台詞1字あたり3トークン(2026-12-16ユーザー決定・実装。`ai_builder._max_output_tokens`)。Geminiは推論も出力の上限に
    数えるため、8192では長いシーン(18行・約2250字)が続けて途中で切れた。
  - 効果音・環境音・BGMは扱わない(モデルに中身の属性がまだ無い)。
  - 原稿ができたシーンの台詞はScriptの工程で書き換えられない(上)。右側の**Clear Direction**で原稿(演出付きの台詞)を消すと書き直せる。
  - **作品のすべてのシーンのリセット**(2026-12-15ユーザー決定・実装。`scene_reset.js`): Dramaturgy EditorのScenesタブは**Reset…**で種類
    (台詞・演出付きの原稿・訳文)を選び、AI EditorのScript・Direction・Translationの工程は**Reset Script/Direction/Translation**でその工程の分を消す。
    結び付くものも消える(台詞→原稿と訳文、原稿→訳文。訳文は原稿の台詞ごとに持つため)。訳文はすべての言語の分。台詞以外の要素・シーンの題と
    あらすじ・翻訳の方針は残す。編集用の下書きへの変更で(確定済みの版には前の内容が残る)、消す種類の未保存の入力も捨てる。音声は消さない
    (RecordingタブのReset Recordings)。
  - 右側はDramaturgy Editorの埋め込み専用の`direction`(台詞ごとの欄。原稿の無い台詞は「未演出」)。
  - 提案の部分YAMLは`ai_build_patch.direction_patch`、プロンプトは`core/prompt/ai_build/direction.py`。
  - 音声はこの原稿から、Dramaturgy EditorのRecordingタブで作る(8節)。
- **訳文の工程はTranslationのタブ**(2026-12-14ユーザー決定・実装。Directionの後): StageManagerの`translate`で、**シーンごと・言語ごと**に訳文
  (`Dialogue.translations`)を作り、確かめて直す。直訳で文化的に不自然になることがあるため(TEST_PROJECT_01では、案内役が客を「お父さん」と呼ぶ台詞が 'Hey, Dad!' になった)。
  - 右側はDramaturgy Editorの埋め込み専用の`translation`(ScenesタブのTranslationと同じ欄。言語の選択・翻訳の方針・台詞ごとの訳文)。言語は右側で選び、
    会話・一括処理はその言語に合わせる(`translation-language-changed`)。工程の定義は`BuildStep.per_language`で、送る・読む・消すときに`language`が要る。
    **会話は言語ごとに分ける**: 会話の記録の工程の名前を「translation:言語」にする(`project.db`の表の形は変えない)。
  - ワンショットはシーンのすべての台詞を訳す。対話は**利用者の指示(カスタム指示)で今の訳文を確かめ、直す台詞だけを提案する**。Applyはその言語の訳文だけを
    書き換え(ほかの言語は残す)、原稿の無い台詞は台詞のままの原稿を作って訳文を付ける(`ai_build_patch.translation_patch`。ScenesタブのTranslationのSaveと同じ)。
  - **Translate All Scenes**: その言語の訳文の無い台詞があるシーンを、1シーンずつワンショットで訳して下書きに入れる(Draft All Scenesと同じ仕組み)。
  - 全シーンへの指示は、シーンごとの工程に共通の**Send to All Scenes**(下記)で送る(当初のCheck All Scenesを置き換えた)。
  - プロンプトは`core/prompt/scene_translation.py`(ScenesタブのTranslationと共通)。**言葉の意味だけでなく、訳す言語の文化圏の習慣・感じ方も含めて考える**
    指示(2026-12-14ユーザー決定。**作品に特有の例は本体の指示に書かない**。作品ごとのことは翻訳の方針・カスタム指示で伝える)と、作品と聞き手(企画書のログライン・企画意図・対象地域)・話す人物の関係(呼び方・口調)・
    **言語ごとの翻訳の方針**を渡す。対話では今の訳文も渡す。
- **チャットの送り先は「今のシーン」と「全シーン」**(2026-12-14ユーザー決定・実装): シーンごとの工程(Scenes・Script・Direction・Translation)では、チャットの
  下に**Send to Current Scene**(右で選んだシーンだけ)と**Send to All Scenes**を並べる(シーンごとでない工程はSendのみ)。Send to All Scenesは、
  入力欄の1つの指示を、今のモード・選んだ資料で、**今の工程で作ってあるシーンに1シーンずつ**送る。**作られていないシーンは飛ばす**(Scenes=あらすじがある、Script=台詞か原稿が
  ある、Direction=演出付きの原稿がある、Translation=選んだ言語の訳文がある。`aiBuildSendAllTarget`)。**提案は反映せずに集め**、右側の結果の一覧で
  シーンごとか「すべて反映」で反映する(指示が強く効きすぎたときに気づけるように)。送った指示は入力欄から消す(各シーンの会話に残る)。
  - **別の画面に移っても続く**(2026-12-16実装、2026-12-17に共通の仕組みへ。8節「生成AIの処理中のロック」): 処理と結果はパネルの外
    (`ai_build_panel.js`の`AiBuildJob`)が持つ。AI Editorを開き直すと、その工程が開いて結果が出る(結果はCloseかページを閉じるまで)。
  - まとめての反映は、断られた提案(作った後にシーンの台詞が変わった等)を飛ばして残りを続け、断られたものを示す。
  まだ作っていないシーンを作るのは、工程ごとのDraft All Scenes/Directions・Translate All Scenes。
- **言語ごとの翻訳の方針**(2026-12-14ユーザー決定・実装): `Dramaturgy.translation_notes`(言語と方針の文。同じ言語は1つ)。作品の一部として
  下書き・確定・版・モデル定義YAMLに入る(`project.db`の表`dramaturgy_translation_note`。DBへの影響は表1つ。作品の外のファイルに置く案は、版に残らないので採らなかった)。
  部分YAMLでは一覧ごと置き換える。ScenesタブのTranslationとAI EditorのTranslationの右側で、言語を選んで直す(空にするとその言語の方針を消す)。

## 11. 台本からの遡り修正(2026-12-10ユーザー決定・実装)

台本(Script)を見ているうちに、あるシーンのやり取りを別のシーンへ部分的に移す等の手直しをすると、先にOKを出したシーンのあらすじ・
幕や作品のあらすじ・配役・人物・企画書と食い違う。**今の台本を正とし**(何を変えたかは直した利用者が一番わかっているので、版との差分は
取らない)、上の工程をエージェントに順に今の台本へ合わせさせる。

### 決まったこと(2026-12-10ユーザー決定)

- **始め方**: Toolsメニューの項目から始める(保存のたびに自動で調べることはしない。生成AIの費用がかかるため)。
- **確認は1工程ずつ**: 工程ごとに提案を見て、Apply(下書きに入る)か見送るかを選んでから次の工程へ進む。確定は今までどおりSave Version。
  利用者が却下した工程で遡るのを止め、止めた所の食い違いは注意として残す。
- **遡る範囲**: 自動で直すのは作品の中の工程(Scenesのあらすじ → Synopsis(幕・作品のあらすじ) → Casting)まで。
  - Characters・Groups・Relationshipsはプロジェクト全体のもの(ほかの作品も使う。9節「世界観が先、作品は後」)なので、食い違いの指摘と
    修正の提案だけにし、利用者が明示して選んだときだけ反映する。
  - Proposal(企画書)はProducer(利用者)の意図なので自動では書き換えない。食い違いは「企画からの変更」として**変更の記録**に残す(既定。
    12節の制作報告書に載る)か、企画書の修正案を出させるかを利用者が選ぶ(台本を正とするので「台本を戻す」は選択肢に置かない)。
- **対象のシーン**は利用者が選ぶ(直した元と先の両方。全シーンも選べるが、シーンの数だけ生成AIの費用がかかる)。
- シーンのあらすじの段階では食い違いの事前の確認をしない(Scriptwriterが台詞と比べ、合っていれば「変更なし」と返す)。幕・作品のあらすじの後に
  1回だけ、Researcherが上の工程(配役・人物系・企画書)に直す所があるかを確かめ、無い工程は飛ばす。
- 画面を離れても処理は続き、意図・提案・手で直した内容は残る(2026-12-17。戻ると続きから)。
- **進み具合は保存しない**(ページを閉じると消える。Applyした内容はその都度下書きに入る。やり直せば、直し済みの所は「変更なし」と返る)。
- メニューは`Tools > Reconcile from Script...`。
- **指示を出すのはProducer(利用者)**(4節。Directorは演出のエージェントの職能)。

### 指示の伝え方(2026-12-10)

- 利用者が知っていること(直したシーンと、その意図。例:「シーン3の口論をシーン5へ移した」)は、最初に1回だけ伝えてもらう: 直したシーンを
  選び、意図を書く(任意)。意図は**原文のまま全工程のエージェントに渡す**(エージェントからエージェントへ言い換えて伝えない。伝言ゲームで
  意図がずれるため)。
- 各工程のエージェントへのプロンプトは同じ形: 役割とタスク(Agentsタブの文面)/利用者の意図(原文)/今の台本と、1つ下の工程の確定済みの内容
  (正として扱う)/今の工程の内容/返すもの(提案・理由・上の工程へ伝えること・利用者に確かめたいこと)。上の工程は「下で何が変わったか」の
  要約を受け取るが、利用者の意図は常に原文で読む。
- 分担: Researcher(`check_consistency`)が先に各工程の食い違いを調べ(作品は書き換えない)、食い違いの無い工程は飛ばす。Scriptwriterが
  シーン・幕・作品のあらすじと人物系の修正案、CastingDirectorが配役の修正案。直した台詞の演出は、下の工程としてDirectorが付け直す。
- 常に守る方針(「企画書は変えない」等)は、その回の意図ではなく、エージェントの規則(Agentsタブ)に置く。

### 実装(2026-12-10)

- 画面は`static/reconcile_panel.js`(`<reconcile-panel>`)。Start(シーンと意図)→ Scenes → Synopsis → Check → 食い違いのあった所だけ
  (Casting・Characters・Groups・Relationships・Proposal)→ Done(変更の記録に残す)。**各工程はPropose(Check)を押したときだけ生成AIを呼ぶ**
  (Skipなら呼ばない)。Stopで終わりへ。未保存の台詞・演出の入力があれば始めさせない(下書きの台本を使うため)。
- 提案は記録しない(`ai_build_message`も使わない。DBへの影響を小さくするため)。`POST .../drama-drafts/{id}/reconcile`が提案と
  `base_revision`(下書きの履歴の番号)を返し、画面は提案を見せて**手で直したり項目を外したりしてから**`.../reconcile/apply`で送り返す。
  サーバーは戻った提案から部分YAMLを作り直し(AI Editorの各工程と同じ`ai_build_patch`)、その間に下書きが変わっていれば断る。
- 応答の形はAI Editorの各工程のもの(Scenes・Synopsisは上の工程へ伝える`upstream_note`を足した型)。プロンプトは
  `core/prompt/script_reconcile.py`(台本は正・変えない、食い違う所だけ直す、合っていれば「変更なし」)。Scenesで対象外のシーンへの提案は外す。
- Applyした工程の`upstream_note`(無ければ変わった所)を、次の工程の「下の工程で変えたこと」として渡す。Checkの食い違いは、その工程の
  「Researcherが示した食い違い」として渡す。Checkには台本から数えた配役ごとの台詞の量・話すシーンを渡し、演出付きの原稿が台詞と食い違う
  対象のシーン(原稿の無い台詞・感情タグを除いた文が違う)も返す(DirectionタブでClear Directionしてから付け直す)。
- 人物系のApplyはボタンを`Apply to Project`にし、確かめてから反映する。企画書は`Add to Change Log as Proposal`(既定)で食い違いを終わりの
  変更の記録へ入れ、`Propose Revision`のときだけ修正案を作らせる。
- 既定のエージェントにタスクを足した: Scriptwriterの`reconcile_with_script`、CastingDirectorの`reconcile_casting`(Researcherの
  `check_consistency`の説明に台本との食い違いを足した)。既存のプロジェクトのユーザー既定には無いが、工程の指示だけで動く。
  生成AIは作品作り用(`llm_role`)。
- 処理は`core/service/process/genai/script_reconciler.py`。

## 12. 変更の記録と制作報告書(2026-12-10・11ユーザー決定・実装)

- 企画書は当初の意図として残し、企画からの変更は理由とともに**制作報告書**に載せる(11節で企画書を自動で書き換えないことの受け皿)。
- 「なぜ変えたか」は作品を比べても分からないので、その場で**変更の記録**に残す: 遡り修正(11節)で利用者が書いた意図と、反映した内容を自動で
  記録する。利用者が手で足し・直すこともできる(遡り修正を使わずに方針を変えた場合のため)。
- **DBへの影響は最小限にする**: 変更の記録と報告書は`project.db`に表を足さず、プロジェクトのフォルダにJSONで置く(作品ごと。zipの持ち運びにも入る)。
- 報告書は**工程に応じて第1報・第2報…**と版を重ねる(内部はJSON。前の報からの変化も書ける)。
- 出力は**Markdown**(後から図等を足せるため)。
- 比べる「企画書の段階」の既定は、企画書が入った最初の確定版(版の写しから取り出す)。別の版も選べる。
- **章**(2026-12-11ユーザー決定): 1.基本情報/2.案件概要/3.業務進捗状況(中途の報告)または制作工程の実施実績(最終報告)/4.企画書との整合性/
  5.前回の報告書からの差分/6.行政側への確認・協議事項(利用者が入力。無ければ章ごと省略)。
  - 各章は、システムが作品から集めた事実(表・一覧)と、文章からなる。**文章は章ごとに、生成AIに書かせるか自分で書くかを選ぶ**(チェックボックス)。
    生成AIは集めた事実だけを材料にする。
  - 基本情報の固定項目(業務名・発注者・受注者・契約期間・担当者)は作品ごとに1回入れて使い回す(`reports/<作品のid>/profile.json`)。
- **報告書の扱い**(2026-12-11ユーザー決定): いつでも「New Report」で作り、段階(企画・人物・シーン構成・台本・演出・翻訳・録音・最終報告)を選ぶ。
  最終報告は3章を実施実績にする。**Finalize(発行)するまでは直せ、発行したら固定**し、次の報告書の「前回からの差分」の比較元にする。
  **発行の前でも下書きとしてPDFでダウンロードできる**(出力はMarkdownとPDF)。置き場所は`Edit > Report Editor`(Treeで選んだ作品。変更の記録の一覧・編集もここ。2026-12-11にDramaturgy EditorのReportタブから移した)。
- 作る順番は、遡り修正(変更の記録を作る)→制作報告書。
- 変更の記録(2026-12-10実装): `<プロジェクト>/reports/<作品のid>/change_log.json`(形は`core/schema/formats/change_log.py`。見出し・意図(原文)・
  シーン・反映した内容・企画書との食い違い・source=reconcile/manual/comparison)。書き込みは一時ファイルから置き換える。API は`/projects/{id}/change-log`
  (一覧・追加・書き換え・削除)。遡り修正のDoneで、利用者が確かめて直してから記録する。Report EditorのChange Logで一覧・追加・編集・削除。
- 制作報告書(2026-12-11実装):
  - ファイルは`reports/<作品のid>/report_NNN.json`(形は`core/schema/formats/production_report.py`。段階・状態・報告日・集めた事実`facts`・章の文章と
    書き手・協議事項・発行したときの基本情報の写し)。基本情報の固定項目は`profile.json`。下書きは1つだけ(番号を飛ばさないため)。
  - **事実は確定した正本(最新の版)から集める**(未確定の下書きの変更は入れない。画面はSave Versionしてから「Reload Facts」を促す)。
    進み具合(企画書の項目・登場人物・配役・シーンのあらすじ・台本・演出・言語ごとの翻訳・録音)、版の履歴、変更の記録、企画書との整合性
    (基準の企画書と今の企画書の項目ごとの違い・登場人物の増減、変更の記録の理由)、前回の発行済みの報告書との差分を集める
    (`core/service/process/edit/production_report_editor.py`)。
  - 出力は、報告書をブロック(見出し・段落・箇条書き・表)にしてからMarkdownとPDFにする(`core/infra/io/production_report_writer.py`。
    PDFは台本のPDFと同じ書体。下書きは各ページに「下書き(未発行)」)。各章は文章のあとに事実の表・一覧。
  - 章の文章を生成AIに書かせるのは、チェックした章だけを1回の送信でまとめて(Researcherの`write_report`。材料は事実のMarkdownだけ。
    `core/prompt/production_report.py`・`core/service/process/genai/report_writer.py`)。文体の既定は「である調」(ResearcherのAgentsタブで変えられる)。
  - 画面は`static/report_editor_panel.js`(`<report-editor-panel>`の中に`<production-report-view>`)。ボタンを押した時点の入力を先に取ってから描き直す(描き直すと入力が消えるため)。
    **画面の基本情報はMarkdownの文字列でなく項目と内容の表で出す**(2026-12-12ユーザー指摘「Markdownだと見にくい」。APIの`basic`=`[{label, value}]`。
    行は出力と同じ`production_report_writer.basic_rows`。Markdownは出力の形であって、画面の表示には使わない)。
    各章のCollected Facts(集めた事実)も同じく、APIは出力と同じブロックの並び(`facts`=`ProductionReportBlock`の一覧。段落・小見出し・
    箇条書き・表)を返し、画面は表・箇条書きで出す(2026-12-12)。
    基本情報の固定項目の編集は、Basic Infoの見出しの横の歯車(2026-12-12ユーザー指摘。一覧の下より分かりやすい)。
    画面の文字列は翻訳ファイルのキー`report.*`(8節「画面の言語」。2026-12-12に多言語化の最初のパネルとして移した)。章を生成AIに書かせる
    チェックは、生成AIのアイコン+Draft(日本語は「下書き」)。報告書の中身(基本情報の表の行・事実・章の文章・出力)は報告書の言語(日本語)の
    まま。章の見出しが報告書での章の名前と違えば(英語の画面)、報告書での名前を説明として横に添える。
- **企画書と今の作品の比較**(2026-12-16ユーザー決定・実装): 遡り修正をしなくても、いつでも企画書との違いを調べ、変更の記録に残せるようにする。
  Report EditorのChange Logの上の行の`Compare with Proposal...`(企画書と比較...)から始める。
  - **作品も企画書も書き換えない**(記録するだけ)。利用者が選んだ違いだけを、直した文と理由を付けて記録する(`source=comparison`、1つの違いに1件)。
    **変えた理由は利用者が書く**(生成AIに推測させない)。
  - 比べる作品は最新の確定版。基準の企画書は、企画書の入った最初の確定版(既定。報告書の「企画書との整合性」と同じ)か、今の企画書(最新の確定版)。
  - **段階的に比べる**(2026-12-16ユーザー指示): シーン(1シーンずつ。あらすじだけか、台本もか)→ 作品のあらすじ → 幕のあらすじ(1幕ずつ)→ 登場人物 →
    サマリ。**各段階にはその段階で比べる内容と、企画書の関係する項目だけを送る**(全シーンの内容をまとめて送らない・ほかの段階の内容を付けない)。
    登場人物の段階の位置(サマリの直前)は実装で決めた。
  - **サマリ**は、各段階の結果だけを生成AIに渡して整理させる(作品の中身は送らない): 複数の段階に出た同じ違いを1件にまとめ、該当箇所を並べる。
    サマリの送信が膨らまないよう、各段階の違いは短い文で3つまで、`covered`も3つまでと指示し、企画書の側の文は重ねて送らない。
    変更の記録に足せるのはサマリの違いだけ。記録済みの変更の見出しを渡し、同じ違いを二度挙げさせない。
  - 違いの種類は3つ: 企画と違う(`differs`)・企画にあるが作品に無い(`missing`)・作品で加わった(`added`)。企画書に無いことを詳しくしただけのものは違いとしない。
    各段階は作品の一部しか見ないので`missing`を挙げさせず、代わりに「描かれている企画書の内容」(`covered`)を返させ、サマリがそれを合わせて判断する。
    一部のシーンしか比べなければ`missing`は挙げない(サーバーも外す)。
  - **途中経過は一時的に保存する**: `reports/<作品のid>/proposal_comparison.json`(作品ごとに1つ。`core/schema/formats/proposal_comparison.py`)。1段階終わるごとに書き、
    止めても・失敗しても・ページを読み込み直しても、残りから続けられる。新しい比較を始めると置き換わり、Discard Comparisonで消える。比べる版は始めたときの
    ものに固定する。進行は画面が1段階ずつ頼み、報告書エディタを閉じると今の段階で止まる。選択と書きかけの理由は、記録するまで保存しない。
  - 応答の長さの上限は16384(Geminiは推論も上限に数え、8192では推論だけで使い切って途中で切れた。2026-12-16)。
  - 遡り修正のCheckは流用しない(台本を正として上の工程の直す所を探すもので、目的が違う)。担当はResearcher、タスクは同じ`check_consistency`。
  - `core/prompt/proposal_comparison.py`・`core/service/process/genai/proposal_comparator.py`・`/projects/{id}/proposal-comparison`(GET=途中経過、
    `/options`=選べるもの、POST=始める、`/stage`=1段階の比較、`/record`=記録、DELETE=捨てる)・`static/proposal_comparison.js`。

## 13. 用語辞書(2026-12-14ユーザー決定・実装)

目的は2つ: 架空のアイテム・地名等を作品をまたいで使い回すことと、表記の読み(特に日本語の漢字の読み)の基礎情報を集めること。
多言語で、表記と呼び方が違うものを扱えるようにする(日本語を念頭に置く)。

- **持ち主はProjectで、全作品に一律で効く**(作品ごとの参照・上書きは持たない)。
- **作品モデルの版(下書き→版)には入れない**。`project.db`の独立した表で、Term Editorから直接保存する(Saveですぐに確定)。
- **見出し(`Term`。言語に依存しない概念)→ 言語ごとの表記(`TermForm`)→ 表記の読み(`TermReading`)の3層**
  (`core/model/drama/term.py`。表は`term`・`term_form`・`term_reading`、[database_design.md](database_design.md) C節)。
  - 読みは表記に付ける(ルビと同じ考え方。「但馬」という文字列に対して決まる)。異表記には読みが無くてもよい。
  - 言語ごとに代表の表記(`is_preferred`)を1つ、表記ごとに既定の読み(`is_default`)を1つ。保存の前に整える(無ければ最初、複数なら最初)。
  - 読みは文脈で変わるもの(「日本」=にほん/にっぽん)のため複数持てる(`context`)。読みの書き方(`scheme`。かな・ローマ字・IPA・ピンイン・
    粤拼・ハングル・発音の綴り直し)を持ち、音声合成の提供元に合わせて置き換え・指示・SSMLのphoneme等を使い分けられるようにする。
  - 同じ表記の別の見出し(同形異義語。「上手」=じょうず/かみて)は許し、エディタで知らせる。本文から自動では決めない。
  - 見出しの種類(`kind`)は固定の一覧(`TermKind`: place・person・organization・item・creature・event・concept・other)。
  - **アクセントは見送り**(2026-12-14ユーザー)。将来に備えて`term_reading.accent`(TEXT)の列だけ持つ(言語ごとに記法が違うのでTEXT。
    使い始めるときに`scheme`と組で解釈を決める)。画面には出さない。
  - 説明(`description`)は生成AIに渡す、メモ(`note`)は渡さない。
- **読みは辞書に集める。人物・場所とはidで結ばず、文字で照合する**(2026-12-14ユーザー了承)。辞書は版の外、人物・場所は版の中にあるため、
  idで結ぶと下書きで消した人物への参照が宙に浮く。`Character.reading`はモデルから外して辞書へ移す(未実装。[open_tasks.md](open_tasks.md))。
- **プロジェクトをまたいだ共有はしない**。CSVの書き出し・取り込み(`core/infra/io/term_csv_converter.py`)と、レジストリにある別のプロジェクトの
  辞書の取り込みで受け渡す。
  - CSVは1行=1つの読み(読みの無い表記は読みの列を空にして1行)。列は`term_id`・`kind`・`description`・`note`・`language`・`form`・
    `is_preferred`・`scheme`・`reading`・`is_default`・`context`・`accent`。見出しの列は見出しの最初の行に書く。`term_id`が同じ行は1つの見出し、
    `term_id`が空で`kind`のある行は新しい見出し、どちらも空の行はすぐ上の見出しの続き。BOM付きUTF-8で書き出し、UTF-8とCP932を読む。
  - 取り込みは、見出しごとの状態(新規・更新(同じid)・変更なし・**表記が同じ**(idは違うが、ある言語の代表の表記が同じ))を見せてから反映する。
    表記が同じ見出しは、取り込む側で上書き(今のidを保つ)・今のまま・両方残すから選ぶ(選ぶまで反映しない)。表記のidは取り込むたびに付け直す。
- **台本からの収集(Collect from Script)**(2026-12-14ユーザー): 作品の台本を作業補助の生成AI(タスク`extract_terms`。エージェントに
  属さない処理)に読ませ、固有名詞と思われる言葉を種類・読み・短い説明つきの候補にする(`core/prompt/term_extraction.py`・
  `core/service/process/genai/term_extractor.py`)。辞書は変えず、候補を見た利用者が行ごとに直してApply(1つ)・Apply All(外していない残り全部)
  で見出しにする(台本の言語の代表の表記と、読みがあれば既定の読み)。
  - **1回の依頼で読むのは1シーン**(シーンの題と「人物: 台詞」。`POST /terms/extract`は`scene_id`を取る)。作品全体は画面がシーンを1つずつ
    順に頼み、進み具合を見せ、Stopで止められる(読み終えたシーンまでの候補を見せる)。範囲は作品全体か幕を選ぶ。シーンが1000を超えても
    1回の依頼は長くならない。同じ言葉は画面で1つにまとめ、出てくるシーン・回数を足し合わせる。失敗したシーンは注意に残して先へ進み、
    生成AIの上限(429)は待って送り直し、次も失敗する見込みが高ければ止める(2026-12-17。8節「生成AIの処理中のロック」)。
  - 読むのはDramaturgy Editorの編集用の下書き(あれば。まだ版にしていない台詞も拾う)、無ければ確定した作品モデル。
  - 台本に無い言葉(生成AIの作り事)は外して注意にし、辞書にその言語の表記で載っている言葉は外して名前を返す。種類が一覧に無ければother。
  - 読みの書き方は台本の言語で決める(ja=かな、zh=ピンイン(広東語=粤拼)、ko=ハングル、ほか=発音の綴り)。
  - 2026-12-14: 作品の台本(約9千トークン)を1回で送ると、**推論(thinking)が出力の上限8192トークンを使い切り**、本文が0トークンのまま
    切れた(Geminiは推論も出力の上限に数える)。シーン単位にしたうえで、それでも出力が切れたら台詞を半分に分けて送り直し、1行でも切れれば
    400で断る。送った量の記録(`GENAI usage`)に推論のトークン数(`thinking_tokens`。Geminiのみ)を足した。温度は0.2。
- **本文の中で読みが当たる所を探す**(2026-12-14。`core/service/process/edit/term_reading_finder.py`。台本の本文は変えない)。
  音声合成の前の読みの置き換え(下)の土台。語ごとに順に置き換える方式は、置き換えた後の文をまた探すので、二重の付与(「七釜（しちかま）（しちかま）温泉」)と、
  短い表記が長い表記を割る誤り(「但馬（たじま）牛」)が、探す順番しだいで起きる(TEST_PROJECT_01の台本で、素朴な方式は32行を壊した)。そこで:
  - **左から1回だけ走査し、各位置で一番長い表記を取る**(表記を長い順に並べた1つの正規表現。選択肢は左から試すため)。取った範囲の中で
    短い表記は探さない。読みの無い表記も範囲は押さえる(より短い表記で割らない)。
  - **既にある読みの注記を保護する**。注記を除いた文で探し、一致した範囲の中・直後に注記があれば付け足さない(人が書いた方を優先し、
    辞書と読みが違えば知らせる。かなとカタカナ・空白の違いは同じとみなす)。直前の注記は前の語のもの。
  - 注記の括弧は全角`（）`と半角`()`(混在も可)。中身は読みの書き方の文字に限る(かな・ハングル・IPA・ラテン文字)ので「（笑）」「(2026年)」は
    注記にしない。感情タグ`[...]`は括弧に含めず、語の境にする(またいで探さない。タグの中も探さない)。
  - 同じ表記で読みが違う見出し(同形異義語)は決めずに知らせる。読みは表記ごとの既定の読み。
  - 本文の全角・半角の違い(「ＫＡＺＡＯ」と「KAZAO」)は同じとみなしていない。読みの文字だけの括弧書き(「（えーと）」)も注記とみなす。
- **音声合成の前に、用語辞書の表記を読みに置き換える**(2026-12-15ユーザー決定・実装)。
  - **台本は変えず、音声合成に渡す直前に毎回組み立てる**(`ReadingFinder.spoken`。`scene_recorder.record_scene`が台詞ごとに通す)。
  - **括弧で添えずに、読みに置き換える**(「七釜温泉」→「しちかまおんせん」)。括弧の中を読み方の指定と受け取るかは音声合成しだいで、
    表記と読みを両方読むおそれがあるため。漢字が減る分の、アクセントのわずかな不自然さは受け入れる。
  - 人が書いた注記があれば、その読みを使い、注記ごと置き換える(「七釜（ななかま）」→「ななかま」。辞書と違っても人の方)。表記の途中にも
    注記があるときは、表記の全体が注記で覆われていれば読みをつなぎ(「但馬（たじま）牛（うし）」→たじまうし)、注記の無い残りがあれば辞書の読み。
    同形異義語も、注記があれば決まる。
  - 決まらない語(注記の無い同形異義語・読みの無い表記)は表記のまま。辞書に無い語の注記(「国宝（こくほう）」)は、どこからが表記か
    分からないので、括弧ごとそのまま渡す。
  - 置き換えるのは、読みを本文の中に置いてもそのまま読める書き方(かな・ハングル・発音の綴り)の言語だけ。読みはその書き方のものだけを使う。
    ピンイン・粤拼の言語(zh・yue)は置き換えない(漢字の代わりに置くとローマ字として読まれる)。訳文を読む言語も、辞書にその言語の表記があれば同じ。
  - Recordingタブのシーンごとに、置き換える語(一覧の`readings`。「表記→読み」)を出す(課金せずに確かめられるように)。
  - TEST_PROJECT_01(日本語167行)では89行を置き換え、人が書いた注記(「但馬高原植物園（たじまこうげんしょくぶつえん）」等)は二重にならなかった。
- 画面: Edit > Term Editor(Character Editorの下)と、TreeのProject > Term Dictionary(`term_editor_panel.js`)。操作のボタン
  (Collect from Script...・Export CSV・Import CSV...・Import from Project...)は、Dramaturgy EditorのScenesタブと同じく本文の上の行に並べる。
  HTTPは`/projects/{id}/terms`(GET一覧・POST作成・PUT/DELETE `/{term_id}`・GET `/csv`・POST `/import`・POST `/extract`)。
- 辞書の使い道のうち、執筆と翻訳の指示への用語の受け渡しは未実装([open_tasks.md](open_tasks.md))。

## 14. 作品の分析(2026-12-16ユーザー指示・実装)

`Tools > Analyze Dramaturgy`(ツール > 作品の分析)。Treeで選んだ作品の台本の量と再生時間を、数値(合計のカード・表)と横棒のグラフで見せる。
タブはBy Scene(シーンごと)・By Act(幕ごと)・Production Time(制作時間。下の節)。**読むだけ**で、作品も下書きも変えず、生成AIも呼ばない。

- 値は4つに分ける: 文字数(空白・改行を除く)、**目安の時間**(文字数から。350字=1分。Scriptタブ・台本のPDFと同じ)、**想定再生時間**(シーンに利用者が
  設定した`expected_minutes`。10節)、**実再生時間**(Recordingタブで生成した音声のファイルの長さ)。
- 想定・実再生時間の合計は値のあるシーンだけを足し、そろっていなければ件数を添える(例: `0:25 (1/2)`)。実再生時間と目安の差は、台詞のあるシーンの
  音声がすべてそろった行だけに出す(欠けたまま比べると短く見えるため)。
- 編集用の下書きがあればその内容、無ければ確定した版を読む(Recordingタブの音声は下書きの原稿から作るため)。音声の言語は選べる。目安は制作の言語の台本から。
- 音声の長さは保存せず、開くたびに`ffprobe`で読む(`core/infra/io/audio_duration_reader.py`。ファイルの更新日時と大きさを鍵に覚える)。音声は作品の版と
  結び付かないので、録音の後に台本を直しても、差からは区別できない。
- グラフはライブラリを使わずHTML/CSSで描く(`static/drama_analysis_panel.js`)。色は値の種類で決め(`app.css`の`--chart-script`・`--chart-recorded`。色覚の違いと
  コントラストを検証した組)、想定再生時間は縦の印。グラフに出す値はすべて下の表にもある。
- 処理は`core/service/process/production/drama_analyzer.py`、APIは`GET /projects/{id}/drama-analysis`。

### 制作時間の概算(2026-12-28ユーザー指示・実装)

Production Time(制作時間)のタブ。**生成AIを呼んだ時間の合計**で、手作業の編集・返事を読む時間は含まない。作業の種類ごとに、実測と推定を分けて出す。

- **実測**: 作品のために生成AIを呼ぶ処理は、送信の部分を`usage_recorder.recorded_usage`で囲み、作品のid・タスク・送信の数・時間・成否を`project.db`の
  `genai_usage`に残す(**新しい処理を足すときも囲む**。タスクは`production_time_estimator.CATEGORIES`のどれかに入れる)。提供元に依存しないよう、
  生成器の中でなく呼ぶ側で測る。上限で待った時間と失敗した送信も、制作にかかった時間なので含める。記録に失敗しても生成AIの返事は捨てない。
- **推定**: 記録を始める前の分は、残っているAI Editorの対話の数と、記録の無い音声の台詞の数に、1回あたりの平均の時間を掛ける(平均はプロジェクトの
  記録から。5回に満たなければ`server.log`から求めた既定の値)。消した対話・録り直す前の音声・遡り修正・比較・報告書は跡が無く数えられないので、短めに出る。
- `server.log`は読まない(作品のidが無く、消えることもあるため)。
- 処理は`core/service/process/production/production_time_estimator.py`、応答は`drama-analysis`の`production_time`。
