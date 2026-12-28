# 実装済みの範囲

2026-12-12時点。

## 動くもの

APIサーバー(`scripts/server/start.sh`)とWeb GUI(`apps/AIDC-Console`)による作品作り(企画書 → 人物 → あらすじ → 配役と声 → 台本 →
演出付きの原稿 → 訳文 → 音声。[overview.md](overview.md)「制作の流れ」)。各画面の実装は下の節。

- 2026-12-12、旧来の制作の流れ(`main.py`。テキストの作業ファイルで、あらすじ → 台詞 → 原稿 → 音声を通すスクリプト)を、それだけが使う
  プロンプト・工程・旧来のモデル(`_legacy_drama.py`)と一緒に削除した(同じ工程がGUI・公開APIにそろったため。ユーザー決定。
  [architecture.md](architecture.md) 5.1節)。共通に使う人物設定の文章は`core/prompt/character_profile.py`へ移した
  (テストは`tests/core/test_character_profile.py`)。

## 作品とエージェントのモデル(クラスと属性のみ、2026-09-30)

- `core/model/drama/`(作品)と`core/model/agent/`(参加者)に、[model_design.md](model_design.md)のクラスと属性を定義した。
  構成は2026-10-01にユーザーが承認した。機能(メソッド)はまだ無い。
- `core/model/`は純粋なモデルだけにした。旧来の制作の流れが使うものは外へ移した: 旧`core/model/drama.py`→`core/schema/formats/_legacy_drama.py`(2026-12-12に削除)、
  旧`core/model/project.py`は旧来の`Project`として移した後、2026-10-01に削除した。空の`core/model/factory.py`は削除した。
- モデル定義YAML(作品の側): `core/model/drama/factory.py`(`build_*`)・`core/schema/formats/dramaturgy_definition.py`・
  `core/infra/io/model_definition_reader.py`・`model_definition_writer.py`。1ファイルでも分割した複数のファイル(シーンごとのプロット・台詞・原稿も別のファイル)でも読み書きでき、
  識別子を保って往復できる(2026-09-30。形は2026-10-01承認。[model_design.md](model_design.md))。テストは`tests/core/test_model_definition_io.py`。
  公開API(`drama_draft`の取り込み・書き出し)から使う。
- `apps/sample_data/`: 作品ごとのディレクトリに分けた(2026-10-01ユーザー)。`令和但馬道中膝栗毛/`はサンプルの人物・プロット・配役を分割方式のモデル定義YAMLにしたもの(旧来のサンプル`apps/sample_project`から変換。元は2026-10-01に削除)。`ハチ北スキー場ガイド/`は企画書(`proposal`)だけを持つ作品(2026-10-01、ユーザー提供の企画書のテキストから)。同じディレクトリの`ハチ北スキー場.kml`は場所の雛形の形に整理した地図(2026-10-02。ユーザー提供のKMLとリフト施設概要表から。2026-10-02にユーザーがGoogle マイマップでLocation 2つとSiteFlow 7本を描き足した。Location 11・SiteFlow 7(`direction`は空)・補助情報)。同じディレクトリの`location_hatchikita.gpkg`は、そのKMLを場所の雛形のGeoPackage(`location_template.gpkg`と同じ表)に流し込んだもの(2026-11-25。表は変えず、補助情報は形で`reference_point`・`reference_line`・`reference_polygon`に分け、KMLのフォルダ名と全属性(空の値も)を`description`に「分類: <フォルダ名>」に続けて「属性名: 値」の行で書いた)
  (2026-09-30、10-01。作品は`drama/`、エージェント(演者)は`agent/`。直下の`project.yaml`はプロジェクトの見本(モデル定義ではない)。場所・台詞・原稿は空の骨組み。変換で見つかった構造上の問題は
  [model_design.md](model_design.md)「サンプルデータ」)。
- 人物・人物関係は作品の外(持ち主はProject。今は読み込み結果`ModelDefinition`の`characters`・`relationships`に仮置き)。作品は参照で持つ(2026-10-01)。
- モデル定義YAMLの識別子と参照(2026-10-01): すべてのエンティティが`id`と`key`を持ち、参照は`{ref: key}`。書き出しは`key`を種類と通し番号で振る。
- エージェント(2026-10-01改訂): 抽象クラス`BaseAgent`と`AgentTask`(役割・性格づけ・厳守事項・禁止事項・タスク。既定は職能のクラス)。
  Producerは削除。作品が所有し(`Dramaturgy.agents`)、モデル定義YAMLは`dramaturgy.agents:`に職能ごと(`actors`は`cast`・`voice_name`も。
  分割では`agents.yaml`)。DBは`agent`・`agent_task`のテーブル。省略した項目は職能の既定、書き出しは全文。
- エージェントの既定(2026-10-02): システム既定`core/default/agents/<職能>.yaml`(正本。7職能)と、プロジェクトのユーザー既定
  `<プロジェクト>/user_default/agents/<職能>.yaml`(Actor以外の6職能。作成時に複製、無ければ使うときに複製)。職能のクラスは既定の文面を
  持たない。読み込みと補完は`core/infra/io/agent_default_reader.py`、ユーザー既定は`core/infra/store/agent_default_store.py`。
  公開API・HTTP`agent_default`(`GET /projects/{id}/agent-defaults`・`PUT .../agent-defaults/{職能}`・`POST .../agent-defaults/{職能}/restore`)。

## 企画書(`Proposal`、2026-10-01)

- `core/model/drama/proposal.py`の`Proposal`(企画書)・`ProposalCharacter`(企画書の登場人物)。`Dramaturgy.proposal`(作品に1つ)。
  モデル定義YAMLは`dramaturgy.proposal`、DBは`proposal`・`proposal_character`のテーブル、部分YAMLでは`proposal.characters`を丸ごと置き換える。
- 企画書のYAMLは、Dramaturgy EditorのProposalタブの`Import from YAML`でフォームに読み込める(2026-10-01)。

## 作品モデルのDB(2026-10-01)

- `project.db`に、作品モデル(`core/model/drama`)の正本・版・下書きを置く([database_design.md](database_design.md))。
  正本は下書きの確定でだけ変わり、確定のたびに版が1つできる。下書きはApply・直接編集・取り込み・Undoの履歴を持つ。
- モデル定義YAMLに`dramaturgies:`(作品の一覧)を足し、プロジェクトの作品モデル全体を1つのYAMLで読み書きできる
  (`ModelDefinition.dramaturgies`・`temporal_nodes`・`locations`、`model_definition_to_yaml`)。`ModelDefinition.dramaturgy`は作品が1つのときだけ使える。
