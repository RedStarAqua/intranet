#!/usr/bin/env python3
"""Render the GitHub-facing brand assets.

Outputs (repo root / assets):
  assets/banner.svg            README header, 1200x300
  assets/social-preview.png    1280x640, upload in Settings -> General -> Social preview
  assets/social-preview.jpg    1280x640 baseline RGB JPEG for GitHub Social Preview upload

Palette (same as hub / portal / Element): bg #151a17, panel #1d2420, line #303b34,
text #e9eee9, muted #96a399, accent #59b79c, mark #1f6f5c / #e8b36a.

Run from anywhere:  python3 branding/make_github_assets.py
"""
import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "assets"
OUT.mkdir(exist_ok=True)

BG, PANEL, LINE, TEXT, MUTED, ACCENT = "#151a17", "#1d2420", "#303b34", "#e9eee9", "#96a399", "#59b79c"
FONT_BOLD = "/usr/share/fonts/google-noto/NotoSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/google-noto/NotoSans-Regular.ttf"

MARK = """
  <rect x="2" y="2" width="60" height="60" rx="15" fill="#1f6f5c"/>
  <path d="M32 32V15M32 32l14 9M32 32l-14 9" fill="none" stroke="#fffdf9" stroke-width="2.8" stroke-linecap="round"/>
  <circle cx="32" cy="15" r="4.4" fill="#fffdf9"/>
  <circle cx="46" cy="41" r="4.4" fill="#fffdf9"/>
  <circle cx="18" cy="41" r="4.4" fill="#fffdf9"/>
  <circle cx="32" cy="32" r="7" fill="#e8b36a"/>"""

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 300" width="1200" height="300" role="img" aria-label="IntraNet - self-hosted workspace hub">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{panel}"/>
      <stop offset="1" stop-color="{bg}"/>
    </linearGradient>
  </defs>
  <rect x="1" y="1" width="1198" height="298" rx="26" fill="url(#bg)" stroke="{line}" stroke-width="2"/>
  <g transform="translate(70,72) scale(2.4)">{mark}
  </g>
  <text x="252" y="158" font-family="'Noto Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="92" font-weight="700" fill="{text}">IntraNet</text>
  <text x="256" y="212" font-family="'Noto Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif" font-size="29" fill="{muted}">one door &#183; every module &#183; one sign-in</text>
</svg>
""".format(panel=PANEL, bg=BG, line=LINE, mark=MARK, text=TEXT, muted=MUTED)
(OUT / "banner.svg").write_text(SVG)


def draw_mark(size):
    ss = 4
    S = size * ss
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    u = S / 64.0
    d.rounded_rectangle([2 * u, 2 * u, 62 * u, 62 * u], radius=15 * u, fill="#1f6f5c")
    for (x, y) in [(32, 15), (46, 41), (18, 41)]:
        d.line([32 * u, 32 * u, x * u, y * u], fill="#fffdf9", width=int(2.8 * u))
    for (x, y, r) in [(32, 15, 4.4), (46, 41, 4.4), (18, 41, 4.4)]:
        d.ellipse([(x - r) * u, (y - r) * u, (x + r) * u, (y + r) * u], fill="#fffdf9")
    d.ellipse([(32 - 7) * u, (32 - 7) * u, (32 + 7) * u, (32 + 7) * u], fill="#e8b36a")
    return im.resize((size, size), Image.LANCZOS)


def hex2rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


W, H = 1280, 640
img = Image.new("RGB", (W, H))
px = img.load()
c0, c1 = hex2rgb(PANEL), hex2rgb(BG)
for y in range(H):
    for x in range(W):
        t = (x / W) * 0.45 + (y / H) * 0.55
        px[x, y] = tuple(int(c0[i] + (c1[i] - c0[i]) * t) for i in range(3))

mark = draw_mark(210)
img.paste(mark, (104, (H - 210) // 2), mark)

d = ImageDraw.Draw(img)
f_big = ImageFont.truetype(FONT_BOLD, 128)
f_tag = ImageFont.truetype(FONT_REG, 40)
f_url = ImageFont.truetype(FONT_REG, 26)
d.text((352, 280), "IntraNet", font=f_big, fill=TEXT, anchor="lm")
d.text((356, 372), "one door \u00b7 every module \u00b7 one sign-in", font=f_tag, fill=MUTED, anchor="lm")
d.text((358, 430), "github.com/RedStarAqua/intranet", font=f_url, fill=ACCENT, anchor="lm")
img.save(OUT / "social-preview.png", optimize=True)
img.save(
    OUT / "social-preview.jpg",
    format="JPEG",
    quality=90,
    subsampling=2,
    optimize=False,
    progressive=False,
)

print("wrote", OUT / "banner.svg", (OUT / "banner.svg").stat().st_size)
print("wrote", OUT / "social-preview.png", (OUT / "social-preview.png").stat().st_size)
