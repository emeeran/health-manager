#!/usr/bin/env python3
"""Regenerate the Android launcher icons from the desktop brand logo.

Android 8+ draws the launcher (home screen) and package-installer icon from
the adaptive icon: a 108dp foreground layer that the launcher masks to a
circle, squircle or rounded square, keeping only the centre 66dp for sure.
`cargo tauri icon` scales the logo to the full 108dp, so the mask cut the
stethoscope and folder off and the icon no longer read as the brand logo.

This script fits the logo inside the safe zone on a transparent foreground
(the white background is the ic_launcher_background colour), and draws the
legacy square / round icons (Android 7 and older) as the logo on white.

Usage (needs Pillow): uv run --with pillow packaging/android-icons.py
"""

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
# Share of the 108dp foreground the logo's square may span. The logo reaches
# into its corners, so the square's diagonal (46dp x 1.41 = 65dp) must fit
# the 66dp circle the strictest launcher mask leaves visible.
FOREGROUND_SCALE = 46 / 108
# Share of a legacy icon the logo spans, inside its white tile.
LEGACY_SCALE = 0.78


def trimmed_logo() -> Image.Image:
    logo = Image.open(SOURCE).convert("RGBA")
    bbox = logo.getchannel("A").getbbox()
    return logo.crop(bbox) if bbox else logo


def centred(logo: Image.Image, size: int, span: float) -> Image.Image:
    """The logo scaled so its longer side is `span` of `size`, centred."""
    box = round(size * span)
    ratio = box / max(logo.size)
    scaled = logo.resize(
        (max(1, round(logo.width * ratio)), max(1, round(logo.height * ratio))),
        Image.Resampling.LANCZOS,
    )
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(
        scaled, ((size - scaled.width) // 2, (size - scaled.height) // 2)
    )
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
    for density, (legacy, foreground) in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        centred(logo, foreground, FOREGROUND_SCALE).save(
            folder / "ic_launcher_foreground.png", optimize=True
        )
        # A circle's inscribed square is ~71% of it: shrink the logo to fit.
        for name, round_icon, span in (
            ("ic_launcher.png", False, LEGACY_SCALE),
            ("ic_launcher_round.png", True, 0.66),
        ):
            icon = tile(legacy, round_icon)
            icon.alpha_composite(centred(logo, legacy, span))
            icon.save(folder / name, optimize=True)
        print(f"{density}: {legacy}px legacy, {foreground}px foreground")


if __name__ == "__main__":
    main()