- 原稿の台詞の空の状況(`situation: {}`)を書き出しで省かないようにした(省略=シーンの状況と区別する)。
- `apps/sample_data/令和但馬道中膝栗毛/drama`を取り込んで確定し、正本から読み直した作品モデルが元と同じになることを確かめた(テスト)。
- 部分YAMLの重ね合わせ(2026-10-01): Apply・直接編集・取り込みは、変えたい部分だけのモデル定義YAMLを下書きに重ねる
  (`core/infra/io/model_definition_patch.py`。規則は[database_design.md](database_design.md))。取り込みは`replace`で全体を置き換えられる。
- 公開API・HTTP(2026-10-01): `drama_model`(正本・版の一覧・版の写し。読むだけ)と`drama_draft`(下書きの作成・一覧・中身・履歴・
  取り込み(本文・サーバーの手元のパス)・Apply・直接編集・Undo・確定・破棄)。エンドポイントは[database_design.md](database_design.md)。

## Web GUI(AIDC Console、2026-10-01)

- 場所と移動(2026-10-02): `Location.geometry`(WKT)と`SiteFlow`(場所の間の移動)、作品の`locations`・`site_flows`(参照)。
  project.dbはGeoPackageとしても読め、`location`・`site_flow`をQGIS・GDALで開ける(テストでogrinfoから確かめる)。
  Dramaturgy EditorにLocations(場所の編集・移動の向き・Make Scenes・場所の削除(シーンのある場所は断る。どこからも参照されなくなればプロジェクトからも消す。2026-12-12))とScenes(シーンの一覧・編集・挿入・削除)のタブ。
  Scenesタブと地図の画面のシーンの一覧は、あらすじ(Synopsis)の無いシーンを薄いピンクで示す。
  テストは`tests/core/test_site_flow.py`。ハチ北のサンプルは`drama/locations.yaml`(Location 11・SiteFlow 7)を作品が参照する。
- 配役と声(2026-10-02): `Cast.billing`(主役・脇役・端役)、`Actor`の`tts_provider`・`tts_model`、声の一覧(`core/genai`の
  `SpeechGenerator.list_voices`、`GET /projects/{id}/voices`)。Dramaturgy EditorのCastsタブ(配役・演じ方・声の条件・演者の声)と、
  AI EditorのCastingの工程(`cast_character`・`assign_voice`。配役と声を1回の提案で決める。2026-12-08にAuditionの工程を統合)。テストは`tests/api/test_ai_build_casting.py`・`tests/core/test_cast_actor.py`。
- 場所の地図の取り込み(2026-10-02): KML・KMZ・GeoPackageを作品ごとに取り込む(LocationsタブのImport KML / GeoPackage...、
  `POST .../drama-drafts/{draft_id}/import-geodata`)。補助情報は作品に割り当てたDataset(GeoPackage)になる。書き出しはまだ無い。
  テストは`tests/api/test_geodata_import.py`・`tests/core/test_geodata_reader.py`。
- 他の作品からの場所の取り込み(2026-12-17): LocationsタブのImport from Another Dramaturgy...で、同じプロジェクトの他の作品の場所を選び、
  その間の移動と一緒に複製する([architecture.md](architecture.md) 8節)。テストは`tests/gui/test_console_location_import.py`。
- 作品のコピー(2026-12-17): Edit > Copy Dramaturgy...で、Treeで選んだ作品を、台詞・原稿・訳文・シーンのあらすじを除いて写し、別の作品を作る
  (人物を替えて作り直すため。[architecture.md](architecture.md) 8節)。テストは`tests/api/test_dramaturgy_copy.py`・
  `tests/gui/test_console_dramaturgy_copy.py`。
- 地図の上での場所の編集(2026-10-02): Edit > Location Editor(`apps/AIDC-Console/static/location_map_panel.js`。Leaflet 1.9.4・
  Leaflet-Geoman(無料版)2.20.2を`static/vendor/`にベンダリング。背景は地理院タイル(標準・淡色・写真)とOpenStreetMap)。面を描くとLocation、
  線を描くとSiteFlow(頂点をクリックして描く)、形の編集・移動・削除、属性の入力、移動の向きの矢印、形の無い場所への面の描き足し(Draw Shape)。
  補助情報のDatasetは表示だけ(黒。面はConvert to LocationでLocationにできる。2026-12-11)。保存は`GET`・`POST .../drama-drafts/{draft_id}/map`(地図の取り込みと同じ規則で下書きに入る)。
  テストは`tests/api/test_location_map.py`(画面はPlaywrightで確かめた。自動テストは無い)。
  2026-12-11: 右の欄のLocations/Site Flowsの切り替え(プルダウン)、「シーンの順」(場所の無いシーンを含む)と「シーンの無い場所」の一覧、
  シーンの無い場所の灰色の点線、一括追加(Make Scenes)・個別追加(挿入か、場所の無いシーンへの割り当て)・シーンから外す
  ([architecture.md](architecture.md) 8節)。headless Chromeで、各操作の結果の下書き、未保存の変更(名前の変更・描いたばかりの場所)の先のSave、
  一括追加の並び(移動を辿った順)、地物を選んだときの一覧の切り替えを確かめた。
  同日、画面を「左の一覧 | 地図 | 右の詳細」の3列にし(左右の幅はドラッグで変える)、開いている間はアプリのTreeを隠す(Show Treeで出せる)。
  シーンの行を選ぶと右にScene(題・あらすじの編集、場所の割り当て・付け替え・外す)。headless Chromeで、Treeの隠す・戻す、境目のドラッグ、
  シーンの題・あらすじの保存、場所の付け替えと地図での強調を確かめた。
  同日、ヘッダーの下にツールバー(アイコンだけのImport KML / GeoPackage...・Fit All)。ツールバーの見た目と構文はheadless Chromeで確かめた(取り込みの操作は画面では未確認)。
  2026-12-12: ツールバーに背景地図の不透明度のスライダー(ブラウザに覚える)。headless Chromeで、覚えた値からの開始・すべての背景地図への反映・ダブルクリックで100%を確かめた。補助情報の層を黒に戻した。
  同日、属性テーブル(ツールバーのAttribute Table。3列の代わりにScenes・Site Flows・Locationsの表を出し、セルを直接直す。文字は折り返す。保存はヘッダーのSave)。形の無い場所・移動の属性の変更が保存されなかった不具合も直した。偽のサーバーの応答でheadless Chromeを通し、表の切り替え・直した内容の保存(地図の保存・形の無い場所の部分の直接編集・シーンの直接編集)・地図への戻りを確かめた(実際のサーバーでは未確認)。
  同日、SceneとLocationの行き来を英語のボタン(Edit Location・Edit Scene)にし、左の列の一覧をそれぞれスクロールさせ、上下の境目のドラッグで高さを
  分けるようにした。headless Chromeで、シーン29件で左の列がスクロールしないこと、境目のドラッグ、描き直しでスクロールの位置が保たれることを確かめた。
  同日、SceneにDelete(Dramaturgy Editorと同じ規則)。headless Chromeで、場所の有無それぞれのシーンの削除と番号の詰め直しを確かめた。
