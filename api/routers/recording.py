# api/routers/recording.py
"""
音声の生成のエンドポイント(core.service.api.recording。Dramaturgy EditorのRecordingタブ)。
生成は台詞ごとに音声合成を呼ぶので数十秒〜数分かかる(スレッドで動かす)。入力の誤り・足りないもの・音声合成の未設定は400、
音声が無ければ404、音声合成の呼び出しの失敗は502。プロジェクト・下書きの不在はapi/main.pyの共通の例外ハンドラが404にする。
"""

import os
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from api.routers._http import _bad_request, _not_found
from api.yaml_io import parse_yaml_body, yaml_response
from core.schema.api.recording import RecordingCreateRequest, RecordingSettingSuggestRequest
from core.schema.formats.recording_setting import RecordingSetting
from core.service.api import DraftNotFoundError, ProjectNotFoundError, RateLimitError
from core.service.api import recording as recording_api
from core.service.api.recording import MEDIA_TYPE

router = APIRouter()


@router.get("/projects/{project_id}/recordings")
async def list_recordings(project_id: str, draft_id: str, dramaturgy_id: str, language: str = ""):
    try:
        return yaml_response(recording_api.list_recordings(project_id, draft_id, dramaturgy_id, language))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/projects/{project_id}/recordings")
async def record_scene(project_id: str, request: Request):
    body = await parse_yaml_body(request, RecordingCreateRequest)
    try:
        return yaml_response(await run_in_threadpool(recording_api.record_scene, project_id, body))
    except (ProjectNotFoundError, DraftNotFoundError):
        raise
    except ValueError as exc:
        raise _bad_request(exc) from exc
    except RateLimitError:  # 上限はapi/main.pyの共通の例外ハンドラが429にする
        raise
    except Exception as exc:  # 接続・認証・応答の誤り等、音声合成の呼び出しの失敗
        raise HTTPException(
            status_code=502, detail=f"音声を作れませんでした: {type(exc).__name__}: {exc}"
        ) from exc


@router.delete("/projects/{project_id}/recordings/{dramaturgy_id}")
async def delete_recordings(project_id: str, dramaturgy_id: str):
    """作品の音声を、すべての言語の分まで消す(Reset Recordings)。"""
    try:
        return yaml_response(recording_api.delete_recordings(project_id, dramaturgy_id))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/projects/{project_id}/recordings/{dramaturgy_id}/setting")
async def get_recording_setting(project_id: str, dramaturgy_id: str, draft_id: str):
    """音声の共通設定(保存していなければ既定の値)。"""
    try:
        return yaml_response(recording_api.get_recording_setting(project_id, draft_id, dramaturgy_id))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.put("/projects/{project_id}/recordings/{dramaturgy_id}/setting")
async def save_recording_setting(project_id: str, dramaturgy_id: str, request: Request):
    body = await parse_yaml_body(request, RecordingSetting)
    try:
        return yaml_response(recording_api.save_recording_setting(project_id, dramaturgy_id, body))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/projects/{project_id}/recordings/{dramaturgy_id}/setting/suggest")
async def suggest_recording_setting(project_id: str, dramaturgy_id: str, request: Request):
    """音声の共通設定を生成AIに提案させる(保存はしない)。"""
    body = await parse_yaml_body(request, RecordingSettingSuggestRequest)
    try:
        return yaml_response(
            await run_in_threadpool(recording_api.suggest_recording_setting, project_id, dramaturgy_id, body)
        )
    except (ProjectNotFoundError, DraftNotFoundError):
        raise
    except ValueError as exc:
        raise _bad_request(exc) from exc
    except RateLimitError:  # 上限はapi/main.pyの共通の例外ハンドラが429にする
        raise
    except Exception as exc:  # 接続・認証・応答の形の誤り等、生成AIの呼び出しの失敗
        raise HTTPException(
            status_code=502, detail=f"生成AIの呼び出しに失敗しました: {type(exc).__name__}: {exc}"
        ) from exc


@router.get("/projects/{project_id}/recordings/{dramaturgy_id}/{language}/archive.zip")
async def export_recordings(project_id: str, dramaturgy_id: str, language: str, draft_id: str):
    """その言語の音声をまとめたzip(YAMLではない)。"""
    try:
        path = await run_in_threadpool(recording_api.export_recordings, project_id, draft_id, dramaturgy_id, language)
    except (ProjectNotFoundError, DraftNotFoundError):
        raise
    except KeyError as exc:
        raise _not_found(exc) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return FileResponse(path, media_type="application/zip", background=BackgroundTask(os.remove, path))


@router.get("/projects/{project_id}/recordings/{dramaturgy_id}/{language}/{scene_id}.mp3")
async def recording_file(
    project_id: str, dramaturgy_id: str, language: str, scene_id: str, filename: Optional[str] = None
):
    """音声のファイルそのもの(YAMLではない)。ブラウザで再生できるようinlineで返す。filenameは保存するときの名前
    (一覧のdownload_name。ブラウザはリンクのdownload属性より応答の名前を優先するので、応答に付ける)。"""
    try:
        path = recording_api.recording_file(project_id, dramaturgy_id, language, scene_id)
    except KeyError as exc:
        raise _not_found(exc) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return FileResponse(
        path, media_type=MEDIA_TYPE, filename=filename or f"{scene_id}.mp3", content_disposition_type="inline"
    )
