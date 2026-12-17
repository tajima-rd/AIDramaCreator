# core/infra/io/audio_duration_reader.py
"""音声のファイルの長さ(秒)を、ffprobe(ffmpegに付く。音声の連結と同じく必要)で読む。中身は復号しない。"""

import os
import subprocess
from functools import lru_cache
from typing import Optional


@lru_cache(maxsize=4096)
def _probe(path: str, mtime_ns: int, size: int) -> Optional[float]:
    """mtime_ns・sizeは、録り直したファイルを読み直すためのキャッシュの鍵。"""
    command = ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path]
    result = subprocess.run(command, capture_output=True, text=True, timeout=30, check=False)
    try:
        return float(result.stdout.strip())
    except ValueError:
        return None


def read_audio_seconds(path: str) -> Optional[float]:
    """音声の長さ(秒)。壊れている等で読めなければNone。ffprobeが無ければValueError。"""
    stat = os.stat(path)
    try:
        return _probe(os.path.abspath(path), stat.st_mtime_ns, stat.st_size)
    except FileNotFoundError as exc:
        raise ValueError("音声の長さを読むffprobe(ffmpeg)が見つかりません。ffmpegを入れてください。") from exc
