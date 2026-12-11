# core/genai/rag/chunk.py
"""
資料の構成要素の型。

- Block: 資料から取り出したひとまとまり(PDFの1ページ・DOCXの1段落/1つの表・XLSXの1シート等)。
  locatorは資料の中の場所を人が読める形で表したもの("page 3"・"table 2"・"sheet Inputs")で、
  生成AIが根拠の場所を示すときにそのまま使える
- Chunk: 検索の単位。Blockを検索に向いた長さに分けたり、短いものをまとめたりしたもの
"""

from typing import Literal

BlockKind = Literal["text", "table"]


class Block:
    """値として比べる。"""

    def __init__(self, text: str, kind: BlockKind, locator: str, caption: str = ""):
        self.text: str = text
        self.kind: BlockKind = kind
        self.locator: str = locator
        # 表の直前の短い段落(表の題。「Table 3. ...」等)。表を分けても各断片に付けて、題で探せるようにする
        self.caption: str = caption

    def _values(self) -> tuple:
        return (self.text, self.kind, self.locator, self.caption)

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Block):
            return NotImplemented
        return self._values() == other._values()

    def __hash__(self) -> int:
        return hash(self._values())


class Chunk:
    """値として比べる(保存した索引を読み戻したものと比べる)。"""

    def __init__(self, chunk_id: str, source: str, text: str, kind: BlockKind, locator: str):
        self.chunk_id: str = chunk_id  # 資料の中で一意("<source>#<番号>")
        self.source: str = source  # 資料の名前(ファイル名等、使う側が決める)
        self.text: str = text
        self.kind: BlockKind = kind
        self.locator: str = locator

    def _values(self) -> tuple:
        return (self.chunk_id, self.source, self.text, self.kind, self.locator)

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Chunk):
            return NotImplemented
        return self._values() == other._values()

    def __hash__(self) -> int:
        return hash(self._values())

    @property
    def label(self) -> str:
        """資料の名前と場所("paper.pdf page 3")。文脈の見出しや根拠の表示に使う。"""
        return f"{self.source} {self.locator}".strip()
