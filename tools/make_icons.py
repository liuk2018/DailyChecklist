#!/usr/bin/env python3
"""Generate Tauri icon files from the committed base64 app icon.

Binary icons are not committed (snapshot pushes are text-only), so CI runs
this before `tauri build`. Requires Pillow.
"""
import base64
import io
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON_DIR = os.path.join(ROOT, "src-tauri", "icons")


def main() -> None:
    import glob

    parts = sorted(glob.glob(os.path.join(ICON_DIR, "appicon.b64.part*")))
    encoded = "".join(open(p, "r", encoding="ascii").read() for p in parts)
    raw = base64.b64decode(encoded)
    img = Image.open(io.BytesIO(raw)).convert("RGBA")
    os.makedirs(ICON_DIR, exist_ok=True)
    img.save(os.path.join(ICON_DIR, "icon.png"))
    for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)]:
        img.resize((size, size), Image.LANCZOS).save(os.path.join(ICON_DIR, name))
    img.save(
        os.path.join(ICON_DIR, "icon.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("icons generated in", ICON_DIR)


if __name__ == "__main__":
    main()