- シーンの並べ替え(2026-12-11): Move Up / Move Down(幕の中だけ)はシーンの一覧の直下(ScenesタブはAdd Sceneと並べ、一覧はその中でスクロール。
  地図の画面は「シーンの無い場所」との境目の手前)、Move To(幕をまたげる)はシーンの詳細(ScenesタブのPlot・地図の画面のScene)。
  [architecture.md](architecture.md) 8節。headless Chromeで、両方の画面での上下・幕をまたぐ移動、幕の先頭・末尾でボタンが押せないこと、
  幕をまたいでも台詞・演出付きの原稿・訳文がシーンに付いたまま動くこと、動かしたシーンが選ばれたままであることを確かめた。
- GISの汎用ライブラリ`core/gis/`(2026-10-02): `core/infra/io`の`geometry_wkt.py`・`geopackage.py`と、`geodata_reader.py`のKMLの読み取りを移し、
  GeoJSONとの変換と点を含む面の判定を足した。テストは`tests/core/test_gis_geometry.py`・`tests/core/test_gis_independence.py`。
- 場所の雛形(2026-10-02): `apps/AIDC-Console/templates/location_template.kml`・`location_template.gpkg`(Location=面・SiteFlow=線・それ以外=補助情報。
  説明は同じディレクトリの`README.md`、設計は[future_design.md](future_design.md)「LocationとSiteFlow」)。作品モデル・project.dbへの組み込みと取り込みは下の項目。

- `apps/AIDC-Console/`(ビルド不要の素のHTML/CSS/JS)。APIサーバーが`/app/`で配信する(`scripts/server/start.sh`の後に
  `http://127.0.0.1:8100/app/`。`/`は`/app/`へ転送する)。QIDM Consoleの共通部分を複製して直したもの([qidm_reuse.md](qidm_reuse.md))。
- 画面: 上にメニューバー(`Project`・`Edit`・`Tools`・`Connection`)、左にTree、右にパネルの入れ物(main-area)。QIDMにあったPropertiesの区画は置かない。
- メニュー: Project(作成・開く・取り込み・書き出し・保存・別名で保存・閉じる・Base Folder・Project Settings(当初Preferences。ProjectパネルのGeneralタブ)・Exit)、
  Edit(New Dramaturgy・Dramaturgy Editor | Location Editor・Character Editor・Report Editor | AI Editor。|は区切り線)、Tools(Reconcile from Script)、
  Connection(接続・接続テスト・切断)。2026-12-11: Build with AIをAI Editorに改名、Report EditorをDramaturgy EditorのReportタブから独立させ、
  Toolsを新設してReconcile from Scriptを移し、パスの更新をProjectパネルのOverviewタブ(Path・Update Path...)に移した。
- ボタンとメニューのアイコン(2026-12-11): Lucideのアイコン(`static/vendor/lucide/`。用途の名前のSVGを
  `scripts/console/build_icon_sprite.py`で`icons.svg`にまとめる)。ボタン・メニューの項目・確認の画面のボタン・接続状態のバッジは
  アイコン+文字、行の「×」「+」とMove Up / Move Downはアイコンだけ。同時にボタンの表示名を用語のきまりに揃えた([architecture.md](architecture.md) 8節)。
  headless Chromeで、各パネルを開いてJSのエラーが無いこと、スプライトに無いアイコン名が無いことを確かめた。
- 一覧の下のボタンの行(2026-12-11): Dramaturgy EditorのCasts・Locations・Acts・Reportの一覧を、Scenesタブと同じく一覧の中だけで
  スクロールし、追加等のボタンを下の行に固定する形に揃えた(`masterWithBar`。AI EditorのCastingも同じ部品なので揃う)。Report Editor、Character Editor(AI EditorのCharacters・Groups・Relationshipsも)、ProjectパネルのDatasetも同じ。
- Tree: `Project`(Project Overviewを開く。子に`Character Pool`=Character Editorを開く)・`Dramaturgies`(正本の作品の一覧。選ぶとDramaturgy Editor)・`Datasets`
  (Datasetの一覧。選ぶとData Viewer)。作品の中(Act→Scene・人物等)の並びはまだ無い。
- Character Pool(2026-12-14): TreeのProjectの下に`Character Pool`の枝(Character Editorを開く)、EditメニューのCharacter Editorを先頭に置き
  作品の画面と区切り線で分けた。Dramaturgy Editorに**Charactersタブ**(登場人物。Character Poolからこの作品への登録・解除とCharacter Editorを
  開くことだけ。配役のある人物は外せない。サーバーも、登録していない人物の配役を断る)。画面のテスト(英語・日本語)で、配役のある人物を外せないこととTreeの枝を確かめる。
  [architecture.md](architecture.md) 8・9節。
- Dramaturgy Editor(`dramaturgy_editor_panel.js`、2026-10-01): Propertiesタブ(題・あらすじ・入力/出力の言語・作品の削除)と
  Actsタブ(幕の一覧と題・あらすじ。追加・削除、削除すると残りのorderを詰める)。New Dramaturgyは題・幕数・言語から作品を作って確定する。
  保存の仕組みは[architecture.md](architecture.md) 8節。
  Proposalタブ(企画書。題・キャッチコピー・ログライン・企画意図・対象地域・あらすじ・登場人物(名前と説明の行を追加・削除))も置いた。
  Agentsタブ(2026-10-02改訂): 作品のエージェント(Actor以外)の一覧と、名前・役割・性格づけ・厳守事項・禁止事項・タスクごとの文面の編集。
  足りない職能はタブを開いたときにユーザー既定から読み込む。Reset to User Default・Save as User Default・Reset to System Default。
  New Dramaturgyはユーザー既定の6職能を必ず入れる。
  Proposalタブの`Import from YAML`は、企画書のYAML(最上位の`proposal:`か、モデル定義YAMLの`dramaturgy.proposal`)をフォームに読み込む
  (下書きにはSaveで入る。知らない項目があれば断る)。
