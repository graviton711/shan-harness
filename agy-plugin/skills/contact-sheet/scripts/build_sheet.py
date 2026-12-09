#!/usr/bin/env -S uv run --no-project --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=10.0.0", "numpy>=1.26.0"]
# ///
"""Tile a burst of captured frames into one labeled contact sheet a vision model can read.

Pure Python + Pillow + NumPy (no sharp / ImageMagick / ffmpeg required):
  - cumulative-motion keyframe selection (256x256 grayscale mean-abs-diff,
    1.5x-90th-percentile clamp, even sampling along the cumulative motion axis)
  - optional motion-bbox auto-crop (or --no-crop for full hero/reference context)
  - per-cell frame index + timestamp + delta labels, plus slowdown/motion header
  - writes contact-sheet.png and motion.json (quantifies whether motion actually occurred)

Usage:
  python scripts/build_sheet.py <frames-dir> [--select 12] [--edges] [--no-crop]
                                [--max-edge 2200] [--out contact-sheet.png]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont


def load_frames(frames_dir: Path) -> list[Path]:
    files = sorted(
        p for p in frames_dir.iterdir()
        if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
        and p.name != "contact-sheet.png"
    )
    if len(files) < 2:
        sys.exit(f"error: need at least 2 frames in {frames_dir}, found {len(files)}")
    return files


def gray_small(path: Path, size: int = 256) -> np.ndarray:
    with Image.open(path) as im:
        g = im.convert("L").resize((size, size), Image.Resampling.BILINEAR)
        return np.asarray(g, dtype=np.float32)


def select_keyframes(scores: list[float], select: int, edges: bool, even: bool) -> list[int]:
    n = len(scores)
    if n <= select:
        return list(range(n))

    picks: set[int] = {0, n - 1}
    if even:
        for k in range(select):
            picks.add(round(k * (n - 1) / max(1, select - 1)))
        return sorted(picks)

    arr = np.array(scores[1:], dtype=np.float64)
    p90 = float(np.percentile(arr, 90)) if len(arr) else 0.0
    cap = p90 * 1.5 if p90 > 0 else float(arr.max() if len(arr) else 0.0)
    clamped = np.minimum(arr, cap) if cap > 0 else arr
    cum = np.concatenate([[0.0], np.cumsum(clamped)])
    total = float(cum[-1])

    if total <= 1e-6:
        for k in range(select):
            picks.add(round(k * (n - 1) / max(1, select - 1)))
    else:
        for k in range(select):
            target = total * k / max(1, select - 1)
            idx = int(np.searchsorted(cum, target))
            picks.add(min(n - 1, max(0, idx)))

    if edges and n >= 6:
        picks.update([1, 2, n - 3, n - 2])

    return sorted(picks)


def compute_motion_bbox(files: list[Path], margin: int = 24) -> tuple[int, int, int, int] | None:
    with Image.open(files[0]) as im0:
        w, h = im0.size
        prev = np.asarray(im0.convert("L"), dtype=np.int16)

    envelope = np.zeros((h, w), dtype=np.int32)
    step = max(1, len(files) // 24)
    for f in files[step::step] + ([files[-1]] if (len(files) - 1) % step else []):
        with Image.open(f) as im:
            cur = np.asarray(im.convert("L"), dtype=np.int16)
        envelope = np.minimum(255, envelope + np.abs(cur - prev))
        prev = cur

    peak = int(envelope.max())
    if peak < 10:
        return None
    thresh = max(12, int(peak * 0.2))
    ys, xs = np.where(envelope >= thresh)
    if len(xs) == 0:
        return None
    x0 = max(0, int(xs.min()) - margin)
    y0 = max(0, int(ys.min()) - margin)
    x1 = min(w, int(xs.max()) + 1 + margin)
    y1 = min(h, int(ys.max()) + 1 + margin)
    # Only crop if it trims meaningfully without shrinking to a tiny speck
    if (x1 - x0) < 48 or (y1 - y0) < 48 or ((x1 - x0) * (y1 - y0)) > 0.85 * w * h:
        return None
    return (x0, y0, x1, y1)


def pick_grid(n_cells: int, cell_aspect: float, max_edge: int) -> tuple[int, int, int, int]:
    best = (1, n_cells, 100, 100)
    best_area = 0
    gutter = 8
    label_h = 24
    for cols in range(1, n_cells + 1):
        rows = math.ceil(n_cells / cols)
        # Fit cols*cw + (cols+1)*gutter <= max_edge and rows*(ch+label_h) + (rows+1)*gutter <= max_edge
        max_cw = (max_edge - (cols + 1) * gutter) / cols
        max_ch = (max_edge - 44 - (rows + 1) * gutter) / rows - label_h
        if max_cw < 80 or max_ch < 60:
            continue
        cw = min(max_cw, max_ch * cell_aspect)
        ch = cw / cell_aspect
        area = cw * ch
        if area > best_area:
            best_area = area
            best = (cols, rows, int(cw), int(ch))
    return best


def main() -> None:
    p = argparse.ArgumentParser(description="Build a labeled motion contact sheet from captured frames.")
    p.add_argument("frames_dir", type=Path, help="Directory containing frame-NNN.png files")
    p.add_argument("--select", type=int, default=12, help="Target number of keyframes (default 12)")
    p.add_argument("--max-edge", type=int, default=2200, help="Max width/height of output sheet (default 2200)")
    p.add_argument("--no-crop", action="store_true", help="Keep full captured frame (recommended for full hero refs)")
    p.add_argument("--crop-margin", type=int, default=24, help="Padding around auto motion bbox (default 24)")
    p.add_argument("--edges", action="store_true", help="Include launch/settle frames near start and end")
    p.add_argument("--even", action="store_true", help="Sample evenly by frame index instead of motion-weighted")
    p.add_argument("--out", type=Path, default=None, help="Output PNG path (default <frames_dir>/contact-sheet.png)")
    args = p.parse_args()

    files = load_frames(args.frames_dir)
    meta_path = args.frames_dir / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    timestamps: list[float] = meta.get("timestamps", [])
    slowdown = float(meta.get("slowdown", 1.0))

    smalls = [gray_small(f) for f in files]
    scores = [0.0]
    peak_diffs = [0.0]
    changed_counts = [0]
    for i in range(1, len(smalls)):
        diff = np.abs(smalls[i] - smalls[i - 1])
        scores.append(round(float(diff.mean()), 4))
        peak_diffs.append(round(float(diff.max()), 1))
        changed_counts.append(int((diff >= 12.0).sum()))

    picks = select_keyframes(scores, args.select, edges=args.edges, even=args.even)
    bbox = None if args.no_crop else compute_motion_bbox(files, margin=args.crop_margin)

    with Image.open(files[0]) as im0:
        src_w, src_h = im0.size
    crop_w = (bbox[2] - bbox[0]) if bbox else src_w
    crop_h = (bbox[3] - bbox[1]) if bbox else src_h
    aspect = crop_w / max(1, crop_h)

    cols, rows, cell_w, cell_h = pick_grid(len(picks), aspect, args.max_edge)
    gutter = 8
    label_h = 24
    header_h = 38
    sheet_w = cols * cell_w + (cols + 1) * gutter
    sheet_h = header_h + rows * (cell_h + label_h) + (rows + 1) * gutter

    canvas = Image.new("RGB", (sheet_w, sheet_h), (18, 20, 26))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()

    mean_delta = round(float(np.mean(scores[1:])), 4) if len(scores) > 1 else 0.0
    max_delta = round(float(max(scores[1:])), 4) if len(scores) > 1 else 0.0
    peak_px_diff = round(float(max(peak_diffs[1:])), 1) if len(peak_diffs) > 1 else 0.0
    max_changed_px = int(max(changed_counts[1:])) if len(changed_counts) > 1 else 0
    motion_detected = (max_delta >= 0.25) or (peak_px_diff >= 25.0 and max_changed_px >= 4)

    title = meta.get("finalUrl") or meta.get("url") or args.frames_dir.name
    header = (
        f"{title[:65]}  |  {len(picks)}/{len(files)} frames  |  "
        f"{slowdown:g}x  |  motion={'YES' if motion_detected else 'NO'} "
        f"(mean={mean_delta:.2f} peak={peak_px_diff:.0f})  |  "
        f"domAnims={meta.get('animationCount', '?')} canvases={len(meta.get('canvases', []))}"
    )
    draw.rectangle([0, 0, sheet_w, header_h], fill=(28, 32, 42))
    draw.text((12, 12), header, fill=(232, 236, 245), font=font)

    prev_t: float | None = None
    for idx_cell, frame_idx in enumerate(picks):
        r, c = divmod(idx_cell, cols)
        x = gutter + c * (cell_w + gutter)
        y = header_h + gutter + r * (cell_h + label_h + gutter)

        with Image.open(files[frame_idx]) as im:
            rgb = im.convert("RGB")
            if bbox:
                rgb = rgb.crop(bbox)
            resized = rgb.resize((cell_w, cell_h), Image.Resampling.LANCZOS)
        canvas.paste(resized, (x, y + label_h))

        draw.rectangle([x, y, x + cell_w, y + label_h], fill=(32, 36, 48))
        if frame_idx < len(timestamps):
            t_sec = (timestamps[frame_idx] / 1000.0) / slowdown
            dt_str = f" (+{t_sec - prev_t:.2f}s)" if prev_t is not None else ""
            prev_t = t_sec
            lbl = f"#{frame_idx:02d}  t={t_sec:.2f}s{dt_str}  d={scores[frame_idx]:.2f}"
        else:
            lbl = f"#{frame_idx:02d}  d={scores[frame_idx]:.2f}"
        draw.text((x + 6, y + 6), lbl, fill=(215, 222, 235), font=font)
        draw.rectangle([x, y, x + cell_w - 1, y + label_h + cell_h - 1], outline=(62, 68, 84), width=1)

    out_path = args.out or (args.frames_dir / "contact-sheet.png")
    canvas.save(out_path)

    report = {
        "sheet": str(out_path),
        "sheetSize": [sheet_w, sheet_h],
        "selectedFrames": picks,
        "totalFrames": len(files),
        "cropBbox": list(bbox) if bbox else None,
        "motionDetected": motion_detected,
        "meanFrameDelta": mean_delta,
        "maxFrameDelta": max_delta,
        "peakPixelDiff": peak_px_diff,
        "maxChangedPixels256": max_changed_px,
        "frameDeltas": scores,
        "domAnimationCount": meta.get("animationCount", 0),
        "canvases": meta.get("canvases", []),
    }
    (args.frames_dir / "motion.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("sheet", "sheetSize", "totalFrames", "motionDetected", "meanFrameDelta", "maxFrameDelta", "peakPixelDiff", "domAnimationCount")}))


if __name__ == "__main__":
    main()
