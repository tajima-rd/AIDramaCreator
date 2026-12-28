# AIDramaCreator (AIDC) 概要

## 目的

生成AIを使って、だれでも簡単に音声ドラマ風のコンテンツを作れるようにする。

## 作品作りの考え方: 世界観が先、作品は後(2026-10-02ユーザー)

- 最初に世界観(人物・人物関係・まとまり等。持ち主はProject)を作り、そこから作品(Dramaturgy)の細部を決める。
  これにより、同じ世界から続編やスピンアウトを作れる。
- どの作品からも参照されない人物が大量にいるのが普通である。
- 設定の少ない人物(例: 通行人A)は、「設定が無い」のではなく「現状ではその設定で十分」なだけである。後のスピンアウトで
  主人公に抜擢され、そこで初めて具体的な属性が付くことがある。設定の少なさを不備として扱わない。

## 利用形態

- 現状はローカルで、APIサーバー(`scripts/server/start.sh`)を起動し、Web GUI(`http://127.0.0.1:8100/app/`)で使う。
- 将来はWebアプリにする。そのため、システムの機能は**API方式**(インターフェースに依存しない公開APIを通して使う)で提供する。
- インターフェースは、HTTP(`api/`、YAML)と、その上のWeb GUI(`apps/AIDC-Console`、[architecture.md](architecture.md) 8節)。CLIは保留
  (要るようになったら、公開APIの上に作る。[future_design.md](future_design.md))。

## 制作の流れ

作品の中身はプロジェクトの`project.db`(作品モデルの正本・版・下書き。[database_design.md](database_design.md))にあり、各工程は
Web GUIで、利用者が書くか、生成AIのエージェントに提案させて利用者がApplyする(確定はSave Version)。

```
企画書(Proposal)
    ▼
人物・まとまり・人物関係(プロジェクトの世界観。Character Editor・AI EditorのCharacters/Groups/Relationships)
    ▼
作品・幕のあらすじ(AI EditorのSynopsis) → シーンの題・あらすじ(Scenes。場所の地図からも作れる)
    ▼
配役と声(Casting。演者=音声合成の話者)
    ▼
読み上げ台本(Script。1シーンずつ台詞)
    ▼
演出付きの原稿(Direction。台詞ごとの感情タグ・感情・速さ・後の間) → 訳文(ScenesタブのTranslation。言語ごと)
    ▼
音声(Dramaturgy EditorのRecordingタブ。言語ごと・シーンごとのmp3)
```

- 台本の文字数と再生時間を数値とグラフで見る作品の分析(Tools > Analyze Dramaturgy)がある。
- 台本を直した後に上の工程を合わせる遡り修正(Tools > Reconcile from Script...)と、制作報告書(Edit > Report Editor。企画書と今の作品の比較もここ)がある。
- 2026-12-12に、旧来の制作の流れ(`main.py`。テキストの作業ファイルであらすじ → 台詞 → 原稿 → 音声を通すスクリプト)を削除した
  (同じ工程が新しいモデルでGUI・公開APIにそろったため。ユーザー決定)。

## 主な構成要素

| 構成要素 | 役割 |
| --- | --- |
| `core/genai/` | 生成AI(文章生成・構造化出力・音声合成・埋め込み・資料の検索)の汎用ライブラリ。別プロジェクト(QIDM)由来で、AIDC以外でも使う独立したライブラリとして扱う |
| `core/model/` | 作品(`drama/`)と、作品作りに参加するエージェント(`agent/`)のモデル([model_design.md](model_design.md)) |
| `core/project/` | プロジェクト。Dataset・drafts/を含めて作り直しが必要 |
| SQLite | 作品モデルの正本(版と下書きを含む)。QIDMのdomain.dbとは構造・目的が異なる。[database_design.md](database_design.md) |

設計の詳細は [architecture.md](architecture.md)、実装の範囲は [status.md](status.md) を参照。
