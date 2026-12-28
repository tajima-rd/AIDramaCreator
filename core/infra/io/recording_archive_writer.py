# core/infra/io/recording_archive_writer.py
"""作品の音声の一括ダウンロード用のzip。mp3は圧縮が効かないので、そのまま入れる。"""

import zipfile
from collections.abc import Sequence
from typing import BinaryIO


def write_recording_archive(entries: Sequence[tuple[str, str]], out: BinaryIO) -> None:
    """entries((zipの中の名前, 音声のファイルのパス))をzipにしてoutへ書く。"""
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
        for name, path in entries:
            archive.write(path, name)
