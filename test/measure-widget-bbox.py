"""Measure how much transparent padding the widget clip carries.

If the character only occupies the middle ~84% of the frame, the widget box can
touch the viewport edge while the visible artwork stops ~8% short — which is
exactly what "can only reach 92%" describes.
"""
import subprocess
import pathlib
import imageio_ffmpeg
from PIL import Image

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
CLIP = pathlib.Path(r"D:\APL\ALL\项目\AIagent\DeepSeek\General issues\dsh-thinking-sound\assets\widget.mp4")
OUT = pathlib.Path(r"D:\APL\ALL\项目\AIagent\DeepSeek\General issues\_video-preview")

KEY_LOW = 16

union = None
samples = 0
for index in range(9):
    moment = 0.1 + index * 0.45
    frame_path = OUT / f"bbox-{index}.png"
    result = subprocess.run(
        [FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-ss", str(moment), "-i", str(CLIP),
         "-frames:v", "1", str(frame_path)],
        capture_output=True, text=True, errors="replace")
    if result.returncode != 0 or not frame_path.exists():
        print("skip", moment, result.stderr.strip()[:120])
        continue
    image = Image.open(frame_path).convert("RGB")
    width, height = image.size
    pixels = image.load()
    left, top, right, bottom = width, height, -1, -1
    for y in range(0, height, 2):
        for x in range(0, width, 2):
            r, g, b = pixels[x, y]
            if (r * r + g * g + b * b) ** 0.5 > KEY_LOW:
                if x < left: left = x
                if y < top: top = y
                if x > right: right = x
                if y > bottom: bottom = y
    if right < 0:
        continue
    samples += 1
    box = (left, top, right, bottom)
    union = box if union is None else (
        min(union[0], box[0]), min(union[1], box[1]),
        max(union[2], box[2]), max(union[3], box[3]),
    )

width, height = Image.open(OUT / "bbox-0.png").size
left, top, right, bottom = union
print(f"frames sampled: {samples}  frame: {width}x{height}")
print(f"visible bounds: x {left}..{right}  y {top}..{bottom}")
print(f"padding  left {left/width:.1%}  right {1-(right+1)/width:.1%}  top {top/height:.1%}  bottom {1-(bottom+1)/height:.1%}")
print(f"visible size: {(right-left+1)/width:.1%} x {(bottom-top+1)/height:.1%}")

# square crop centred on the visible bounds
side = max(right - left + 1, bottom - top + 1)
cx = (left + right) // 2
cy = (top + bottom) // 2
x0 = max(0, min(width - side, cx - side // 2))
y0 = max(0, min(height - side, cy - side // 2))
print(f"suggested crop: crop={side}:{side}:{x0}:{y0}")
