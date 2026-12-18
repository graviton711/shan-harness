#!/usr/bin/env -S uv run --no-project --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Capture a timed burst of frames, DOM/WAAPI animation timings, and computed CSS design tokens via Chrome/Edge CDP.

Zero external Python dependencies (stdlib only) and zero Playwright/Chromium downloads:
drives system Chrome, Edge, or Chromium directly via Chrome DevTools Protocol (CDP)
so in-process screenshots run at ~10-20 FPS without MCP round-trip overhead.

Outputs in --out:
  frame-NNN.png   timed viewport or clipped PNG frames
  meta.json       timestamps, viewport, DOM/WAAPI animations, canvases, videos
  tokens.json     computed typography, palette, borders, radii, shadows, layout widths

Usage:
  python scripts/capture.py --url <url> --out <dir> [options]

Options:
  --url <url>        Page URL (http(s):// or file://). Required.
  --out <dir>        Output directory for frame-NNN.png + meta.json (default ./frames).
  --viewport <WxH>   Viewport size (default 1440x900).
  --count <n>        Number of frames to capture (default 24).
  --interval <ms>    Target milliseconds between frames (default 150).
  --wait <ms>        Wait after load before first frame (default 1000). Use 0 for entrance motion.
  --slowdown <n>     Slow CSS/WAAPI and GSAP animations by Nx (default 1 = native speed).
  --clip <selector>  CSS selector to clip capture to (omit for full viewport, e.g. hero refs).
  --play <js>        JS expression to trigger/restart motion right before frame 0.
  --scroll <px>      Vertical scroll offset (px) before capture (default 0).
  --timeout <sec>    Navigation load timeout in seconds (default 25).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path


def find_browser() -> str:
    env_bin = os.environ.get("CHROME_BIN") or os.environ.get("BROWSER_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin

    candidates: list[str] = []
    if sys.platform == "win32":
        for root in (
            os.environ.get("PROGRAMFILES", r"C:\Program Files"),
            os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)"),
            os.environ.get("LOCALAPPDATA", ""),
        ):
            if not root:
                continue
            candidates.extend([
                str(Path(root) / "Google" / "Chrome" / "Application" / "chrome.exe"),
                str(Path(root) / "Microsoft" / "Edge" / "Application" / "msedge.exe"),
                str(Path(root) / "Chromium" / "Application" / "chrome.exe"),
                str(Path(root) / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe"),
            ])
    elif sys.platform == "darwin":
        candidates.extend([
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ])
    else:
        for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"):
            found = shutil.which(name)
            if found:
                candidates.append(found)

    for c in candidates:
        if Path(c).is_file():
            return c
    raise RuntimeError("No Chrome/Edge/Chromium binary found. Set CHROME_BIN to the browser executable.")


class CDPClient:
    """Minimal RFC-6455 WebSocket client for local Chrome DevTools Protocol."""

    def __init__(self, ws_url: str, timeout: float = 30.0) -> None:
        parsed = urllib.parse.urlparse(ws_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 80
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query

        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.sock.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("CDP WebSocket handshake closed unexpectedly")
            buf += chunk
        header_end = buf.index(b"\r\n\r\n") + 4
        headers = buf[:header_end].decode("iso-8859-1")
        if " 101 " not in headers.splitlines()[0]:
            raise RuntimeError(f"CDP handshake failed: {headers.splitlines()[0]}")
        self._buf = buf[header_end:]
        self._next_id = 0
        self.events: list[dict] = []

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self.sock.recv(max(65536, n - len(self._buf)))
            if not chunk:
                raise RuntimeError("CDP socket closed mid-frame")
            self._buf += chunk
        out = self._buf[:n]
        self._buf = self._buf[n:]
        return out

    def _send_frame(self, payload: bytes, opcode: int = 0x1) -> None:
        mask = os.urandom(4)
        length = len(payload)
        head = bytearray([0x80 | opcode])
        if length < 126:
            head.append(0x80 | length)
        elif length < 65536:
            head.append(0x80 | 126)
            head.extend(struct.pack("!H", length))
        else:
            head.append(0x80 | 127)
            head.extend(struct.pack("!Q", length))
        head.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.sock.sendall(bytes(head) + masked)

    def _recv_message(self) -> dict:
        fragments: list[bytes] = []
        while True:
            b1, b2 = self._recv_exact(2)
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if masked else b""
            data = self._recv_exact(length)
            if masked:
                data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
            if opcode == 0x8:
                raise RuntimeError("CDP server closed WebSocket")
            if opcode == 0x9:  # ping -> pong
                self._send_frame(data, opcode=0xA)
                continue
            if opcode == 0xA:  # pong
                continue
            fragments.append(data)
            if fin:
                return json.loads(b"".join(fragments).decode("utf-8"))

    def send(self, method: str, params: dict | None = None) -> dict:
        self._next_id += 1
        msg_id = self._next_id
        body = {"id": msg_id, "method": method}
        if params:
            body["params"] = params
        self._send_frame(json.dumps(body).encode("utf-8"))
        while True:
            msg = self._recv_message()
            if msg.get("id") == msg_id:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} failed: {msg['error']}")
                return msg.get("result", {})
            self.events.append(msg)

    def eval_js(self, expr: str) -> object:
        res = self.send(
            "Runtime.evaluate",
            {"expression": expr, "returnByValue": True, "awaitPromise": True},
        )
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS eval error: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for_cdp_target(port: int, timeout: float = 15.0) -> str:
    deadline = time.monotonic() + timeout
    last_err = None
    while time.monotonic() < deadline:
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            conn.request("GET", "/json/list")
            resp = conn.getresponse()
            if resp.status == 200:
                targets = json.loads(resp.read().decode("utf-8"))
                for t in targets:
                    if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                        conn.close()
                        return t["webSocketDebuggerUrl"]
            conn.close()
        except Exception as e:
            last_err = e
        time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for Chrome CDP on port {port}: {last_err}")


def main() -> None:
    p = argparse.ArgumentParser(description="Capture timed animation burst via Chrome/Edge CDP.")
    p.add_argument("--url", required=True, help="URL to capture (http(s):// or file://)")
    p.add_argument("--out", default="frames", help="Output directory for frames + meta.json")
    p.add_argument("--viewport", default="1440x900", help="Viewport WxH (default 1440x900)")
    p.add_argument("--count", type=int, default=24, help="Frames to capture (default 24)")
    p.add_argument("--interval", type=float, default=150.0, help="Target ms between frames (default 150)")
    p.add_argument("--wait", type=float, default=1000.0, help="Wait ms after load before frame 0 (default 1000)")
    p.add_argument("--slowdown", type=float, default=1.0, help="Slow CSS/WAAPI/GSAP animations by Nx (default 1)")
    p.add_argument("--clip", default=None, help="CSS selector to clip each frame to")
    p.add_argument("--play", default=None, help="JS expression to trigger/restart motion")
    p.add_argument("--scroll", type=int, default=0, help="Vertical scroll offset in px before capture")
    p.add_argument("--timeout", type=float, default=25.0, help="Navigation load timeout in seconds")
    args = p.parse_args()

    try:
        vw, vh = (int(x) for x in args.viewport.lower().split("x"))
        assert vw > 0 and vh > 0
    except Exception:
        sys.exit("error: --viewport must be WxH, e.g. 1440x900")
    if args.count < 2:
        sys.exit("error: --count must be >= 2")
    if args.slowdown <= 0:
        sys.exit("error: --slowdown must be > 0")

    out_dir = Path(args.out)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    browser_bin = find_browser()
    port = find_free_port()
    user_data = tempfile.mkdtemp(prefix="contact-sheet-cdp-")
    cmd = [
        browser_bin,
        "--headless=new",
        f"--remote-debugging-port={port}",
        f"--user-data-dir={user_data}",
        f"--window-size={vw},{vh}",
        "--disable-gpu-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        "--mute-audio",
        "about:blank",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cdp: CDPClient | None = None
    try:
        ws_url = wait_for_cdp_target(port, timeout=15.0)
        cdp = CDPClient(ws_url, timeout=max(30.0, args.timeout + 10.0))
        cdp.send("Page.enable")
        cdp.send("Runtime.enable")
        cdp.send(
            "Emulation.setDeviceMetricsOverride",
            {"width": vw, "height": vh, "deviceScaleFactor": 1, "mobile": vw < 600},
        )
        cdp.send("Page.navigate", {"url": args.url})

        # Wait for load event or readyState == complete
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            loaded = any(ev.get("method") == "Page.loadEventFired" for ev in cdp.events)
            if loaded:
                break
            state = cdp.eval_js("document.readyState")
            if state == "complete":
                break
            time.sleep(0.1)

        if args.scroll > 0:
            cdp.eval_js(f"window.scrollTo(0, {args.scroll})")

        if args.wait > 0:
            time.sleep(args.wait / 1000.0)

        # Scroll clip target into view, trigger playExpr, apply slowdown, inspect animations/canvases
        setup_js = f"""
        (() => {{
          const clipSel = {json.dumps(args.clip)};
          const playExpr = {json.dumps(args.play)};
          const slowdown = {json.dumps(args.slowdown)};
          let clipRect = null;
          if (clipSel) {{
            const el = document.querySelector(clipSel);
            if (!el) return {{ error: 'clip selector matched nothing: ' + clipSel }};
            el.scrollIntoView({{ block: 'center', inline: 'center' }});
            const r = el.getBoundingClientRect();
            clipRect = {{ x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height, scale: 1 }};
          }}
          if (playExpr) {{
            try {{ (new Function(playExpr))(); }} catch (e) {{ console.error(e); }}
          }}
          const rate = 1 / slowdown;
          const anims = [];
          for (const a of document.getAnimations()) {{
            try {{
              if (slowdown !== 1) {{
                if (a.updatePlaybackRate) a.updatePlaybackRate(rate);
                else a.playbackRate = rate;
              }}
              const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : {{}};
              const target = a.effect && a.effect.target ? a.effect.target : null;
              const sel = target ? (target.tagName.toLowerCase() + (target.id ? '#' + target.id : '') + (typeof target.className === 'string' && target.className.trim() ? '.' + target.className.trim().split(/\\s+/).slice(0,2).join('.') : '')) : null;
              anims.push({{
                name: a.animationName || a.transitionProperty || a.id || 'waapi',
                state: a.playState,
                duration: t.duration,
                delay: t.delay,
                iterations: t.iterations === Infinity ? 'infinite' : t.iterations,
                easing: t.easing,
                target: sel
              }});
            }} catch (_) {{}}
          }}
          if (slowdown !== 1 && window.gsap && window.gsap.globalTimeline) {{
            try {{ window.gsap.globalTimeline.timeScale(rate); }} catch (_) {{}}
          }}
          const canvases = Array.from(document.querySelectorAll('canvas')).map(c => {{
            const r = c.getBoundingClientRect();
            return {{ width: Math.round(r.width), height: Math.round(r.height), visible: r.width > 0 && r.height > 0 }};
          }});
          const videos = Array.from(document.querySelectorAll('video')).map(v => ({{
            paused: v.paused, duration: isFinite(v.duration) ? v.duration : null,
            width: Math.round(v.getBoundingClientRect().width), height: Math.round(v.getBoundingClientRect().height)
          }}));
          return {{
            title: document.title,
            href: location.href,
            clipRect,
            animationCount: anims.length,
            animations: anims.slice(0, 40),
            canvases: canvases.slice(0, 10),
            videos: videos.slice(0, 10)
          }};
        }})()
        """
        page_info = cdp.eval_js(setup_js)
        if not isinstance(page_info, dict) or page_info.get("error"):
            raise RuntimeError(str(page_info))

        clip_rect = page_info.get("clipRect")
        shot_params: dict = {"format": "png"}
        if clip_rect:
            shot_params["clip"] = clip_rect

        timestamps: list[int] = []
        t0 = time.monotonic()
        for i in range(args.count):
            elapsed_ms = round((time.monotonic() - t0) * 1000)
            res = cdp.send("Page.captureScreenshot", shot_params)
            png_bytes = base64.b64decode(res["data"])
            (out_dir / f"frame-{i:03d}.png").write_bytes(png_bytes)
            timestamps.append(elapsed_ms)
            target_next = (i + 1) * (args.interval / 1000.0)
            wait_s = target_next - (time.monotonic() - t0)
            if i + 1 < args.count and wait_s > 0.002:
                time.sleep(wait_s)

        meta = {
            "url": args.url,
            "finalUrl": page_info.get("href", args.url),
            "title": page_info.get("title", ""),
            "viewport": [vw, vh],
            "clip": args.clip,
            "scroll": args.scroll,
            "waitMs": args.wait,
            "slowdown": args.slowdown,
            "intervalMs": args.interval,
            "timestamps": timestamps,
            "animationCount": page_info.get("animationCount", 0),
            "animations": page_info.get("animations", []),
            "canvases": page_info.get("canvases", []),
            "videos": page_info.get("videos", []),
        }
        (out_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")

        tokens_js = """
        (() => {
          const isVisible = (el) => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const toHex = (c) => {
            if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return null;
            const m = c.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)$/);
            if (!m) return c;
            const a = m[4] === undefined ? 1 : parseFloat(m[4]);
            if (a === 0) return null;
            const hex = '#' + [m[1], m[2], m[3]].map(v => parseInt(v, 10).toString(16).padStart(2, '0')).join('');
            return a < 0.99 ? `${hex} (a=${a.toFixed(2)})` : hex;
          };
          const pickFirst = (sel) => {
            for (const el of document.querySelectorAll(sel)) {
              if (isVisible(el)) return el;
            }
            return null;
          };
          const typoOf = (el) => {
            if (!el) return null;
            const cs = getComputedStyle(el);
            return {
              fontFamily: cs.fontFamily,
              fontSize: cs.fontSize,
              fontWeight: cs.fontWeight,
              lineHeight: cs.lineHeight,
              letterSpacing: cs.letterSpacing,
              color: toHex(cs.color),
              backgroundColor: toHex(cs.backgroundColor),
              borderRadius: cs.borderRadius !== '0px' ? cs.borderRadius : undefined,
              padding: cs.padding !== '0px' ? cs.padding : undefined,
            };
          };
          const typography = {
            body: typoOf(document.body),
            h1: typoOf(pickFirst('h1')),
            h2: typoOf(pickFirst('h2')),
            h3: typoOf(pickFirst('h3')),
            p: typoOf(pickFirst('main p, article p, section p, p')),
            navLink: typoOf(pickFirst('header a, nav a')),
            button: typoOf(pickFirst('main button, main a[class*="btn"], main a[class*="button"], button')),
            code: typoOf(pickFirst('pre code, code, pre')),
          };

          const bgMap = new Map(), fgMap = new Map(), bdMap = new Map(), radMap = new Map(), shMap = new Map();
          const bump = (map, k) => { if (k) map.set(k, (map.get(k) || 0) + 1); };
          const all = Array.from(document.querySelectorAll('body, header, nav, main, section, article, aside, footer, div, button, a, input, table, pre, code')).slice(0, 600);
          for (const el of all) {
            if (!isVisible(el)) continue;
            const cs = getComputedStyle(el);
            bump(bgMap, toHex(cs.backgroundColor));
            bump(fgMap, toHex(cs.color));
            if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') {
              bump(bdMap, `${cs.borderTopWidth} ${toHex(cs.borderTopColor) || cs.borderTopColor}`);
            }
            if (cs.borderRadius && cs.borderRadius !== '0px') bump(radMap, cs.borderRadius);
            if (cs.boxShadow && cs.boxShadow !== 'none') bump(shMap, cs.boxShadow.slice(0, 120));
          }
          const topN = (map, n = 10) => Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }));

          const containers = [];
          for (const sel of ['header', 'nav', 'main', 'section', 'footer']) {
            const el = pickFirst(sel);
            if (!el) continue;
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            containers.push({
              role: sel,
              width: Math.round(r.width),
              height: Math.round(r.height),
              maxWidth: cs.maxWidth,
              padding: cs.padding,
              backgroundColor: toHex(cs.backgroundColor),
            });
          }

          const rootVars = {};
          try {
            const rootStyle = getComputedStyle(document.documentElement);
            let n = 0;
            for (const sheet of Array.from(document.styleSheets)) {
              let rules;
              try { rules = sheet.cssRules; } catch { continue; }
              for (const rule of Array.from(rules || [])) {
                if (rule.selectorText === ':root' && rule.style) {
                  for (const prop of Array.from(rule.style)) {
                    if (prop.startsWith('--') && n < 30) {
                      const val = rootStyle.getPropertyValue(prop).trim();
                      if (val) { rootVars[prop] = val.slice(0, 80); n++; }
                    }
                  }
                }
              }
            }
          } catch (_) {}

          return {
            url: location.href,
            title: document.title,
            viewport: [window.innerWidth, window.innerHeight],
            documentHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
            typography,
            palette: {
              backgrounds: topN(bgMap, 10),
              text: topN(fgMap, 10),
              borders: topN(bdMap, 8),
            },
            surfaces: {
              borderRadii: topN(radMap, 8),
              boxShadows: topN(shMap, 6),
              containers,
            },
            controls: {
              navLinks: document.querySelectorAll('header a, nav a').length,
              buttons: document.querySelectorAll('button').length,
              tables: document.querySelectorAll('table').length,
              inputs: document.querySelectorAll('input, textarea, select').length,
              sections: document.querySelectorAll('section').length,
              svgs: document.querySelectorAll('svg').length,
            },
            rootCssVars: rootVars,
          };
        })()
        """
        tokens = cdp.eval_js(tokens_js)
        if isinstance(tokens, dict):
            (out_dir / "tokens.json").write_text(json.dumps(tokens, indent=2) + "\n", encoding="utf-8")

        print(
            json.dumps(
                {
                    "out": str(out_dir),
                    "frames": len(timestamps),
                    "spanMs": timestamps[-1] if timestamps else 0,
                    "slowdown": args.slowdown,
                    "domAnimations": meta["animationCount"],
                    "canvases": len(meta["canvases"]),
                    "videos": len(meta["videos"]),
                    "tokens": str(out_dir / "tokens.json") if isinstance(tokens, dict) else None,
                }
            )
        )
    finally:
        if cdp is not None:
            cdp.close()
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(user_data, ignore_errors=True)


if __name__ == "__main__":
    main()