- パネル: Project Overview(Overview・Summary・Generative AI・Datasetのタブ。Datasetの追加はPDF・DOCX・XLSX・CSV・テキスト・Markdown・HTML・JSON・XML)、
  Data Viewer(2026-12-17に、対応するすべての形式を画面で見られるようにした。PDFはブラウザの表示、DOCXは体裁・画像・表のまま、XLSXはシートのタブと表
  (日付・数値は書式のとおり、セルの結合も)、CSVは表、Markdownは整形、JSONは字下げ、テキスト・XMLは文のまま、HTMLはスクリプトと外部の読み込みを止めた表示、
  GeoPackageは地図と層ごとの属性の表(`GET .../datasets/{file_id}/map`。地図の形と表の行は互いに選べる))。表は5000行・200列まで。作りは[architecture.md](architecture.md) 8節「Data Viewer」。
- 人物パネル(`character_editor_panel.js`、Edit > Character Editor、2026-10-02): プロジェクトの人物・まとまり・人物関係を編集する
  (Characters・Groups・Relationshipsのタブ。作品を選ばなくても開ける。名前だけで登録できる。使われている人物・人物関係は削除せず、使われている所を示す。
  経歴・人物関係の時期は、下書きにある時期から選ぶだけ)。Dramaturgy Editorと同じ編集用の下書き(`editor_draft.js`に共通化)を通し、Save Versionで確定する。
  CharactersタブのImport from Proposalで、作品を選んで企画書の登場人物を取り込む(名前が同じなら同じ人物。未登録はImport=骨組みから登録、
  登録済みはCheck=矛盾の確認→Cancel・Merge・Replace、矛盾が無ければAdd to Dramaturgy。取り込んだ人物は作品の登場人物の参照にも加わる)。
  生成AIはScriptwriterのタスク`import_proposal_character`・`check_character_conflict`(作業補助)。処理は`core/service/process/genai/character_importer.py`、
  プロンプトは`core/prompt/character_import.py`、APIは`POST /projects/{id}/drama-drafts/{draft_id}/character-import`(と`/check`)。矛盾の理由は今は保存しない。
  headless Chromeで、手元のllama.cpp(Gemma 4 26B-A4B)による取り込み・矛盾の確認・キャンセル、名前だけの人物の追加、同名の拒否、まとまり・人物関係の表示、
  使われている人物関係の削除の拒否、Save Versionを確かめた(手元の生成AIでは1回に約3分かかった。[known_issues.md](known_issues.md))。
- AI Editor(`ai_build_panel.js`、Edit > AI Editor、2026-10-02): 生成AIと相談しながら作品を作るパネル([architecture.md](architecture.md) 10節)。
  左に参照する資料・チャット(Dialogue/One-shot Draft)、右に工程のタブ(Proposal・Characters・Groups・Relationships・Casting・Synopsis・Scenes・Script・Direction・Translation)と
  その内容(企画書のフォーム、人物パネル・Dramaturgy Editorの該当タブを埋め込んだもの)。人物の工程(2026-10-02)は追加と更新だけで削除しない。
  Gemma(`gemma-4-31b-it`)で、企画書から人物4人・まとまり・向きのある関係6つを作れることを確かめた(約90秒)。
  提案は会話の中に変わる項目を出し、Apply・Undo。Clear・Save Version。会話は作品ごとに保存し、パネルを開き直すと続きから。
  処理は`core/service/process/genai/ai_builder.py`、プロンプトは`core/prompt/ai_build/`、会話は`core/infra/store/ai_build_store.py`、
  APIは`ai_build`(`GET /projects/{id}/ai-build/steps`、`GET|POST|DELETE .../ai-build/{工程}/messages`、`POST .../ai-build/messages/{id}/apply|undo`)。
  企画書のフォームはDramaturgy Editorと共通(`proposal_form.js`)。headless Chromeで、生成AIを決まった応答に差し替えたサーバーにより、
  対話・ワンショット・Apply・Undo・フォームの直接の保存・Save Version・開き直し・Clearを確かめた。
- 企画書の登場人物に既存の人物を指定(2026-12-28): 「新規キャラクターの追加」と「既存のキャラクターから追加」。AI EditorのProposalの工程で、登録済みの人物の
  設定とこの作品での配役を生成AIに渡す。工程の順はCastingをSynopsisの前に移し、Synopsis・Scenesにも配役を渡す([architecture.md](architecture.md) 10節)。
  テストは`tests/api/test_ai_build.py`・`test_ai_build_synopsis.py`・`tests/gui/test_console_proposal_characters.py`。本物の生成AIではまだ確かめていない。
- AI EditorのCharactersの工程で語尾の追加・更新(2026-12-17): 種類ごとに重ね、返さなかった種類は残す。提案の中身にも語尾を出す。
  Reconcile from Scriptの人物の工程も同じ形を使うので、語尾を直せる。テストは`tests/api/test_ai_build_world.py`・`tests/gui/test_console_endings.py`。本物の生成AIではまだ確かめていない。
- AI EditorのSynopsisの工程(2026-10-05): Scriptwriterの`write_synopsis`で、作品全体のあらすじと、今ある幕の題・あらすじを書く
  (幕は番号で指し、増減しない。空の値では消さない)。右側はDramaturgy Editorの埋め込み専用のSynopsis([architecture.md](architecture.md) 10節)。
  テストは`tests/api/test_ai_build_synopsis.py`。headless Chromeで、生成AIを決まった応答に差し替えたサーバーにより、タブの切り替え・ワンショット・
  提案の表示・Apply(右側のフォームに反映)・フォームの直接の保存を確かめた。本物の生成AIではまだ確かめていない。
- AI EditorのScenesの工程(2026-10-05): Scriptwriterの`write_synopsis`で、今あるシーンの題・あらすじを書く(幕・シーンの番号で指し、増減しない。
  場所・時期・状況は変えない。空の値では消さない)。右側はDramaturgy Editorの埋め込み専用の`scene_synopsis`([architecture.md](architecture.md) 10節)。
  テストは`tests/api/test_ai_build_scenes.py`。headless Chromeで、Synopsisと同じ手順を確かめた。本物の生成AIではまだ確かめていない。
