#!/usr/bin/env python3
"""Generate toolkit app icons (blue rounded square + white spark).

The icon files are build artifacts: they are NOT committed to git
(the GitHub push path cannot carry binary files), so run this before
a local `tauri build`, or let CI run it (see .github/workflows/build-windows.yml).

Requires Pillow:  pip install pillow
"""
import os
import sys

try:
    from PIL import Image, ImageDraw
except ImportError:
    print("Pillow is required: pip install pillow", file=sys.stderr)
    sys.exit(1)

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src-tauri", "icons")


def make(size, path):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = size // 8
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=(37, 99, 235, 255))
    s = size
    cx, cy = s / 2, s / 2
    pts = [
        (cx, cy - 0.32 * s), (cx + 0.09 * s, cy - 0.09 * s),
        (cx + 0.32 * s, cy), (cx + 0.09 * s, cy + 0.09 * s),
        (cx, cy + 0.32 * s), (cx - 0.09 * s, cy + 0.09 * s),
        (cx - 0.32 * s, cy), (cx - 0.09 * s, cy - 0.09 * s),
    ]
    d.polygon(pts, fill=(255, 255, 255, 255))
    img.save(path)
    print("wrote", path)


def main():
    os.makedirs(ROOT, exist_ok=True)
    make(512, os.path.join(ROOT, "icon.png"))
    make(256, os.path.join(ROOT, "128x128@2x.png"))
    make(128, os.path.join(ROOT, "128x128.png"))
    make(32, os.path.join(ROOT, "32x32.png"))
    img = Image.open(os.path.join(ROOT, "icon.png"))
    ico = os.path.join(ROOT, "icon.ico")
    img.save(ico, sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
    print("wrote", ico)


if __name__ == "__main__":
    main()
