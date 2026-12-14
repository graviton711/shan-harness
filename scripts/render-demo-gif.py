#!/usr/bin/env python3
"""Render assets/guardrail-demo.gif from a live guardrail-demo run.

The transcript is not hand-written: scripts/guardrail-demo.mjs drives the real
work-state plugin against the Decisions API and prints the resulting events as
JSON. This script only lays those events out as a terminal animation.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "guardrail-demo.gif"
DEMO = ROOT / "scripts" / "guardrail-demo.mjs"

W, H = 900, 700
TITLE_H = 36
PAD_X = 26
PAD_TOP = 22
LINE_H = 22
FPS = 10
DURATION_MS = 1000 // FPS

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
    starts: list[int] = []
    reveals: list[int] = []
    frame = 6  # the command line types first
    pauses = {
        "meta": 1,
        "step": 2,
        "plan": 2,
        "tool": 3,
        "claim": 2,
        "reject": 2,
        "reject-detail": 3,
        "trace": 5,
        "accept": 2,
        "accept-detail": 4,
    }
    for text, _color, _bold, kind in lines:
        starts.append(frame)
        reveal = max(2, min(10, (len(text) + 9) // 10))
        reveals.append(reveal)
        frame += reveal + pauses.get(kind, 2)
    return starts, reveals, frame + 24  # hold the finished frame


def draw_chrome(draw: ImageDraw.ImageDraw, font: ImageFont.FreeTypeFont):
    draw.rectangle((0, 0, W, TITLE_H), fill=BAR)
    draw.line((0, TITLE_H, W, TITLE_H), fill=BORDER)
    dot_y = TITLE_H // 2
    for x, color in ((18, (248, 81, 73)), (36, (210, 153, 34)), (54, (63, 185, 80))):
        draw.ellipse((x - 5, dot_y - 5, x + 5, dot_y + 5), fill=color)
    title = "shan-harness  ·  live guardrail demo"
    draw.text((76, 9), title, font=font, fill=TEXT)
    tag = "live gemini-decision-1"
    tw = draw.textlength(tag, font=font)
    draw.text((W - PAD_X - tw, 9), tag, font=font, fill=DIM)


def render(lines, starts, reveals, total_frames, font, bold_font):
    frames = []
    body_w = W - 2 * PAD_X
    base = Image.new("RGB", (W, H), BG)
    base_draw = ImageDraw.Draw(base)
    draw_chrome(base_draw, font)

    # The command line is part of the capture: this is the script that ran.
    command = "$ node scripts/guardrail-demo.mjs"
    for frame in range(total_frames):
        img = base.copy()
        draw = ImageDraw.Draw(img)
        y = TITLE_H + PAD_TOP
        active = None
        active_text = ""

        command_chars = min(len(command), 2 + frame * 2)
        draw.text((PAD_X, y), command[:command_chars], font=bold_font, fill=WHITE)
        if command_chars < len(command):
            cursor_x = PAD_X + bold_font.getlength(command[:command_chars]) + 2
            draw.rectangle((cursor_x, y + 2, cursor_x + 7, y + LINE_H - 4), fill=CYAN)
        y += LINE_H + 6

        for i, (text, color, bold, kind) in enumerate(lines):
            if frame < starts[i]:
                break
            shown = len(text)
            if frame < starts[i] + reveals[i]:
                shown = min(len(text), 1 + (frame - starts[i]) * max(2, (len(text) + reveals[i] - 1) // reveals[i]))
                active = (y, text, color, bold)
            visible = text[:shown]
            use = bold_font if bold else font
            draw.text((PAD_X, y), visible, font=use, fill=color)
            if active and active[0] == y:
                cursor_x = PAD_X + use.getlength(visible) + 2
                if frame % 6 < 3:
                    draw.rectangle((cursor_x, y + 2, cursor_x + 7, y + LINE_H - 4), fill=color)
                active_text = text
            y += LINE_H

        # No footer: the last accepted claim is the end of the story.
        frames.append(img)
    return frames


def save_gif(frames: list[Image.Image], path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    # A fixed palette keeps the text colors stable across frames and cuts the
    # GIF far below a full RGB frame set.
    palette_colors = [
        BG, BAR, BORDER, TEXT, DIM, CYAN, GREEN, RED, YELLOW, WHITE,
        (8, 10, 14), (30, 36, 44), (70, 78, 90), (150, 158, 170), (175, 190, 210),
        (40, 100, 130), (30, 80, 45), (120, 55, 50), (100, 80, 30), (90, 96, 106),
        (60, 66, 76), (24, 58, 74), (80, 30, 28), (55, 45, 20), (220, 230, 240),
    ]
    pal_img = Image.new("P", (1, 1))
    flat = [channel for color in palette_colors for channel in color]
    pal_img.putpalette(flat + [0] * (768 - len(flat)))
    quantized = [frame.quantize(palette=pal_img, dither=Image.NONE) for frame in frames]
    quantized[0].save(
        path,
        save_all=True,
        append_images=quantized[1:],
        duration=DURATION_MS,
        loop=0,
        optimize=True,
        disposal=2,
    )


def main() -> None:
    payload = load_events()
    font = ImageFont.truetype(FONT_PATH, 16)
    bold_font = ImageFont.truetype(FONT_BOLD_PATH, 16)
    lines = build_lines(payload["events"], font, W - 2 * PAD_X)
    starts, reveals, total = build_schedule(lines)
    content_h = TITLE_H + PAD_TOP + len(lines) * LINE_H + 30
    if content_h > H:
        raise SystemExit(f"transcript needs {content_h}px, canvas is {H}px; shorten the demo or raise H")
    frames = render(lines, starts, reveals, total, font, bold_font)
    save_gif(frames, OUT)
    size_kb = OUT.stat().st_size // 1024
    audits = list(dict.fromkeys(payload.get("audits", [])))
    print(json.dumps({
        "gif": str(OUT.relative_to(ROOT)),
        "frames": len(frames),
        "seconds": round(len(frames) * DURATION_MS / 1000, 1),
        "size_kb": size_kb,
        "lines": len(lines),
        "audits": audits,
    }, indent=2))


if __name__ == "__main__":
    main()