- AI EditorのScenesの工程を1シーンずつに(2026-12-16): Scriptと同じく、シーンの選択・シーンごとの会話・Send to Current/All Scenes・Draft All Scenes
  (あらすじの無いシーンを順に)。全シーンを1回で書かせると応答の長さの上限で止まったため([architecture.md](architecture.md) 10節)。
  テストは`tests/api/test_ai_build_scenes.py`と`tests/gui`(headless Chrome、生成AIは偽物)。本物の生成AIではまだ確かめていない。
- Send to All Scenesを、別の画面に移っても続くようにした(2026-12-16。メニューバーのバッジ・Stop・開き直したときの結果。[architecture.md](architecture.md) 10節)。
  `tests/gui`で確かめた。
- 生成AIの応答を待つ間・終わった後の画面の不具合の修正(2026-12-17): 訳文が別の言語・シーンに混ざる・消える(訳文も未保存の入力として覚える)、
  Report Editorで選んだ報告書と中身が食い違う、人物の取り込みの完了で編集中の入力が消える、ReconcileのApplyの失敗で手で直した文が消える、
  用語の収集が枠の外のクリックで消える、Send to All Scenesの送信中に「送り終わりました」と出る・終わると右側の入力が消える、提案のApplyが確認なしに
  入力を消す、Recordingの失敗の原因が読めない・止めても成功の通知になる。`tests/gui/test_console_async.py`。[architecture.md](architecture.md) 8節・10節。
- 生成AIの処理中のロックと共通の仕組み(2026-12-17。`static/ai_job.js`): 処理の間は編集用の下書き全体をロックし、進み具合と停止をどの画面でも上の帯に出す。
  AI Editorの一括の下書き・Reconcile等も、画面を離れても続いて結果が残る。同時に1つだけ。1回の呼び出しの処理にも上限(429)の待ち直しを付けた。
  `tests/gui/test_console_async.py`。[architecture.md](architecture.md) 8節「生成AIの処理中のロック」。
- 保存していない入力が消える前の確認(2026-12-17。`static/unsaved_input.js`): タブ・一覧・Tree・メニュー等の切り替えの前に、どの画面でも同じ文で確かめる。
  AI Editorの書きかけの指示・音声の共通設定は、聞かずに残す。`tests/gui/test_console_unsaved.py`。[architecture.md](architecture.md) 8節「保存していない入力」。
- 生成AIを使う画面の操作感の統一(2026-12-17): 制作報告書の章の下書き・企画書との比較・用語の収集も共通の帯に移し、画面を離れても続くようにした。ボタンの
  アイコンを2種類に、実行前の確認の条件を1つの決まりにそろえた。Recordingは1シーンごとに一覧へ出し、失敗したシーンを飛ばして示す。
  [architecture.md](architecture.md) 8節「生成AIの処理中のロック」「生成AIを呼ぶボタン」。
- シーンの想定再生時間(2026-12-16): 任意の設定。AI EditorのScriptの台詞の長さの目安になる([architecture.md](architecture.md) 10節)。列の無いDBでも動く。
  テストは`tests/core/test_drama_draft_editor.py`・`tests/api/test_ai_build_script.py`・`tests/gui`。
- 音声のダウンロード(2026-12-28): ファイル名を`scene-01-題.mp3`(番号は作品を通したシーンの順番)にし、Recordingタブに選んでいる言語の音声を
  1つのzipで保存するDownload Allを足した。[architecture.md](architecture.md) 8節。テストは`tests/api/test_recording.py`・`tests/gui/test_console_recording_download.py`。
- シーンの話す割合(2026-12-28): 配役ごとに台詞の量の割合(%)を決められる(任意)。0%の人物はそのシーンに登場しない。話せる人物が1人なら100%に固定。
  Scriptに指定と実際の割合を出す。[architecture.md](architecture.md) 10節。テストは`tests/core/test_drama_draft_editor.py`・`tests/api/test_ai_build_script.py`・
  `tests/gui/test_console_speech_share.py`(生成AIは偽物。本物の生成AIでは未確認)。
- AI EditorのScriptの工程(読み上げ台本。2026-10-05): Scriptwriterの`write_dialogue`で、選んだ1シーンの台詞の全体を書く(話者は配役済みの人物だけ。
  演出付きの原稿があるシーン・配役の無い作品は断る)。会話はシーンごと(`ai_build_message.scene_id`、APIの`scene_id`)。右側はシーンの選択と、
  Dramaturgy Editorの埋め込み専用の`script`(行の話者・台詞の編集、追加・削除)。[architecture.md](architecture.md) 10節。
  テストは`tests/api/test_ai_build_script.py`。headless Chromeで、シーンの切り替え(会話も切り替わる)・ワンショット・配役の無い人物の除外・Apply・
  行の追加と削除の保存を確かめた。本物の生成AIではまだ確かめていない。
