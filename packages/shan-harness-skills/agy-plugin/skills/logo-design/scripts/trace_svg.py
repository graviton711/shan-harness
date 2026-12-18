#!/usr/bin/env python3
"""Trace a raster logo/brandmark image into clean, scalable color + mono SVGs.

Uses vtracer (Rust-backed spline vectorizer) + Pillow border flood-fill background
removal and injects a proper SVG viewBox so the outputs scale cleanly at 16px–512px.
"""
import argparse
import json
import os
import re
import sys
from collections import deque


def ensure_deps():
    missing = []
    try:
        import vtracer  # noqa: F401
    except ImportError:
        missing.append("vtracer")
    try:
        from PIL import Image  # noqa: F401
    except ImportError:
        missing.append("pillow")
    if missing:
        sys.stderr.write(
            f"Missing Python package(s): {', '.join(missing)}. "
            f"Install with: pip install {' '.join(missing)}\n"
        )
        sys.exit(2)


def parse_crop(crop_str, w, h):
    parts = [float(x.strip()) for x in crop_str.split(",")]
    if len(parts) != 4:
        raise ValueError("--crop expects 4 comma-separated numbers: x0,y0,x1,y1")
    # Treat values <= 1.0 as normalized fractions; otherwise pixels
    if all(0.0 <= p <= 1.0 for p in parts):
        return (int(w * parts[0]), int(h * parts[1]), int(w * parts[2]), int(h * parts[3]))
    return (int(parts[0]), int(parts[1]), int(parts[2]), int(parts[3]))


def remove_border_bg(img, tolerance):
    cw, ch = img.size
    px = img.load()
    corners = [px[0, 0][:3], px[cw - 1, 0][:3], px[0, ch - 1][:3], px[cw - 1, ch - 1][:3]]
    bg = max(set(corners), key=corners.count)

    visited = bytearray(cw * ch)
    q = deque()
    for x in range(cw):
        q.append((x, 0))
        q.append((x, ch - 1))
    for y in range(ch):
        q.append((0, y))
        q.append((cw - 1, y))

    while q:
        x, y = q.popleft()
        idx = y * cw + x
        if visited[idx]:
            continue
        visited[idx] = 1
        r, g, b, a = px[x, y]
        if a == 0 or (abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])) < tolerance:
            px[x, y] = (r, g, b, 0)
            if x > 0:
                q.append((x - 1, y))
            if x + 1 < cw:
                q.append((x + 1, y))
            if y > 0:
                q.append((x, y - 1))
            if y + 1 < ch:
                q.append((x, y + 1))
    return img


def normalize_svg(svg_text, w, h, current_color=False):
    if "viewBox=" not in svg_text:
        svg_text = re.sub(
            r"<svg\b[^>]*>",
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}">',
            svg_text,
            count=1,
        )
    if current_color:
        svg_text = re.sub(r'fill="#(?:000000|000)"', 'fill="currentColor"', svg_text, flags=re.I)
    return svg_text


def main():
    parser = argparse.ArgumentParser(description="Vectorize a raster logo/mark into color + mono SVGs.")
    parser.add_argument("input", help="Path to source PNG/JPG/WebP image")
    parser.add_argument("--out-dir", required=True, help="Output directory for SVGs and clean PNG")
    parser.add_argument("--name", default=None, help="Base output filename (defaults to input stem)")
    parser.add_argument("--crop", default=None, help="Optional crop box x0,y0,x1,y1 (0..1 fractions or pixels)")
    parser.add_argument("--remove-bg", action="store_true", help="Flood-fill remove uniform border background")
    parser.add_argument("--bg-tolerance", type=int, default=55, help="RGB Manhattan distance for bg knockout (default 55)")
    parser.add_argument("--pad", type=int, default=16, help="Padding pixels around tight crop (default 16)")
    parser.add_argument("--max-colors", type=int, default=8, help="Max palette colors for color SVG (default 8)")
    parser.add_argument("--speckle", type=int, default=64, help="Min speckle area to keep in color SVG (default 64)")
    parser.add_argument("--layer-diff", type=int, default=32, help="Layer color difference threshold (default 32)")
    args = parser.parse_args()

    ensure_deps()
    import vtracer
    from PIL import Image

    os.makedirs(args.out_dir, exist_ok=True)
    stem = args.name or os.path.splitext(os.path.basename(args.input))[0]

    img = Image.open(args.input).convert("RGBA")
    if args.crop:
        img = img.crop(parse_crop(args.crop, *img.size))
    if args.remove_bg:
        img = remove_border_bg(img, args.bg_tolerance)
        bbox = img.getbbox()
        if bbox:
            w0, h0 = img.size
            p = max(0, args.pad)
            img = img.crop((max(0, bbox[0] - p), max(0, bbox[1] - p), min(w0, bbox[2] + p), min(h0, bbox[3] + p)))

    w, h = img.size
    clean_png = os.path.join(args.out_dir, f"{stem}-clean.png")
    img.save(clean_png)

    # 1. Multi-color vector SVG
    color_svg = os.path.join(args.out_dir, f"{stem}-color.svg")
    cfg = vtracer.Config.poster()
    cfg.max_colors = args.max_colors
    cfg.filter_speckle = args.speckle
    cfg.layer_difference = args.layer_diff
    cfg.corner_threshold = 55
    cfg.path_precision = 1
    cfg.simplify = True
    cfg.optimize = True
    cfg.convert_file(clean_png, color_svg)
    c_text = normalize_svg(open(color_svg, encoding="utf-8").read(), w, h, current_color=False)
    open(color_svg, "w", encoding="utf-8").write(c_text)

    # 2. Single-ink currentColor silhouette SVG
    mono_img = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    mp = mono_img.load()
    cp = img.load()
    for y in range(h):
        for x in range(w):
            if cp[x, y][3] > 64:
                mp[x, y] = (0, 0, 0, 255)
    mono_tmp = os.path.join(args.out_dir, f".{stem}-mono-tmp.png")
    mono_img.save(mono_tmp)
    mono_svg = os.path.join(args.out_dir, f"{stem}-mono.svg")
    try:
        cfg_bw = vtracer.Config.bw()
        cfg_bw.filter_speckle = max(16, args.speckle // 2)
        cfg_bw.corner_threshold = 55
        cfg_bw.path_precision = 1
        cfg_bw.simplify = True
        cfg_bw.optimize = True
        cfg_bw.convert_file(mono_tmp, mono_svg)
    finally:
        if os.path.exists(mono_tmp):
            os.remove(mono_tmp)
    m_text = normalize_svg(open(mono_svg, encoding="utf-8").read(), w, h, current_color=True)
    open(mono_svg, "w", encoding="utf-8").write(m_text)

    print(
        json.dumps(
            {
                "cleanPng": clean_png,
                "colorSvg": color_svg,
                "monoSvg": mono_svg,
                "viewBox": f"0 0 {w} {h}",
                "colorPaths": c_text.count("<path"),
                "monoPaths": m_text.count("<path"),
                "colorBytes": len(c_text),
                "monoBytes": len(m_text),
            }
        )
    )


if __name__ == "__main__":
    main()
