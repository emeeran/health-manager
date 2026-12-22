#!/usr/bin/env python3
"""Render the brand mark (frontend/public/icons/icon.svg) to the desktop
app's PNG icons, then regenerate the Android launcher icons from them.

The SVG is the one source: the browser and in-app logo use it directly.

Usage (needs CairoSVG and Pillow):
    uv run --with cairosvg --with pillow packaging/brand-icons.py
"""

import runpy
from pathlib import Path

import cairosvg

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "frontend/public/icons/icon.svg"
DESKTOP = ROOT / "desktop/icons"
SIZES = {"32x32.png": 32, "128x128.png": 128, "128x128@2x.png": 256, "icon.png": 512}


def main() -> None:
    for name, px in SIZES.items():
        cairosvg.svg2png(
            url=str(SVG), write_to=str(DESKTOP / name), output_width=px, output_height=px
        )
        print(f"{name}: {px}px")
    runpy.run_path(str(ROOT / "packaging/android-icons.py"), run_name="__main__")


if __name__ == "__main__":
    main()
