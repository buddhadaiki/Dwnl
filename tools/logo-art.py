"""Writes the Chrome, tray and installer images from the Dwnl logo.

Run from the project root with Pillow installed:  python tools/logo-art.py
The output is committed; run this again only when the logo changes. The program
icon is separate: ./.tools/go/bin/go.exe -C host generate ./cmd/dwnl-app
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
LOGO = ROOT / "docs/branding/dwnl-logo.png"
OUT = ROOT / "installer/assets"
CHROME = ROOT / "extension/assets/icons"
TRAY = ROOT / "host/cmd/dwnl-app/icon.png"
FONT = Path("C:/Windows/Fonts/seguisb.ttf")  # Segoe UI Semibold, as the app uses

# Inno Setup 7 image areas at 100%-250% scaling with default fonts.
SMALL_SIZES = [58, 77, 97, 116, 124, 143, 159]
SIDE_SIZES = [(202, 386), (269, 515), (336, 643), (403, 772), (430, 824), (498, 953), (534, 1022)]
ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 256]
CHROME_SIZES = [16, 32, 48, 128]
# The logo's red: --brand in frontend/style.css, deeper on the dark theme.
PANELS = {"light": ((0xEE, 0x36, 0x41), (0xE8, 0x20, 0x2C)), "dark": ((0xC4, 0x1A, 0x25), (0x8C, 0x11, 0x1A))}


def icon(size: int) -> Image.Image:
    """The logo on its own 48-unit grid. BOX averages whole areas, so 3 units stay one crisp pixel at 16."""
    return Image.open(LOGO).convert("RGBA").resize((size, size), Image.Resampling.BOX)


def square(image: Image.Image, margin: float) -> Image.Image:
    side = round(max(image.size) * (1 + 2 * margin))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2), image)
    return canvas


def side_panel(shape: Image.Image, top: tuple, bottom: tuple) -> Image.Image:
    width, height = 1068, 2044  # twice the largest area, shrunk to each size
    panel = Image.new("RGBA", (width, height))
    draw = ImageDraw.Draw(panel)
    for y in range(height):
        t = y / (height - 1)
        draw.line([(0, y), (width, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
    white = Image.new("RGBA", shape.size, (255, 255, 255, 255))
    white.putalpha(shape.getchannel("A"))
    logo_width = round(width * 0.46)
    white = white.resize((logo_width, round(shape.height * logo_width / shape.width)), Image.Resampling.LANCZOS)
    logo_top = round(height * 0.34) - white.height // 2
    panel.alpha_composite(white, ((width - white.width) // 2, logo_top))
    font = ImageFont.truetype(str(FONT), round(width * 0.17))
    text = "Dwnl"
    left, text_top, right, text_bottom = draw.textbbox((0, 0), text, font=font)
    draw.text(((width - (right - left)) // 2 - left, logo_top + white.height + round(height * 0.035) - text_top), text, font=font, fill=(255, 255, 255, 255))
    return panel


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    logo = Image.open(LOGO).convert("RGBA")
    shape = logo.crop(logo.getchannel("A").getbbox())
    small = square(shape, 0.04)
    for size in SMALL_SIZES:
        small.resize((size, size), Image.Resampling.LANCZOS).save(OUT / f"dwnl-small-{size}.png", optimize=True)
    for mode, (top, bottom) in PANELS.items():
        panel = side_panel(shape, top, bottom)
        for width, height in SIDE_SIZES:
            panel.resize((width, height), Image.Resampling.LANCZOS).convert("RGB").save(OUT / f"dwnl-side-{mode}-{width}.png", optimize=True)
    frames = [icon(size) for size in ICON_SIZES]
    frames[-1].save(OUT / "dwnl.ico", format="ICO", sizes=[(s, s) for s in ICON_SIZES], append_images=frames[:-1])
    for size in CHROME_SIZES:
        icon(size).save(CHROME / f"icon-{size}.png", optimize=True)
    icon(128).save(TRAY, optimize=True)  # systray wraps this 128 px PNG in an .ico


if __name__ == "__main__":
    main()
