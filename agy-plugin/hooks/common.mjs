import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const DECISION_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-1";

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

export async function askDecisions(input, questions, timeoutMs = 8000) {
  const key = decisionKey();
  if (!key) return { ok: false, reason: "no-key" };
  const payload = JSON.stringify({ model: DECISION_MODEL, input, questions });
  try {
    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await fetch(DECISION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status !== 429 || attempt === 1) break;
      await new Promise((r) => setTimeout(r, 6000));
    }
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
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
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
  } catch {}
}

export function readTranscript(transcriptPath, maxLines = 400) {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  try {
    const raw = readFileSync(transcriptPath, "utf8");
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