- 用語辞書(2026-12-14): Projectが持ち全作品に効く、見出し→言語ごとの表記→表記の読みの辞書(`core/model/drama/term.py`、表`term`・`term_form`・`term_reading`。作品モデルの版の外)。Edit > Term Editor・TreeのProject > Term Dictionary。CSVの書き出し・取り込みと、別のプロジェクトからの取り込み(表記が同じ見出しは上書き・今のまま・両方残すを選ぶ)。台本からの収集(Collect from Script: 作業補助の生成AIが作品の台本をシーンごとに読み、固有名詞の候補を種類・読み・説明つきで挙げ、Apply・Apply Allで取り込む。進み具合・Stop・幕の範囲。タスク`extract_terms`)。送った量の記録に推論のトークン数を足した。本文の中で辞書の読みが当たる所を探す処理(`term_reading_finder.py`。一番長い表記を取り、既にある注記を保護する)。操作のボタンはScenesタブと同じ本文の上の行。テスト(`tests/api/test_term.py`・`tests/gui`)。TEST_PROJECT_01の`project.db`に表を足した(元は`project.db.bak-20261214-term`)。辞書を使う側のうち執筆・翻訳と、`Character.reading`の移し替えは未実装。[architecture.md](architecture.md) 13節。
- タブ・メニューの名前の見直し(2026-12-12): Projectパネルを「Project(プロジェクト)」にし、タブをGeneral(基本設定。概要の情報を統合)・Generative AI・Datasetsの3つにした。Dramaturgy EditorのProperties・シーンのPlotをGeneral(基本設定)、Location Editorの左の一覧の切り替えをScenes & Locations、メニューのPreferences...をProject Settings...に改名。[architecture.md](architecture.md) 8節。
- UIの多言語化の第2段階(2026-12-12): 残りのすべてのパネル(作品エディタ・場所エディタ・AIエディタ・人物エディタ・遡り修正・プロジェクト・生成AIの設定・企画書のフォーム・CSV・取り込み等)の文字列を翻訳のキーにした(約1,060キー)。英語の画面のテストは作品の中身も英語にし、操作の文字に日本語が残っていないことを全パネルで確かめる。サーバーから来る文は第3段階。
- UIの多言語化の第1段階(2026-12-12): `static/i18n.js`と翻訳ファイル(`static/i18n/en.json`・`ja.json`・`index.json`)、右上の言語の切り替え、メニュー・ダイアログ・Tree・Report Editorを英語と日本語で出す。抜けの検査`tests/core/test_console_i18n.py`、画面のテストを両方の言語で。[architecture.md](architecture.md) 8節「画面の言語」。
- モデル定義YAMLの取り込み(2026-12-12): メニューImport > Model Definition YAML...(Editの隣)。keyが既存の要素と重なれば、取り込む前に要素ごとにYAML優先・DB優先を選ぶ(`tests/core/test_model_definition_patch.py`・`tests/api/test_drama_draft.py`・`tests/gui`)。[architecture.md](architecture.md) 7節。
- Web GUIの動作確認のテスト(2026-12-12): `tests/gui`。playwrightとChromeで、主なパネルとタブを開いてJSのエラーが無いことを確かめる(`AIDC_GUI_SCREENSHOT_DIR`で画面の写真を残せる)。[architecture.md](architecture.md) 8節「GUIの動作確認」。
- 制作時間の概算(2026-12-28): 作品の分析のProduction Timeタブ。生成AIを呼んだ時間(手作業を除く)を作業の種類ごとに、実測(`project.db`の`genai_usage`に残す)と
  記録を始める前の分の推定に分けて出す。[architecture.md](architecture.md) 14節。テストは`tests/api/test_drama_analysis.py`・`tests/core/test_usage_recorder.py`・`tests/gui`。
- 作品の分析(2026-12-16): Tools > Analyze Dramaturgy。シーン・幕ごとと作品全体の文字数・目安の時間・想定再生時間・音声の実再生時間を、数値とグラフで見せる。
  [architecture.md](architecture.md) 14節。テストは`tests/api/test_drama_analysis.py`・`tests/gui`。
- 企画書と今の作品の比較(2026-12-16): Report EditorのChange LogのCompare with Proposal...で、Researcherがシーン(1シーンずつ)→作品のあらすじ→幕→登場人物の順に
  企画書と比べ(途中経過を一時的に保存)、最後のサマリから選んだ違いを理由とともに変更の記録に残す。偽の生成AIで確かめた(**本物ではまだ確かめていない**)。
  [architecture.md](architecture.md) 12節。テストは`tests/api/test_proposal_comparison.py`・`tests/gui`。
- 音声の共通設定(2026-12-16): Dramaturgy EditorのRecordingタブの言語の欄の下で、全シーンに同じ文で渡す指示(全員に共通・配役ごとの声の基準)を決め、
  `recordings/<作品のid>.yaml`に残す。自動設定で、配役と人物の設定から生成AIが提案する。音声合成には、読み上げる文と分けて読み方の指示
  (Geminiのspeech_metadata)として渡す(2026-12-28。本物で、台詞を繰り返さずに読むことを確かめた)。偽の生成AI・音声合成で確かめた
  (**本物ではまだ確かめていない**)。[architecture.md](architecture.md) 8節。テストは`tests/api/test_recording.py`・`tests/gui`。
- リセットと、音声合成の前の読みの置き換え(2026-12-15): Dramaturgy EditorのScenesタブのReset…(台詞・演出付きの原稿・訳文から選ぶ)、AI EditorのScript・Direction・TranslationのReset(その工程の分)で、作品のすべてのシーンの分をまとめて消す(結び付くものも消える。下書きへの変更)。RecordingタブのReset Recordingsで、作品の音声をすべての言語の分まで消す。音声合成に渡す文では、用語辞書の表記を読みに置き換える(台本は変えない。人が書いた注記を優先、決まらない語は表記のまま、かな・ハングル・発音の綴りの言語だけ)。Recordingタブのシーンごとに置き換える語を出す。テスト(`tests/api/test_recording.py`・`tests/core/test_term_reading_finder.py`・`tests/gui`)。TEST_PROJECT_01の写しで、置き換えた文を音声合成を呼ばずに確かめた。[architecture.md](architecture.md) 8節・13節。
- Recordingの生成を画面から切り離す(2026-12-14): 別のタブ・画面に移っても生成は続き、メニューバーのバッジで進み具合を見てStopで止められる。Recordingタブを開き直すと進み具合が戻る。同時には1つだけ。偽の音声合成でheadless Chromeを通して確かめた。[architecture.md](architecture.md) 8節。
- AI EditorのチャットのSend to Current Scene・Send to All Scenes(2026-12-14): シーンごとの工程(Script・Direction・Translation)で、1つの指示を作ってあるシーンすべてに1シーンずつ送り(作られていないシーンは飛ばす)、提案を集めてから反映する(Translationの当初のCheck All Scenesを置き換えた)。偽の生成AIでheadless Chromeを通して確かめた。[architecture.md](architecture.md) 10節。
- 訳文の工程と翻訳の方針(2026-12-14): AI EditorのTranslationタブ(シーンごと・言語ごと。ワンショットで訳す・カスタム指示で確かめて直す・Translate All Scenes)、言語ごとの翻訳の方針(`Dramaturgy.translation_notes`。表`dramaturgy_translation_note`)、直訳しない翻訳の指示(ScenesタブのTranslationにも効く)。TEST_PROJECT_01の`project.db`に表を足した(元は`project.db.bak-20261214`)。テスト(`tests/api/test_ai_build_translation.py`)と、偽の生成AIでheadless Chromeを通して確かめた。[architecture.md](architecture.md) 10節。
- 制作報告書と変更の記録の画面(2026-12-11): Edit > Report Editor(当初はDramaturgy EditorのReportタブ)。New Report(段階を選ぶ)・Basic Info(業務名等。2026-12-12から、見出しの横の歯車で入れ、画面では表で出す。各章のCollected Factsも表・箇条書きで出す)・章ごとに自分で書くか生成AIに書かせるかを選ぶ・協議事項・Reload Facts・PDF(下書き)/Markdownの出力・Finalize(発行して固定、次の報告書の差分の比較元)・Change Logの一覧と編集。テスト(`tests/api/test_production_report.py`)と、偽の生成AIでheadless Chromeを通して確かめた。[architecture.md](architecture.md) 12節。 2026-12-16に、操作のボタンの行を報告書の下端から、一覧と報告書の上の行へ移した。
- 生成AIの上限への備え・第1段階(2026-12-10): 最小間隔2秒・上限なら待って送り直す(最大3回・60秒まで、1日の上限は送り直さない)・送った量の記録(`server.log`の`GENAI`の行)・HTTPの429と画面での待ち直し(Draft All・Record All・遡り修正)・遡り修正の送信量の削減(Scenesを1シーンずつ。ハチ北で1回あたり約3.3万字→約3.4千字、Checkは約2.2万字→約1.1万字)。テスト(`tests/core/test_genai_rate_limit.py`等)と、偽の生成AIでわざと429を返してheadless Chromeで確かめた。[architecture.md](architecture.md) 2.3節。
- 台本からの遡り修正と変更の記録(2026-12-10): Tools > Reconcile from Script...(直したシーンと意図 → シーンのあらすじ → 幕・作品のあらすじ → Researcherの確かめ → 配役・人物系・企画書のうち食い違う所だけ、1工程ずつ提案・手で直してApply)と、変更の記録(`reports/<作品のid>/change_log.json`、`/change-log`)。テスト(`tests/api/test_reconcile.py`)と、偽の生成AIを使ったheadless Chromeで一連の流れを確かめた。[architecture.md](architecture.md) 11節・12節。
- シーンの挿入(2026-12-11): Dramaturgy EditorのScenesタブ(Add Sceneのフォーム)とAI EditorのScenes(Insert Scene)で、幕と位置を選んでシーンを挿入する
  (後ろのシーンの番号をずらす。台詞・演出はシーンと一緒に動く)。[architecture.md](architecture.md) 8節・10節。headless Chromeで、既定の位置、
  途中・先頭・シーンの無い幕への挿入、台詞が元のシーンに残ること、AI Editorで保存していない題の入力が一緒に保存されることを確かめた。
