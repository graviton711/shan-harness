import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const DECISION_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-2";
const SHARED_BACKOFF_FILE = join(tmpdir(), "shan-decision-backoff.json");

function readSharedBackoff() {
  try {
    return Number(JSON.parse(readFileSync(SHARED_BACKOFF_FILE, "utf8"))?.until ?? 0) || 0;
  } catch {
    return 0;
  }
}

function writeSharedBackoff(until, key) {
  if (!key || /^test-/i.test(key)) return;
  try {
    writeFileSync(SHARED_BACKOFF_FILE, JSON.stringify({ until }) + "\n", "utf8");
  } catch {}
}

export function readStdinJson() {
  try {
    const raw = readFileSync(0, "utf8").trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function trace(name, line) {
  try {
    appendFileSync(join(tmpdir(), `agy-${name}.log`), `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

export function redactSecrets(text) {
  return String(text ?? "")
    .replace(/\b(?:vcp|ghp|gho|ghu|ghs|ghr|glpat|xox[baprs])_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[A-Za-z0-9._-]{20,})\b/g, "[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED]")
    .replace(/(\b(?:token|api[_-]?key|password|secret)\b\s*[:=]\s*["']?)([^\s"',;}{]{8,})(["']?)/gi, "$1[REDACTED]$3");
}

export function clip(value, max) {
  const s = redactSecrets(typeof value === "string" ? value : JSON.stringify(value ?? ""));
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function decisionKey() {
  const env = process.env.GEMINI_DECISION_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (env && env.trim()) return env.trim();
  const candidates = [
    join(homedir(), ".config", "opencode", ".secrets", "gemini-decision-key"),
    join(homedir(), ".gemini", "config", ".secrets", "gemini-decision-key"),
  ];
  for (const file of candidates) {
    try {
      const val = readFileSync(file, "utf8").trim();
      if (val) return val;
    } catch {}
  }
  return "";
}

export function resolveTimeZone() {
  return process.env.SHAN_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export async function askDecisions(input, questions, timeoutMs = 8000) {
  const key = decisionKey();
  if (!key) return { ok: false, reason: "no-key" };
  if (!/^test-/i.test(key) && Date.now() < readSharedBackoff()) {
    return { ok: false, reason: "shared-cooldown" };
  }
  const payload = JSON.stringify({ model: DECISION_MODEL, input, questions });
  const deadline = Date.now() + timeoutMs;
  try {
    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 500) return { ok: false, reason: "timeout-budget" };
      res = await fetch(DECISION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: payload,
        signal: AbortSignal.timeout(remaining),
      });
      if (res.status !== 429 || attempt === 1) break;
      writeSharedBackoff(Date.now() + 30_000, key);
      const waitMs = Math.min(4000, deadline - Date.now() - 1500);
      if (waitMs <= 0) break;
      await new Promise((r) => setTimeout(r, waitMs));
    }
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) writeSharedBackoff(Date.now() + 30_000, key);
      return { ok: false, reason: `http-${res.status}` };
    }
    const body = await res.json();
    return { ok: true, answers: body.answers ?? {} };
  } catch (err) {
    return { ok: false, reason: String(err).slice(0, 80) };
  }
}

export function dataDir() {
  const base = process.env.PLUGIN_DATA || join(tmpdir(), "shan-harness-agy-data");
  mkdirSync(base, { recursive: true });
  return base;
}

export function loadJson(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
    renameSync(tmpPath, filePath);
  } catch {
    try {
      unlinkSync(tmpPath);
    } catch {}
  }
}

export function readTranscript(transcriptPath, maxLines = 400, maxBytes = 512 * 1024) {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  try {
    const size = statSync(transcriptPath).size;
    let raw;
    if (size <= maxBytes) {
      raw = readFileSync(transcriptPath, "utf8");
    } else {
      const fd = openSync(transcriptPath, "r");
      try {
        const buf = Buffer.alloc(maxBytes);
        const bytesRead = readSync(fd, buf, 0, maxBytes, size - maxBytes);
        raw = buf.toString("utf8", 0, bytesRead);
        const firstNl = raw.indexOf("\n");
        if (firstNl !== -1) raw = raw.slice(firstNl + 1);
      } finally {
        closeSync(fd);
      }
    }
    const lines = raw.split(/\r?\n/).filter(Boolean).slice(-maxLines);
    const entries = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line));
      } catch {}
    }
    return entries;
  } catch {
    return [];
  }
}
