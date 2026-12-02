"""Apply the chosen rounded icon to the plugin package.

Radius 112 on a 512px canvas (~22%) was picked from the preview sheet. WebP is
the only format that keeps transparency under the 256 KiB icon budget: the same
art as PNG at 512px is ~385 KiB.
"""
from PIL import Image, ImageDraw
import pathlib

SRC = pathlib.Path(r"C:\Users\a3219\.dsh\attachments\v1\objects\1a\1a5740790972d70bbffb3c4d7d073cbdf23bc3fafda7a711884920c4686e8aa6")
ASSETS = pathlib.Path(r"D:\APL\ALL\项目\AIagent\DeepSeek\General issues\dsh-thinking-sound\assets")

RADIUS_RATIO = 112 / 512
SUPERSAMPLE = 4


def rounded_at(size: int) -> Image.Image:
    """Render the artwork square at `size` with the chosen corner radius."""
    art = Image.open(SRC).convert("RGB").resize((size, size), Image.LANCZOS)
    big = size * SUPERSAMPLE
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, big - 1, big - 1),
        radius=int(round(RADIUS_RATIO * size)) * SUPERSAMPLE,
        fill=255,
    )
    mask = mask.resize((size, size), Image.LANCZOS)
    out = art.convert("RGBA")
    out.putalpha(mask)
    return out


for size, name in ((512, "icon.webp"), (180, "icon-180.webp")):
    icon = rounded_at(size)
    target = ASSETS / name
    icon.save(target, "WEBP", quality=92, method=6)
    print(f"{name:14} {size}x{size}  {target.stat().st_size:>6} B")

for stale in ("icon.jpg", "icon-180.jpg"):
    path = ASSETS / stale
    if path.exists():
        path.unlink()
        print("removed", stale)
