#!/usr/bin/env python3
"""Regenerate the Android launcher icons from the desktop brand logo.

Android 8+ draws the launcher (home screen) and package-installer icon from
the adaptive icon: a 108dp foreground layer that the launcher masks to a
circle, squircle or rounded square, keeping only the centre 66dp for sure.
`cargo tauri icon` scales the logo to the full 108dp, so the mask cut the
stethoscope and folder off and the icon no longer read as the brand logo.

This script centres the logo on its smallest enclosing circle and scales that
circle to just inside the safe zone, so the logo is as large as any mask
allows, on a transparent foreground (the white background is the
ic_launcher_background colour). It also draws the legacy square / round
icons (Android 7 and older) as the logo on white.

Usage (needs Pillow): uv run --with pillow packaging/android-icons.py
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "desktop/icons/icon.png"
RES = ROOT / "desktop/gen/android/app/src/main/res"

# density -> (legacy icon px, adaptive foreground px)
DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}
# Radius of the logo's enclosing circle, as a share of the icon's size. The
# foreground's 66dp safe circle has radius 33/108; the solid Heart H mark
# reads best with clear space around it, so it sits well inside (27dp), at
# about the size Android's keyline grid gives a square icon.
FOREGROUND_RADIUS = 27 / 108
# Legacy icons: inside a white circle (radius 0.5) or rounded square.
LEGACY_ROUND_RADIUS = 0.37
LEGACY_SQUARE_RADIUS = 0.39


def trimmed_logo() -> Image.Image:
    logo = Image.open(SOURCE).convert("RGBA")
    bbox = logo.getchannel("A").getbbox()
    return logo.crop(bbox) if bbox else logo


def enclosing_circle(logo: Image.Image) -> tuple[float, float, float]:
    """(cx, cy, r) of the smallest circle around the drawing's visible pixels.

    The farthest point is always on the outline, so only each row's and
    column's outermost pixels are tried; the centre is found by a coarse
    then fine grid search (exact to a fraction of a pixel, plenty here).
    """
    alpha = logo.getchannel("A").point(lambda v: 255 if v > 40 else 0)
    w, h = logo.size
    px = alpha.load()
    edge: set[tuple[int, int]] = set()
    for y in range(h):
        xs = [x for x in range(w) if px[x, y]]
        if xs:
            edge.update({(xs[0], y), (xs[-1], y)})
    for x in range(w):
        ys = [y for y in range(h) if px[x, y]]
        if ys:
            edge.update({(x, ys[0]), (x, ys[-1])})
    points = [(x + 0.5, y + 0.5) for x, y in edge]

    def radius(cx: float, cy: float) -> float:
        return max(math.hypot(x - cx, y - cy) for x, y in points)

    best = (w / 2, h / 2)
    for step in (8.0, 2.0, 0.5):
        cx0, cy0 = best
        candidates = [(cx0 + i * step, cy0 + j * step) for i in range(-6, 7) for j in range(-6, 7)]
        best = min(candidates, key=lambda c: radius(*c))
    return best[0], best[1], radius(*best)


def centred(
    logo: Image.Image, circle: tuple[float, float, float], size: int, radius: float
) -> Image.Image:
    """The logo scaled so its enclosing circle has `radius` (a share of
    `size`), with that circle's centre at the canvas centre."""
    cx, cy, r = circle
    ratio = size * radius / r
    scaled = logo.resize(
        (max(1, round(logo.width * ratio)), max(1, round(logo.height * ratio))),
        Image.Resampling.LANCZOS,
    )
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(scaled, (round(size / 2 - cx * ratio), round(size / 2 - cy * ratio)))
    return canvas


def tile(size: int, round_icon: bool) -> Image.Image:
    """A white rounded square (or circle), drawn at 4x and scaled down."""
    big = size * 4
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    if round_icon:
        draw.ellipse((0, 0, big - 1, big - 1), fill=255)
    else:
        draw.rounded_rectangle((0, 0, big - 1, big - 1), radius=big // 6, fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (size, size), (255, 255, 255, 0))
    out.putalpha(mask)
    return out


def main() -> None:
    logo = trimmed_logo()
    circle = enclosing_circle(logo)
    for density, (legacy, foreground) in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        centred(logo, circle, foreground, FOREGROUND_RADIUS).save(
            folder / "ic_launcher_foreground.png", optimize=True
        )
        for name, round_icon, radius in (
            ("ic_launcher.png", False, LEGACY_SQUARE_RADIUS),
            ("ic_launcher_round.png", True, LEGACY_ROUND_RADIUS),
        ):
            icon = tile(legacy, round_icon)
            icon.alpha_composite(centred(logo, circle, legacy, radius))
            icon.save(folder / name, optimize=True)
        print(f"{density}: {legacy}px legacy, {foreground}px foreground")


if __name__ == "__main__":
    main()