- プロジェクトの場所と持ち運び(2026-12-10): Create・Open・Save As・Update Path(ProjectパネルのOverviewタブ)のBrowse...(サーバーのPCのフォルダを一覧で選ぶ。USB等も起点に出る)、Project > Base Folder...(既定`~/AIDC_Projects`)、Import/Export Project(zip)。同じプロジェクトの取り込み・開き直しは、置き換えか別のプロジェクトかを選ぶ。テスト(`tests/api/test_project_archive.py`)と、headless Chromeで各ダイアログの操作を確かめた。[architecture.md](architecture.md) 8節。
- 台本のPDF(2026-12-10): AI EditorのScriptとScenesタブのDownload PDFで、全シーンの台本をA4のPDFに(`script-pdf`、reportlab)。テスト(`tests/api/test_script_pdf.py`)と、headless Chromeでボタン・未保存時の断り・PDFの見た目を確かめた。
- 台詞の文字数と時間の目安(2026-12-10): ScriptのタブとScenesタブのScriptに、シーン全体と行ごとの文字数・分(350字=1分)。headless Chromeで、入力に合わせて変わることと、狭い画面の並びを確かめた。
- 台詞の行の挿入、ScenesタブのDirection、演出付きの原稿のCSV、古い提案のApplyの差し止め(2026-12-10): [architecture.md](architecture.md) 8節・10節。
  テストは`tests/api/test_script_csv.py`(Direction CSV)・`tests/api/test_ai_build_script.py`(古い提案)。headless Chromeで、行の挿入と保存
  (既存の行の演出が元の行に残る)、ScenesタブのDirectionでの編集がAI EditorのDirectionに出ること、AI Editorで保存していない台詞の入力が
  ScenesタブのScriptに出てSave Allで保存できること、台詞を挿入した後の古い提案のApplyが断られること、Direction CSVの往復を確かめた。
- DirectionのDraft All Scenesと、Save All(2026-12-08): [architecture.md](architecture.md) 10節。headless Chromeで、生成AIを決まった応答に差し替えた
  サーバーにより確かめた(DirectionのDraft All Scenesは、本物の生成AIではまだ確かめていない)。
- 画面の大きさへの対応(2026-12-08): テキストエリアの幅・高さの自動調整、Tree・チャットの境目のドラッグ([architecture.md](architecture.md) 8節の
  「GUI実装上の落とし穴」)。headless Chromeで、1920×1080・1366×768・1024×600の画面で確かめた。
- Draft All Scenesと、シーンと台詞のCSV(2026-12-08): ScriptのタブのDraft All Scenesで、台詞の無いシーンを順に書いて下書きに反映する。シーンの題・
  あらすじと台詞をCSVで書き出し、直して取り込む([architecture.md](architecture.md) 8節・10節)。テストは`tests/api/test_script_csv.py`。headless Chromeで、
  生成AIを決まった応答に差し替えたサーバーにより、一括の下書き(途中で止める・失敗したシーンを飛ばす・続きから書く)とCSVの往復を確かめた。
  本物の生成AIではまだ確かめていない。
- AI EditorのDirectionの工程(演出付きの原稿。音声合成の直前。2026-10-05): Directorの`direct_scene`で、選んだシーンの台詞ごとに、音声にする文
  (感情タグ入り。文言は変えない)・演出(感情・速さ・後の間)を作る(訳文は作らない。2026-10-06)。右側はDramaturgy Editorの埋め込み専用の`direction`
  (Clear Directionで原稿を消す)。[architecture.md](architecture.md) 10節。テストは`tests/api/test_ai_build_direction.py`。headless Chromeで、
  ワンショット・Apply・直接の保存・Clear Directionを確かめた。本物の生成AIではまだ確かめていない。
- Dramaturgy EditorのRecordingタブ(音声の生成。2026-10-05): 言語(制作の言語=音声にする文、既定の音声の言語・訳文のある言語=その言語の訳文)を選び、演出付きの原稿から
  シーンごとに1つのmp3を作る(Record・Record All・Stop、再生・ダウンロード)。足りないもののあるシーンは理由を示して断る。保存先は
  `<プロジェクト>/recordings/<作品のid>/<言語>/<シーンのid>.mp3`([architecture.md](architecture.md) 8節)。テストは`tests/api/test_recording.py`。
  headless Chromeで、音声合成を偽物に差し替えたサーバーにより、足りないものの表示・Record All・再生用のファイルの配信・言語の切り替えを確かめた。
  **本物の音声合成ではまだ確かめていない**。
