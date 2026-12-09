---
name: contact-sheet
description: Capture live web animations as a labeled multi-frame contact sheet so a vision model can actually see motion (entrance choreography, canvas/WebGL loops, transitions, timing, easing, or motion bugs like snaps, flashes, stutters, and jank). Use BOTH when studying or benchmarking animations on external reference websites (heroes, interactive demos, canvas/WebGL backgrounds) AND when verifying or debugging your own UI animations whenever a single static screenshot is not enough.
gate:
  - a timed multi-frame burst was captured via contact-sheet scripts/capture.py (saving frames, meta.json, and computed tokens.json)
  - a labeled contact-sheet.png was built via scripts/build_sheet.py and read directly to inspect frame-by-frame motion and timing deltas
---

# Contact sheet: seeing motion

You cannot see motion from a single static screenshot. A single still only tells you what a
page looked like at one frozen instant — not how it entered, how fast it moved, what eased,
or how a `<canvas>` / WebGL / `requestAnimationFrame` loop behaves. Turn any live animation
(an external reference website OR your own UI) into one labeled multi-frame contact sheet,
then read it directly.

## When to reach for this

- **Studying reference websites:** Whenever you benchmark or take inspiration from an
  animated hero, interactive product demo, canvas/WebGL background, or scroll/entrance
  sequence on an external site. Never guess how a reference animates from one still frame.
- **Debugging or verifying your own motion:** Whenever the user describes a motion artifact
  ("snaps", "flashes", "jumps", "stutters", "easing is off") or you changed an animation and
  need visual proof that the motion reads cleanly across frames.

## Tools bundled in this skill

Two zero-Node-dependency Python scripts live in `scripts/` beside this `SKILL.md` (substitute
the literal path to this skill directory):

- `scripts/capture.py` — stdlib-only Python driving system Chrome/Edge/Chromium directly via
  Chrome DevTools Protocol (CDP) at ~10–20 FPS (no Playwright or MCP round-trip latency).
  Captures timed PNG frames plus `meta.json` (`document.getAnimations()` timings, `<canvas>`
  and `<video>` inventory) and `tokens.json` (computed typography, palette, borders, radii,
  shadows, container widths, and `:root` CSS variables).
- `scripts/build_sheet.py` — Python + Pillow + NumPy (or `uv run --no-project`) motion-aware
  keyframe selector that stitches frames into a labeled `contact-sheet.png` and `motion.json`
  (`motionDetected`, `meanFrameDelta`, `peakPixelDiff`).

## Mode A — Studying an external reference website's animation

Use `--no-crop` so you see full hero/page choreography, and use `--wait 0` (or `500`) to catch
entrance animations or `--wait 2000` to catch steady-state ambient loops:

```bash
python "<skill-dir>/scripts/capture.py" --url "https://example.com/" --out frames/ref-example --viewport 1440x900 --count 18 --interval 250 --wait 500
python "<skill-dir>/scripts/build_sheet.py" frames/ref-example --select 9 --edges --no-crop
```

Then **read `frames/ref-example/contact-sheet.png`** and inspect `frames/ref-example/tokens.json`
(computed typography, palette, borders, radii, layout widths), `meta.json` (CSS/WAAPI durations,
easings, `<canvas>`/`<video>` presence), and `motion.json`.

## Mode B — Debugging or verifying a specific UI transition

Clip tightly to the moving element and slow CSS/WAAPI/GSAP animations down so fast
transitions (`150–400ms`) don't collapse into 2 blurred frames:

```bash
python "<skill-dir>/scripts/capture.py" --url "http://localhost:3000/" --clip ".modal" --play "document.querySelector('.open-btn').click()" --slowdown 4 --count 30 --interval 80 --out frames/modal-open
python "<skill-dir>/scripts/build_sheet.py" frames/modal-open --select 12 --edges
```

Read `frames/modal-open/contact-sheet.png`:
- Walk cell by cell to spot snaps, overshoots, flashes, or wrong landings.
- Read the `t=...s (+...s)` and `d=...` labels on each cell: a sudden `d=0.00` stretch or
  large time jump means a pause/freeze, even when the end frame looks fine.

## Gotchas

- **Never run bursts through a browser MCP loop.** MCP screenshots take 300–500 ms each and
  miss fast transitions; use `scripts/capture.py` (in-process CDP) instead.
- **`document.getAnimations()` misses `<canvas>` / WebGL / `requestAnimationFrame` loops.**
  Always inspect `contact-sheet.png`, not just DOM animation metadata.
- **Entrance vs. ambient loops:** If `--wait 2000` shows `motionDetected: false`, re-run with
  `--wait 0` (entrance motion) or `--scroll 700` (scroll-triggered section) before concluding
  the site is static.
- **Browser binary override:** `capture.py` auto-discovers Chrome/Edge/Chromium; set
  `CHROME_BIN` if the browser lives in a custom path. (Legacy `scripts/capture.mjs` and
  `scripts/build-sheet.mjs` remain in `scripts/` only for environments with global
  Playwright + sharp.)
