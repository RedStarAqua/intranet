
import pathlib, math, shutil
from PIL import Image, ImageDraw

out = pathlib.Path(__file__).resolve().parent
out.mkdir(parents=True, exist_ok=True)

w, h = 200, 125
img = Image.new("RGB", (w, h))
px = img.load()
c0 = (0x1d, 0x24, 0x20); c1 = (0x15, 0x1a, 0x17)
cx, cy, rx, ry = w/2, -h*0.10, w*0.75, h*0.60
for y in range(h):
    for x in range(w):
        d = math.sqrt(((x-cx)/rx)**2 + ((y-cy)/ry)**2)
        t = min(1.0, d)
        px[x, y] = tuple(int(c0[i] + (c1[i]-c0[i])*t) for i in range(3))
img = img.resize((1600, 1000), Image.BICUBIC)
img.save(out / "welcome-bg.jpg", quality=88)
print("bg", (out/"welcome-bg.jpg").stat().st_size)

shutil.copyfile(out.parent / "public" / "icon.svg", out / "logo.svg")

def draw_icon(size):
    ss = 4
    S = size * ss
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    u = S / 64.0
    d.rounded_rectangle([2*u, 2*u, 62*u, 62*u], radius=15*u, fill="#1f6f5c")
    for (x, y) in [(32, 15), (46, 41), (18, 41)]:
        d.line([32*u, 32*u, x*u, y*u], fill="#fffdf9", width=int(2.8*u))
    for (x, y, r) in [(32, 15, 4.4), (46, 41, 4.4), (18, 41, 4.4)]:
        d.ellipse([(x-r)*u, (y-r)*u, (x+r)*u, (y+r)*u], fill="#fffdf9")
    d.ellipse([(32-7)*u, (32-7)*u, (32+7)*u, (32+7)*u], fill="#e8b36a")
    return im.resize((size, size), Image.LANCZOS)

for s in [24, 120, 144, 152, 180, 512, 1024]:
    draw_icon(s).save(out / f"icon-{s}.png")
print(sorted(p.name for p in out.iterdir()))