- Dramaturgy EditorのScenesタブの詳細をPlot・Script・Translationに分けた(2026-10-05): Scriptは台詞の行の編集(消した行の原稿も消す。
  文言を変えた行は原稿と食い違うと示し、Recordingは断る)、Translationは原稿の訳文の編集と、生成AIによる訳(StageManagerの`translate`。
  欄に入れるだけで、Saveで下書きへ)。[architecture.md](architecture.md) 8節。テストは`tests/api/test_scene_translation.py`。headless Chromeで、
  台詞の変更・削除と食い違いの表示、Translate・Save、Recordingでの食い違いの表示を確かめた。本物の生成AIではまだ確かめていない。
- 作品の言語と多言語の訳文(2026-10-06): Input Language・Output Language(とNew Dramaturgy)を言語の一覧(`core/default/languages.yaml`、
  `GET /languages`)のプルダウンにした。原稿の台詞の訳文を言語ごとにいくつでも持てるようにした(`Dialogue.translations`、DBは
  `script_element_translation`)。ScenesタブのTranslationは言語を選んで訳す・直す(ほかの言語の訳文は残る)。Recordingは訳文のある言語を
  すべて選べる。AI EditorのDirectionは訳文を作らない。headless Chromeで、プルダウン・韓国語への翻訳と保存(中国語の訳文が残る)・
  Recordingの言語の一覧・Output Languageの保存・New Dramaturgyのダイアログを確かめた。
- 言語ごとの声と、音声合成への指示の修正(2026-10-06): 訳文の言語の録音で、日本語専用の声が台本ではなく人物設定を日本語で読む不具合を
  実験で特定して直した。CastsタブにVoices by Language(配役ごと・言語ごとの声。`Actor.voices`、DBは`agent_voice`)を足し、Recordingは読む言語の
  声を使う(無ければ既定の声で読むことを知らせる)。音声合成への指示は、利用者の書いた設定を渡さず、英語の演出と「TRANSCRIPTだけを読む」に
  した。配役のLanguageもプルダウンにした。本物の音声合成と文字起こしで、英語(日本語の声・英語の声)・日本語とも台本どおりに読むことを確かめた。
- Castsタブの言語ごとの声を足せない不具合の修正(2026-11-26): 配役の詳細のSaveを1つにまとめ(配役・既定の声・言語ごとの声)、足した言語を
  描き直しても残すようにした。AI EditorのCastingが配役の言語に複数の言語(`ja, en, zh`)を書いた場合は外して注意する
  (`tests/api/test_ai_build_casting.py`)。Castsタブは一覧に無い配役の言語を警告し、作品の言語として扱う。
  Recordingの言語に、演者に言語ごとの声のある言語も並べるようにした(訳文がまだ無ければ、シーンに訳文が無いことをまとめて示す。
  `tests/api/test_recording.py`)。
- 文章生成の既定をGemma(Gemini APIの`gemma-4-31b-it`)にした(2026-10-02): `apps/sample_data/project.yaml`の`creative_llm`・`assistive_llm`
  (当時は`main.py`の既定も。2026-12-12に削除)。GUIで作った新しいプロジェクトには既定が無い(Generative AIタブで設定する)。
- 文章生成の設定の分離(2026-10-02): Generative AIタブで、作品作り(Creative LLM)と作業補助(Assistive LLM)を別々に設定する
  (`project.yaml`の`genai.creative_llm`・`assistive_llm`。タスクとの対応は`core/service/process/genai/llm_role.py`。[architecture.md](architecture.md) 2.1節)。
  headless Chromeで、Assistive LLMに手元のllama.cpp(`localhost:8080`)を選ぶ→URLの自動検出→モデル一覧→接続テスト→保存を確かめた。
- 2026-10-01、headless Chromeで、接続→作成→Overviewの各タブ→PDFの追加→Data Viewer→閉じる→開く(Open Recent)を確かめた。
  Dramaturgy Editorは、作品の作成→Properties・Actsの編集→Save Versionで版が増えること、未確定の変更があるときのNew Dramaturgyの拒否、
  作品の削除の確定、古い版を元にした編集用の下書きの作り直しを確かめた。

## QIDMから持ち込んだ部品(2026-09-29)

- `core/genai/`: 文章生成(Gemini・OpenAI互換サーバー)、構造化出力、埋め込み、モデル一覧・接続先の候補の取得、
  出力の疑わしい文字の判定(`character_check`)、資料の検索(`rag/`: PDF・DOCX・XLSX・CSV・テキスト・Markdown・HTML・JSON・XMLのテキスト化・分割・
  BM25と埋め込みの併用)。
- プロジェクト(暫定の形。[future_design.md](future_design.md)「Projectの作り直し」):
  - `core/project/`: `Project`(project.yaml)・`ProjectLayout`(`project.yaml`・`project.db`・`datasets/`・`drafts/`)・`Dataset`
  - `core/infra/store/`: project.yamlの読み書き・プロジェクトのレジストリ(`~/.aidc/projects.yaml`)・
    APIキー(`~/.aidc/secrets.env`、名前は`AIDC_<提供元>[_<接続先>]_API_KEY`)・Datasetのファイルと台帳(`project.db`の`dataset_registry`)
  - `core/service/process/edit/`: プロジェクトの作成・更新、生成AIの設定の更新、Datasetの保存・改名・削除とメタデータ
  - `core/service/process/genai/`: Projectの設定と保存済みのキーからの生成器の組み立て、接続確認、設定の入力補助、参考資料の検索
- 公開API・HTTP(`core/service/api`・`core/schema/api`・`api/routers`):
  - `project`: 作成・開く・一覧・プロパティ・保存・別名で保存
  - `preference`: 生成AIの設定・APIキー・接続確認・モデル一覧・接続先の候補
  - `dataset`: 一覧・参考資料のファイルの追加・中身とファイルの取得・メタデータの参照と更新・削除。
    ドラマへの割り当ては無い(常に未割当。[future_design.md](future_design.md)「Drama」)
- テスト(`tests/`、`.venv/bin/python -m pytest`): 440件が通り、3件がskip(2026-12-17。Web GUIの確認`tests/gui`を含む)。skipは参考資料のサンプルが無いため([open_tasks.md](open_tasks.md))。
