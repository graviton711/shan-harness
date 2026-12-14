#!/usr/bin/env python3
"""Render assets/guardrail-demo.gif from a live guardrail-demo run.

The transcript is not hand-written: scripts/guardrail-demo.mjs drives the real
work-state plugin against the Decisions API and prints the resulting events as
JSON. This script only lays those events out as a terminal animation.

The canvas is rendered at 2x so GitHub's scaled-down view stays sharp, and the
schedule is time-based at a constant frame duration so playback does not stutter.
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "guardrail-demo.gif"
DEMO = ROOT / "scripts" / "guardrail-demo.mjs"

SCALE = 2
W, H = 900 * SCALE, 700 * SCALE
TITLE_H = 36 * SCALE
PAD_X = 26 * SCALE
PAD_TOP = 22 * SCALE
LINE_H = 22 * SCALE
FONT_SIZE = 16 * SCALE
FRAME_MS = 50
COMMAND_MS = 520

BG = (13, 17, 23)
BAR = (22, 27, 34)
BORDER = (48, 54, 61)
TEXT = (201, 209, 217)
DIM = (110, 118, 129)
CYAN = (121, 192, 255)
GREEN = (63, 185, 80)
RED = (255, 123, 114)
YELLOW = (210, 153, 34)
WHITE = (240, 246, 252)

FONT_PATH = "C:/Windows/Fonts/consola.ttf"
FONT_BOLD_PATH = "C:/Windows/Fonts/consolab.ttf"

STYLE = {
    "meta": (DIM, False),
    "step": (CYAN, True),
    "plan": (TEXT, False),
    "tool": (TEXT, False),
    "tool-detail": (DIM, False),
    "claim": (TEXT, False),
    "reject": (RED, True),
    "reject-detail": (RED, False),
    "trace": (DIM, False),
    "accept": (GREEN, True),
    "accept-detail": (GREEN, False),
}

GLYPHS = str.maketrans({
    "✗": "x",
    "✔": "√",
    "✓": "√",
    "⟨": "<",
    "⟩": ">",
    "→": "->",
    "‘": "'",
    "’": "'",
    "“": '"',
    "”": '"',
})


def load_events() -> dict:
    res = subprocess.run(
        ["node", str(DEMO), "--json"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    if res.returncode != 0:
        sys.stderr.write(res.stderr)
        raise SystemExit("guardrail demo failed; GIF not rendered")
    payload = json.loads(res.stdout)
    if not payload.get("ok"):
        raise SystemExit("guardrail demo did not produce the expected reject/accept sequence")
    return payload


def wrap_line(text: str, width: int, indent: int) -> list[str]:
    if not text.strip():
        return [""]
    leading = len(text) - len(text.lstrip(" "))
    return textwrap.wrap(
        text,
        width=width,
        subsequent_indent=" " * (leading + indent),
        replace_whitespace=False,
        drop_whitespace=False,
        break_long_words=True,
        break_on_hyphens=False,
    ) or [""]


def build_lines(events: list[dict], font: ImageFont.FreeTypeFont, body_w: int):
    cw = max(1.0, font.getlength("M"))
    width = int(body_w // cw)
    lines: list[tuple[str, tuple[int, int, int], bool, str]] = []
    for event in events:
        kind = event["kind"]
        color, bold = STYLE.get(kind, (TEXT, False))
        text = str(event["text"]).translate(GLYPHS).rstrip()
        indent = 4 if kind in {"reject-detail", "accept-detail"} else 2
        for part in wrap_line(text, width, indent):
            lines.append((part, color, bold, kind))
    return lines


def build_schedule(lines):
    """Return (start_ms, reveal_ms) per line plus the total duration.

    The frame cadence is constant. Only the command, meta lines and section
    headings type on; terminal output prints whole lines so the demo moves at
    reading speed instead of spending its time on character-by-character fills.
    """
    cues: list[tuple[int, int]] = []
    pauses = {
        "meta": 170,
        "step": 330,
        "plan": 360,
        "tool": 320,
        "tool-detail": 380,
        "claim": 320,
        "reject": 360,
        "reject-detail": 560,
        "trace": 420,
        "accept": 380,
        "accept-detail": 560,
    }
    now = COMMAND_MS + 200
    for text, _color, _bold, kind in lines:
        if not text.strip():
            reveal = 0
            pause = 150
        elif kind == "meta":
            reveal = min(220, max(120, len(text) * 6))
            pause = pauses["meta"]
        elif kind == "step":
            reveal = min(300, max(140, len(text) * 6))
            pause = pauses["step"]
        else:
            reveal = 0
            pause = pauses.get(kind, 340)
        cues.append((now, reveal))
        now += reveal + pause
    return cues, now + 1400


def build_palette() -> Image.Image:
    """A fixed palette with gray and accent ramps for smooth text edges."""
    colors = [BG, BAR, BORDER, TEXT, DIM, CYAN, GREEN, RED, YELLOW, WHITE]
    for i in range(1, 49):
        t = i / 48
        colors.append(tuple(round(BG[c] + (WHITE[c] - BG[c]) * t) for c in range(3)))
    for accent in (TEXT, DIM, CYAN, GREEN, RED, YELLOW, WHITE):
        for i in range(1, 21):
            t = i / 20
            colors.append(tuple(round(BG[c] + (accent[c] - BG[c]) * t) for c in range(3)))

    unique: list[tuple[int, int, int]] = []
    for color in colors:
        if color not in unique:
            unique.append(color)
    unique = unique[:256]

    pal_img = Image.new("P", (1, 1))
    flat = [channel for color in unique for channel in color]
    pal_img.putpalette(flat + [0] * (768 - len(flat)))
    return pal_img


def draw_chrome(draw: ImageDraw.ImageDraw, font: ImageFont.FreeTypeFont):
    draw.rectangle((0, 0, W, TITLE_H), fill=BAR)
    draw.line((0, TITLE_H, W, TITLE_H), fill=BORDER)
    dot_y = TITLE_H // 2
    for x, color in ((18 * SCALE, (248, 81, 73)), (36 * SCALE, (210, 153, 34)), (54 * SCALE, (63, 185, 80))):
        r = 5 * SCALE
        draw.ellipse((x - r, dot_y - r, x + r, dot_y + r), fill=color)
    title = "shan-harness  ·  live guardrail demo"
    draw.text((76 * SCALE, 9 * SCALE), title, font=font, fill=TEXT)
    tag = "live gemini-decision-1"
    tw = draw.textlength(tag, font=font)
    draw.text((W - PAD_X - tw, 9 * SCALE), tag, font=font, fill=DIM)


def shown_chars(text: str, start: int, reveal: int, now: int) -> int:
    if now < start:
        return 0
    if now >= start + reveal:
        return len(text)
    return min(len(text), max(1, round(len(text) * (now - start) / reveal)))


def render(lines, cues, total_ms, font, bold_font):
    frames = []
    base = Image.new("RGB", (W, H), BG)
    draw_chrome(ImageDraw.Draw(base), font)
    command = "$ node scripts/guardrail-demo.mjs"
    total_frames = math.ceil(total_ms / FRAME_MS)

    for index in range(total_frames):
        now = index * FRAME_MS
        img = base.copy()
        draw = ImageDraw.Draw(img)
        y = TITLE_H + PAD_TOP

        command_chars = min(len(command), round(len(command) * min(1, now / COMMAND_MS)))
        draw.text((PAD_X, y), command[:command_chars], font=bold_font, fill=WHITE)
        if command_chars < len(command):
            cursor_x = PAD_X + bold_font.getlength(command[:command_chars]) + 2 * SCALE
            draw.rectangle((cursor_x, y + 2 * SCALE, cursor_x + 7 * SCALE, y + LINE_H - 4 * SCALE), fill=CYAN)
        y += LINE_H + 6 * SCALE

        for i, (text, color, bold, _kind) in enumerate(lines):
            start, reveal = cues[i]
            if now < start:
                break
            shown = shown_chars(text, start, reveal, now)
            use = bold_font if bold else font
            draw.text((PAD_X, y), text[:shown], font=use, fill=color)
            revealing = start <= now < start + reveal
            if revealing and (now // 450) % 2 == 0:
                cursor_x = PAD_X + use.getlength(text[:shown]) + 2 * SCALE
                draw.rectangle((cursor_x, y + 2 * SCALE, cursor_x + 7 * SCALE, y + LINE_H - 4 * SCALE), fill=color)
            y += LINE_H

        frames.append(img)
    return frames


def save_gif(frames: list[Image.Image], path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    palette = build_palette()
    quantized = [frame.quantize(palette=palette, dither=Image.NONE) for frame in frames]
    quantized[0].save(
        path,
        save_all=True,
        append_images=quantized[1:],
        duration=FRAME_MS,
        loop=0,
        optimize=True,
        disposal=2,
    )


def main() -> None:
    payload = load_events()
    font = ImageFont.truetype(FONT_PATH, FONT_SIZE)
    bold_font = ImageFont.truetype(FONT_BOLD_PATH, FONT_SIZE)
    lines = build_lines(payload["events"], font, W - 2 * PAD_X)
    cues, total = build_schedule(lines)
    content_h = TITLE_H + PAD_TOP + len(lines) * LINE_H + 30 * SCALE
    if content_h > H:
        raise SystemExit(f"transcript needs {content_h}px, canvas is {H}px; shorten the demo or raise H")
    frames = render(lines, cues, total, font, bold_font)
    save_gif(frames, OUT)
    size_kb = OUT.stat().st_size // 1024
    audits = list(dict.fromkeys(payload.get("audits", [])))
    print(json.dumps({
        "gif": str(OUT.relative_to(ROOT)),
        "frames": len(frames),
        "seconds": round(total / 1000, 1),
        "size_kb": size_kb,
        "lines": len(lines),
        "canvas": [W, H],
        "fps": round(1000 / FRAME_MS, 1),
        "audits": audits,
    }, indent=2))


if __name__ == "__main__":
    main()
