# core/service/api/__init__.py
"""
システムの公開API(インターフェース非依存)。

HTTP(api/)・ネイティブGUI・CLI等どのインターフェースからも、同じ契約でシステムを使う:
- リソースは識別子(project_id・file_id等)で受け取り、DBのパス等プロジェクト内の
  ファイル配置はここでcore.projectが解決する
- 受け取り・戻り値の両方をcore.schemaの型にする
- 概念単位のモジュールで構成し、core.schema.apiのDTOのファイル分けと対応させる

実際の処理はcore.service.process(DBのパス単位で動く内部の処理)に委ねる。
docs/architecture.md 1.1節参照。

- project: プロジェクトの作成・開く・一覧・プロパティ・保存
- preference: 生成AIの設定・APIキー・接続確認・設定の入力補助
- dataset: Dataset(参考資料等)の一覧・追加・取得・メタデータ・削除
- drama_model: 作品モデルの正本と版(読むだけ)
- drama_draft: 作品モデルの下書き(作成・中身・履歴・取り込み・Apply・直接編集・Undo・確定・破棄)
- ほかのリソースはCLAUDE.mdの構成表

公開APIが投げる例外の型は、ここからインターフェース(api/)に渡す。インターフェースは例外を区別するためだけに
下の層(core.project・core.infra・core.genai)をimportしない(docs/architecture.md 1.1節の依存方向)。
"""

from core.genai.rate_limit import LIMIT_LABELS, RateLimitError
from core.infra.io.model_definition_patch import ImportKeyConflictError
from core.infra.store.drama_version_store import DraftNotFoundError, VersionNotFoundError
from core.infra.store.term_store import TermNotFoundError
from core.project.dataset import DatasetMetadataNotFoundError, DatasetNotFoundError
from core.project.project import ProjectConflictError, ProjectNotFoundError

__all__ = [
    "LIMIT_LABELS",
    "DatasetMetadataNotFoundError",
    "DatasetNotFoundError",
    "DraftNotFoundError",
    "ImportKeyConflictError",
    "ProjectConflictError",
    "ProjectNotFoundError",
    "RateLimitError",
    "TermNotFoundError",
    "VersionNotFoundError",
]
