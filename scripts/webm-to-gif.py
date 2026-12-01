#!/usr/bin/env python3
"""Convert extracted PNG video frames into a compact, sharp animated GIF.

Memory-bounded two-pass encoder:
  1. Streams frames one-by-one (keeping only the previous frame in memory) to
     collapse consecutive visually identical frames into exact ms durations.
  2. Builds a 256-color MedianCut palette from 12 thumbnails across the 5 acts,
     then quantizes only the unique frames into 8-bit indexed ('P') images.
"""
from __future__ import annotations

import glob
import os
import sys
from PIL import Image, ImageChops


def nearly_identical(a: Image.Image, b: Image.Image) -> bool:
    # Ignore tiny 1-2 level VP9 compression noise so static holds collapse cleanly
    diff = ImageChops.difference(a, b).point(lambda px: 0 if px <= 4 else 255)
    return diff.getbbox() is None


def build_gif(
    frames_dir: str,
    out_gif: str,
    fps: float = 8.0,
    target_width: int = 1120,
) -> None:
    paths = sorted(glob.glob(os.path.join(frames_dir, "f_*.png")))
    if not paths:
        raise SystemExit(f"No frames found in {frames_dir}")

    frame_ms = round(1000.0 / fps)
    unique_paths: list[str] = []
    durations: list[int] = []

    prev_small: Image.Image | None = None
    for p in paths:
        with Image.open(p) as raw:
            small = raw.convert("RGB").resize((320, 200), Image.Resampling.BILINEAR)
        if prev_small is not None and nearly_identical(prev_small, small):
            durations[-1] += frame_ms
        else:
            unique_paths.append(p)
            durations.append(frame_ms)
            prev_small = small

    total_sec = sum(durations) / 1000.0
    print(
        f"[gif] raw_frames={len(paths)} unique_frames={len(unique_paths)} "
        f"total_duration={total_sec:.2f}s"
    )

    sample_step = max(1, len(unique_paths) // 14)
    sample_paths = list(unique_paths[::sample_step][:14])
    for tail_idx in (-1, -3):
        if abs(tail_idx) <= len(unique_paths) and unique_paths[tail_idx] not in sample_paths:
            sample_paths.append(unique_paths[tail_idx])
    thumb_w, thumb_h = 640, 400
    strip = Image.new("RGB", (thumb_w, thumb_h * len(sample_paths)))
    for idx, sp in enumerate(sample_paths):
        with Image.open(sp) as raw:
            thumb = raw.convert("RGB").resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
        strip.paste(thumb, (0, idx * thumb_h))
    master_palette = strip.quantize(
        colors=256,
        method=Image.Quantize.MAXCOVERAGE,
        dither=Image.Dither.NONE,
    )
    del strip

    quantized: list[Image.Image] = []
    for up in unique_paths:
        with Image.open(up) as raw:
            rgb = raw.convert("RGB")
            if rgb.width != target_width:
                target_h = round(rgb.height * (target_width / rgb.width))
                rgb = rgb.resize((target_width, target_h), Image.Resampling.LANCZOS)
            p_img = rgb.quantize(palette=master_palette, dither=Image.Dither.NONE)
        quantized.append(p_img)

    os.makedirs(os.path.dirname(out_gif), exist_ok=True)
    quantized[0].save(
        out_gif,
        save_all=True,
        append_images=quantized[1:],
        duration=durations,
        loop=0,
        optimize=True,
    )
    size_mb = os.path.getsize(out_gif) / (1024 * 1024)
    print(f"[gif] wrote {out_gif} ({size_mb:.2f} MB, {total_sec:.2f}s)")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("Usage: webm-to-gif.py <frames_dir> <out_gif> [fps]")
    fps_arg = float(sys.argv[3]) if len(sys.argv) > 3 else 8.0
    build_gif(sys.argv[1], sys.argv[2], fps_arg)
