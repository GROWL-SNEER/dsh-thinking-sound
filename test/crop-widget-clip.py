"""Re-cut the widget clip to its visible bounds.

The original frame is 480² with the artwork inset (11.7% left, 2.7% bottom), so
the widget box could sit flush against the viewport edge while the visible
character stopped short. Cropping to the measured bounds and keeping that aspect
lets the widget fill its own box exactly.
"""
import subprocess
import pathlib
import imageio_ffmpeg
from PIL import Image

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
SRC = pathlib.Path(r"C:\Users\a3219\Downloads\A41E77B5-12EA-4941-B6D8-C93E29ADC8F9_video_reverse.mp4")
ASSETS = pathlib.Path(r"D:\APL\ALL\项目\AIagent\DeepSeek\General issues\dsh-thinking-sound\assets")
PREVIEW = pathlib.Path(r"D:\APL\ALL\项目\AIagent\DeepSeek\General issues\_video-preview")

# Measured on the previous 480² encode, scaled to the 1920² source (×4).
SOURCE_SCALE = 4
CROP_X, CROP_Y, CROP_W, CROP_H = 56 * SOURCE_SCALE, 0, 423 * SOURCE_SCALE, 467 * SOURCE_SCALE
# H.264 needs even dimensions.
CROP_W -= CROP_W % 2
CROP_H -= CROP_H % 2
SCALE_W = 444
SCALE_H = round(CROP_H * SCALE_W / CROP_W / 2) * 2

target = ASSETS / "widget.mp4"
result = subprocess.run([
    FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
    "-i", str(SRC),
    "-vf", f"crop={CROP_W}:{CROP_H}:{CROP_X}:{CROP_Y},scale={SCALE_W}:{SCALE_H}:flags=lanczos",
    "-an",
    "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-crf", "26",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    str(target),
], capture_output=True, text=True, errors="replace")
print("encode:", "ok" if result.returncode == 0 else result.stderr.strip()[:300])
print(f"size: {target.stat().st_size/1024:.1f} KB  aspect: {SCALE_W}x{SCALE_H} = {SCALE_W/SCALE_H:.4f}")

still = PREVIEW / "widget-cropped-still.png"
subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-ss", "1.5", "-i", str(target),
                "-frames:v", "1", str(still)], capture_output=True, text=True, errors="replace")
image = Image.open(still)
print("still:", image.size)
