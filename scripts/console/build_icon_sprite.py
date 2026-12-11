"""AIDC Consoleのアイコンのスプライトを作る。

apps/AIDC-Console/static/vendor/lucide/ の個々のSVG(Lucideからダウンロードし、用途の名前に変えたもの)を、
1つのファイル icons.svg の <symbol id="ファイル名"> にまとめる。ボタンからは app.js の iconSvg("名前") で参照する。
アイコンを足したり差し替えたりしたら、このスクリプトを実行し直す。

    python scripts/console/build_icon_sprite.py
"""

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SVG_NS = "http://www.w3.org/2000/svg"
ICON_DIR = Path(__file__).resolve().parents[2] / "apps" / "AIDC-Console" / "static" / "vendor" / "lucide"
SPRITE_NAME = "icons.svg"
ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")

ET.register_namespace("", SVG_NS)


def build_symbol(path: Path) -> str:
    root = ET.parse(path).getroot()
    if root.tag != f"{{{SVG_NS}}}svg":
        raise ValueError(f"{path.name}: SVGではありません")
    view_box = root.get("viewBox", "0 0 24 24")
    children = "".join(ET.tostring(child, encoding="unicode").replace(f' xmlns="{SVG_NS}"', "") for child in root)
    return f'<symbol id="{path.stem}" viewBox="{view_box}">{children}</symbol>'


def main() -> int:
    paths = sorted(p for p in ICON_DIR.glob("*.svg") if p.name != SPRITE_NAME)
    bad = [p.name for p in paths if not ID_PATTERN.match(p.stem)]
    if bad:
        print(f"ファイル名は英小文字・数字・_だけにしてください: {', '.join(bad)}", file=sys.stderr)
        return 1
    symbols = "\n".join(build_symbol(p) for p in paths)
    sprite = (
        "<!-- scripts/console/build_icon_sprite.py が作るファイル。直接直さない。"
        "アイコンは Lucide (https://lucide.dev, ISC License) -->\n"
        f'<svg xmlns="{SVG_NS}">\n{symbols}\n</svg>\n'
    )
    (ICON_DIR / SPRITE_NAME).write_text(sprite, encoding="utf-8")
    print(f"{len(paths)}個のアイコンを {ICON_DIR / SPRITE_NAME} にまとめました")
    return 0


if __name__ == "__main__":
    sys.exit(main())
