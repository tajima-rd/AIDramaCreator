# api/main.py
"""
core/service/api の処理をローカルで実行するためのAPI層。

責務は「渡されたデータ・パラメータを処理して結果を返す」ことのみ。

プロジェクト(project.yaml + project.db + datasets/ から成るディレクトリ単位のコンテナ)を
複数同時に相手にするため、プロジェクトに属するエンドポイントは/projects/{project_id}/配下に置く。
project_idはcore.infra.store.project_registry_store(永続レジストリ)で管理し、「一度作ったら
明示的に消すまで有効」という扱いにする(サーバーのメモリ上の一時的なセッションにはしない)。

1エンドポイントはcore/service/apiの1つの処理に対応させ、複数の処理の結果
を1つのエンドポイントにまとめない(パイプラインの組み立てはクライアント
側の責務)。

リクエスト/レスポンスはJSONではなくYAMLでやり取りする(api/yaml_io.py)。
型定義はcore/schema/を参照。

エンドポイント本体は、core.service.apiと同じリソース単位でapi/routers/配下に分割されている
(include順は、ルートの照合順を保つため変更しないこと)。このファイルは
FastAPIアプリの生成・各routerのinclude・静的ファイルのmount・システム側の例外から
HTTPステータスへの共通の対応付けのみを担う。Web GUI(apps/AIDC-Console)は/app/で配信する(/は/app/へ転送する)。

システム(core/service/api)はHTTPを知らず、エラーを例外で返す。プロジェクト・Dataset・作品モデルの下書きと版の不在は
専用の例外(ProjectNotFoundError・DatasetNotFoundError・DatasetMetadataNotFoundError・DraftNotFoundError・
VersionNotFoundError・TermNotFoundError)なので、
ここで一律に404へ対応付ける。それ以外(KeyError/ValueError→400等)は、エンドポイントごとの
意味に応じて各routerで対応付ける。
"""

import logging
import os
import sys

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from api.routers import (
    agent_default,
    ai_build,
    change_log,
    character_import,
    dataset,
    drama_analysis,
    drama_draft,
    drama_model,
    language,
    preference,
    production_report,
    project,
    proposal_comparison,
    reconcile,
    recording,
    scene_translation,
    script_csv,
    script_pdf,
    term,
    voice,
    workspace,
)
from core.service.api import (
    LIMIT_LABELS,
    DatasetMetadataNotFoundError,
    DatasetNotFoundError,
    DraftNotFoundError,
    ProjectNotFoundError,
    RateLimitError,
    TermNotFoundError,
    VersionNotFoundError,
)

# 生成AIに送った量・上限にかかったこと(core.genai.rate_limit)を、サーバーのログ(標準エラー→server.log)に残す
_usage_logger = logging.getLogger("core.genai.usage")
if not _usage_logger.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s GENAI %(message)s"))
    _usage_logger.addHandler(_handler)
    _usage_logger.setLevel(logging.INFO)
    _usage_logger.propagate = False

app = FastAPI(title="AIDramaCreator API")
app.include_router(project.router)
app.include_router(preference.router)
app.include_router(dataset.router)
app.include_router(drama_model.router)
app.include_router(drama_analysis.router)
app.include_router(drama_draft.router)
app.include_router(agent_default.router)
app.include_router(ai_build.router)
app.include_router(character_import.router)
app.include_router(voice.router)
app.include_router(language.router)
app.include_router(recording.router)
app.include_router(scene_translation.router)
app.include_router(script_csv.router)
app.include_router(script_pdf.router)
app.include_router(workspace.router)
app.include_router(reconcile.router)
app.include_router(change_log.router)
app.include_router(proposal_comparison.router)
app.include_router(production_report.router)
app.include_router(term.router)


@app.exception_handler(RateLimitError)
async def rate_limited(_request: Request, exc: RateLimitError):
    """生成AIの上限(送り直しても通らなかった)。Retry-After(秒)は、待てば回復する上限のときだけ付ける(1日の上限には付けない)。"""
    headers = {"X-AIDC-Limit": exc.kind}
    if exc.retry_after is not None and exc.kind != "rpd":
        headers["Retry-After"] = str(max(1, round(exc.retry_after)))
    elif exc.kind != "rpd":
        headers["Retry-After"] = "30"
    return JSONResponse(status_code=429, content={"detail": str(exc), "limit": exc.kind, "limit_label": LIMIT_LABELS[exc.kind]}, headers=headers)


@app.exception_handler(ProjectNotFoundError)
async def project_not_found(_request: Request, _exc: ProjectNotFoundError):
    return JSONResponse(status_code=404, content={"detail": "project not found"})


@app.exception_handler(DatasetNotFoundError)
async def dataset_not_found(_request: Request, _exc: DatasetNotFoundError):
    return JSONResponse(status_code=404, content={"detail": "dataset not found"})


@app.exception_handler(DatasetMetadataNotFoundError)
async def dataset_metadata_not_found(_request: Request, _exc: DatasetMetadataNotFoundError):
    return JSONResponse(status_code=404, content={"detail": "dataset metadata not found"})


@app.exception_handler(DraftNotFoundError)
async def draft_not_found(_request: Request, exc: DraftNotFoundError):
    return JSONResponse(status_code=404, content={"detail": str(exc)})


@app.exception_handler(VersionNotFoundError)
async def version_not_found(_request: Request, exc: VersionNotFoundError):
    return JSONResponse(status_code=404, content={"detail": str(exc)})


@app.exception_handler(TermNotFoundError)
async def term_not_found(_request: Request, exc: TermNotFoundError):
    return JSONResponse(status_code=404, content={"detail": str(exc)})


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/", include_in_schema=False)
async def root():
    return RedirectResponse(url="/app/")


_CONSOLE_APP_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "apps", "AIDC-Console")


class ConsoleFiles(StaticFiles):
    """Web GUIの静的ファイル。ブラウザに毎回更新を確かめさせる(変わっていなければ304)。Cache-Controlが無いと、ブラウザが
    更新後も古いJSを使い続け、新しいサーバーと食い違う(docs/architecture.md「GUI実装上の落とし穴」)。"""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/app", ConsoleFiles(directory=_CONSOLE_APP_DIR, html=True), name="aidc-console")
