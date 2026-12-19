// Work state: keep the current todo item and its skill gate in the hot part of
// the request, and refuse to close an item without evidence.
//
// Why: a todo injected into the system prompt sits at the start of a long
// context and loses to the last tool result when the next action is chosen.
// The Girder session of 2026-12-04 received 230 such injections and still did
// one `eval` per reference site. This plugin writes the same information into
// the last message before each request and into every tool result, and it
// rebuilds both from storage so compaction cannot delete them.
//
// Deterministic completion gate:
//   - the blocking path is key-free and offline: a completion claim is
//     refused when the ledger shows a meaningful file edit (docs, images and
//     lockfiles excluded) with no passing verification command after it, or
//     when the item lacks a [skills: ...] annotation / has an unloaded bound
//     skill;
//   - the optional Gemini judge (only when a Decisions API key is present and
//     SHAN_JUDGE is not off) grades semantic lines: the item's stated
//     position, generic outcome, and authored skill `gate:` lines. Its scores
//     are advisory and can never block a claim;
//   - the footer shows deterministic facts and the last advisory audit, never
//     an inferred verdict.
//
// Hooks (V2, OpenCode 2.4.5):
//   session.hook("context")           append the work-state message (last message)
//   tool.hook("execute.after")        append the gate footer to tool results
//   tool.hook("execute.after")        merge todowrite, enforce the gate on claim
//   session.hook("experimental.idle") refresh the ledger; optional advisory audit
//
// Trace: %TEMP%/work-state.log
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE = "user.work-state";
const TRACE_FILE = join(tmpdir(), "work-state.log");
const EVENT_DIR = join(tmpdir(), "work-state-events");
const SHARED_BACKOFF_FILE = join(tmpdir(), "shan-decision-backoff.json");
const DECISION_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-2";
const DECISION_KEY_FILE = join(homedir(), ".config", "opencode", ".secrets", "gemini-decision-key");
const MAX_CHECKS = 16;
const AUDIT_MIN_MS = 60_000;
const AUDIT_EVENTS = 10;
// Bump when the gate rules change: the cache key and every derived gate
// include it, so a changed rule re-derives instead of judging stale criteria.
const GATE_VERSION = "8";
const LOG_HEAD = 8;
const LOG_TAIL = 22;
const INDEX_HEAD = 30;
const INDEX_TAIL = 90;

const trace = (line) => {
  try {
    appendFileSync(TRACE_FILE, new Date().toISOString() + " " + line + "\n");
  } catch {}
};
const tag = (id) => String(id || "global").slice(-8);
const clip = (value, max) => {
  const s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};
const redactSecrets = (text) =>
  String(text ?? "")
    .replace(/\b(?:vcp|ghp|gho|ghu|ghs|ghr|glpat|xox[baprs])_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[A-Za-z0-9._-]{20,})\b/g, "[REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED]")
    .replace(/(\b(?:token|api[_-]?key|password|secret)\b\s*[:=]\s*["']?)([^\s"',;}{]{8,})(["']?)/gi, "$1[REDACTED]$3");

// A brief's coverage map, last route and conclusion sit at the end. A head-only
// excerpt hides exactly the evidence a gate asks for, so long evidence keeps
// both ends; `clip` stays for labels and one-line inputs.
const clipEvidence = (value, max) => {
  const s = redactSecrets(typeof value === "string" ? value : JSON.stringify(value ?? ""));
  if (s.length <= max) return s;
  const head = Math.floor((max - 3) / 2);
  const tail = max - 3 - head;
  return s.slice(0, head) + "\n…\n" + s.slice(-tail);
};

// A tool input is judged by what it was aimed at, not by the first 260
// characters of a file body. Put the path (or command, or skill id) first.
function inputSummary(input) {
  if (!input || typeof input !== "object") return redactSecrets(clip(input, 260));
  const path = input.path ?? input.filePath;
  if (path) {
    // A read's range says which part of the file was seen; without it the
    // judge cannot tell a full read from one line of a 900-line file.
    const range =
      input.offset != null || input.limit != null
        ? ` offset=${input.offset ?? 0} limit=${input.limit ?? "-"}`
        : "";
    const body = input.content ?? input.newString ?? input.oldString ?? "";
    const context = ["fullPage", "viewport", "url", "selector", "mobile", "deviceScaleFactor"]
      .filter((key) => input[key] !== undefined)
      .map((key) => `${key}=${clip(input[key], 80)}`)
      .join(" ");
    return redactSecrets(`path=${path}${range}${context ? " " + context : ""}`) + (body ? ` | ${clipEvidence(body, 600)}` : "");
  }
  if (input.command) return redactSecrets(clip(input.command, 260));
  return redactSecrets(clip(input, 260));
}

// ---------------------------------------------------------------------------
// Deterministic ledger gate: an edit must be followed by a passing
// verification command before a completion claim can be accepted. No model,
// API key, or network call is involved in this check.
// ---------------------------------------------------------------------------

const EDIT_TOOL_RE =
  /^(?:functions\.)?(?:write|edit|multiedit|patch|apply_patch|write_file|edit_file|str_replace_editor)$/i;
const SHELL_TOOL_RE =
  /^(?:functions\.)?(?:bash|shell|sh|zsh|powershell|pwsh|run_command|terminal|exec|run_terminal_cmd)$/i;
const IGNORED_EDIT_EXT_RE =
  /\.(?:md|mdx|mdx?|txt|rst|log|png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif)$/i;
const IGNORED_TEMP_DIR_RE = /(?:^|\/)(?:\.temp|tmp|temp|\.visual-ratchet|\.scratch|scratch)\//i;
const IGNORED_LOCK_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "gemfile.lock",
  "composer.lock",
  "go.sum",
]);
const IGNORED_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "nul",
  "null",
  "$null",
  "&1",
  "&2",
]);
const DEFAULT_VERIFY_RE = new RegExp(
  [
    String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|check|tsc)\b`,
    String.raw`\b(?:npm|pnpm|yarn|bun)\s+run\s+[\w:-]*(?:test|lint|check|typecheck|build)[\w:-]*\b`,
    String.raw`\b(?:npx\s+)?(?:vitest|jest|mocha)\b`,
    String.raw`\bpytest\b`,
    String.raw`\b(?:python3?|py)\s+-m\s+(?:pytest|unittest)\b`,
    String.raw`\bnode\s+--test\b`,
    String.raw`\bcargo\s+(?:test|build|clippy|check)\b`,
    String.raw`\bgo\s+(?:test|build|vet)\b`,
    String.raw`\bmvn\s+(?:test|verify)\b`,
    String.raw`\bgradle\s+(?:test|check)\b`,
    String.raw`\bdotnet\s+test\b`,
    String.raw`\bswift\s+test\b`,
    String.raw`\b(?:make|just)\s+(?:test|check)\b`,
    String.raw`\btsc\b`,
    String.raw`\beslint\b`,
    String.raw`\bruff\s+check\b`,
    String.raw`\bprettier\s+--check\b`,
  ].join("|"),
  "i",
);
const REDIRECT_RE = /(?:^|[^<>&=-])>>?\s*(?![&])(?:"([^"]+)"|'([^']+)'|([^\s"'|;&]+))/g;
const ROUTINE_VERIFY_CMD_RE =
  /\b(?:npm|pnpm|yarn|bun)\b|\b(?:npx|node|python3?|py|deno|cargo|go|mvn|gradle|dotnet|swift|make|just|uv)\b|\b(?:pytest|vitest|jest|mocha|tsc|eslint|prettier|ruff)\b/i;
const BEHAVIORAL_VERIFY_RE = new RegExp(
  [
    String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:[\w:-]*test[\w:-]*|e2e|spec)\b`,
    String.raw`\b(?:npx\s+)?(?:vitest|jest|mocha|playwright|cypress|ava|tap)\b`,
    String.raw`\bpytest\b`,
    String.raw`\b(?:python3?|py)\s+-m\s+(?:pytest|unittest)\b`,
    String.raw`\bnode\s+--test\b`,
    String.raw`\bcargo\s+test\b`,
    String.raw`\bgo\s+test\b`,
    String.raw`\bmvn\s+(?:test|verify)\b`,
    String.raw`\bgradle\s+test\b`,
    String.raw`\bdotnet\s+test\b`,
    String.raw`\bswift\s+test\b`,
    String.raw`\b(?:make|just)\s+test\b`,
  ].join("|"),
  "i",
);
const PROBE_TOOL_RE = /^(?:browse|.*browse.*|playwright.*|devtools.*|websearch|webfetch|search_web|execute|subagent|task|invoke_subagent)$/i;
const RUNTIME_PROBE_TOOL_RE = /^(?:browse|.*browse.*|playwright.*|devtools.*|execute)$/i;
const SUBAGENT_TOOL_RE = /^(?:subagent|task|invoke_subagent)$/i;
const EXPLORE_TOOL_RE = /^(?:read|read_file|grep|glob|list|websearch|webfetch|search_web)$/i;
const EXPLORE_NUDGE_THRESHOLD = 6;
const CONTRADICTION_RE =
  /\b(?:still\s+(?:broken|fail(?:s|ing)?|buggy|happening|running\s+into|doesn'?t\s+work|not\s+working|the\s+same)|same\s+(?:error|bug|issue|problem)|not\s+fixed|didn'?t\s+fix|hasn'?t\s+fixed|nothing\s+(?:different|changed)|haven'?t\s+(?:found|knew|known)\s+the\s+root\s+cause)\b|(?:vẫn\s+(?:lỗi|bị|như\s+cũ|không\s+chạy)|chưa\s+(?:sửa\s+được|hết\s+lỗi))/iu;

function verifyPattern() {
  const custom = String(process.env.SHAN_VERIFY_PATTERN ?? "").trim();
  if (custom) {
    try {
      return new RegExp(custom, "i");
    } catch (error) {
      trace("bad SHAN_VERIFY_PATTERN " + String(error).slice(0, 80));
    }
  }
  return DEFAULT_VERIFY_RE;
}

// Commands can carry the words "npm test" inside an echo or commit message.
// Match against the command with quoted literals removed so only an actual
// invocation counts.
function stripQuoted(command) {
  return String(command ?? "").replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, " ");
}

function isVerificationCommand(command) {
  return verifyPattern().test(stripQuoted(command));
}

function verificationKind(command) {
  const core = stripQuoted(command);
  const custom = String(process.env.SHAN_VERIFY_PATTERN ?? "").trim();
  if (custom && verifyPattern().test(core)) return "behavioral";
  if (BEHAVIORAL_VERIFY_RE.test(core)) return "behavioral";
  if (DEFAULT_VERIFY_RE.test(core)) return "build_only";
  return "none";
}

function isProbeEvent(event) {
  const tool = String(event?.tool ?? "");
  if (PROBE_TOOL_RE.test(tool)) return true;
  if (SHELL_TOOL_RE.test(tool)) {
    const command =
      typeof event.cmd === "string" && event.cmd
        ? event.cmd
        : typeof event.input === "object"
          ? commandOf(event.input)
          : String(event.input ?? "");
    if (!command || editInfo(event).edit) return false;
    return verificationKind(command) !== "build_only";
  }
  return false;
}

function isBehavioralVerifyEvent(event) {
  const tool = String(event?.tool ?? "");
  if (RUNTIME_PROBE_TOOL_RE.test(tool)) {
    return event?.ok !== false && event?.status !== "error";
  }
  if (!isVerificationEvent(event)) return false;
  const command =
    typeof event.cmd === "string" && event.cmd
      ? event.cmd
      : typeof event.input === "object"
        ? commandOf(event.input)
        : String(event.input ?? "");
  return verificationKind(command) === "behavioral" && verificationPassed(event);
}

function ignoredEditPath(path) {
  const raw = String(path ?? "").trim().replace(/^["']|["']$/g, "");
  if (!raw) return true;
  const normalized = raw.replace(/\\/g, "/");
  if (IGNORED_TEMP_DIR_RE.test(normalized)) return true;
  const base = normalized.split("/").pop().toLowerCase();
  if (IGNORED_TARGETS.has(base) || IGNORED_TARGETS.has(raw.toLowerCase())) return true;
  if (IGNORED_LOCK_BASENAMES.has(base)) return true;
  return IGNORED_EDIT_EXT_RE.test(base);
}

// Raw edit path metadata for state/transcript events. A write/edit input has
// one path; apply_patch may carry several in its patch text.
function extractEditPaths(input) {
  if (!input || typeof input !== "object") return [];
  const out = [];
  const raw = input.path ?? input.filePath ?? input.file_path ?? input.file ?? input.filepath;
  if (Array.isArray(raw)) for (const item of raw) if (item) out.push(String(item));
  else if (raw) out.push(String(raw));
  if (!out.length && typeof input.patch === "string") {
    for (const match of input.patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) {
      out.push(match[1].trim());
    }
  }
  if (!out.length && Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      const p = edit?.filePath ?? edit?.file_path ?? edit?.path;
      if (p) out.push(String(p));
    }
  }
  return [...new Set(out)].slice(0, 20);
}

function commandOf(input) {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return "";
  return String(input.command ?? input.cmd ?? input.script ?? "");
}

// Parse a shell command into the files it writes. Redirections, tee,
// touch, rm, mv, cp, sed -i, git apply, git checkout --, git restore.
function shellEditPaths(command) {
  const cmd = String(command ?? "");
  const paths = [];
  for (const match of cmd.matchAll(REDIRECT_RE)) {
    const target = match[1] || match[2] || match[3];
    if (target) paths.push(target);
  }
  let mutator = false;
  for (const segment of cmd.split(/\s*(?:&&|\|\||[;|\n])\s*/)) {
    const match = segment.match(
      /^\s*(?:sudo\s+)?(tee|touch|rm|mv|cp|sed\s+-i|perl\s+-pi|git\s+apply|git\s+checkout\s+--|git\s+restore)\b(.*)$/i,
    );
    if (!match) continue;
    mutator = true;
    if (/^git\s+apply/i.test(match[1])) {
      paths.push("patch");
      continue;
    }
    const tokens = (match[2].match(/"[^"]*"|'[^']*'|\S+/g) || []).map((token) =>
      token.replace(/^["']|["']$/g, ""),
    );
    if (/^sed\s+-i/i.test(match[1])) {
      const nonFlags = tokens.filter((token) => !token.startsWith("-") && !/^\d+$/.test(token));
      // The first non-flag token is the sed script; the remaining tokens are files.
      paths.push(...(nonFlags.length > 1 ? nonFlags.slice(1) : nonFlags));
      continue;
    }
    for (const token of tokens) {
      if (!token || token.startsWith("-") || /^\d+$/.test(token)) continue;
      paths.push(token);
    }
  }
  if (!paths.length) return mutator ? { edit: true, path: "file" } : { edit: false, path: "" };
  const meaningful = paths.filter((path) => path && !ignoredEditPath(path));
  if (!meaningful.length) return { edit: false, path: "" };
  return { edit: true, path: meaningful[0] };
}

function editInfo(event) {
  const tool = String(event?.tool ?? "");
  if (EDIT_TOOL_RE.test(tool)) {
    let paths = Array.isArray(event.paths) ? event.paths : [];
    if (!paths.length && event.input && typeof event.input === "object") paths = extractEditPaths(event.input);
    if (!paths.length && typeof event.input === "string") {
      const match = event.input.match(
        /^path=([^|\n]+?)(?:\s+(?:offset|limit|fullPage|viewport|url|selector|mobile|deviceScaleFactor)=|\s*\|)/,
      );
      if (match) paths = [match[1].trim()];
    }
    if (!paths.length) return { edit: true, path: "file" };
    const meaningful = paths.filter((path) => path && !ignoredEditPath(path));
    if (!meaningful.length) return { edit: false, path: "" };
    return { edit: true, path: meaningful[0] };
  }
  if (SHELL_TOOL_RE.test(tool)) {
    const command =
      typeof event.cmd === "string" && event.cmd
        ? event.cmd
        : typeof event.input === "object"
          ? commandOf(event.input)
          : String(event.input ?? "");
    if (!command) return { edit: false, path: "" };
    if (isVerificationCommand(command)) return { edit: false, path: "" };
    return shellEditPaths(command);
  }
  return { edit: false, path: "" };
}

function isVerificationEvent(event) {
  const tool = String(event?.tool ?? "");
  if (!SHELL_TOOL_RE.test(tool)) return false;
  const command =
    typeof event.cmd === "string" && event.cmd
      ? event.cmd
      : typeof event.input === "object"
        ? commandOf(event.input)
        : String(event.input ?? "");
  if (!command) return false;
  return isVerificationCommand(command);
}

// A tool's status being "completed" only means OpenCode ran it, not that the
// command exited zero. Read failure markers from the captured output and the
// tool error status; a custom command with an unusual nonzero format may be
// misread (configure SHAN_VERIFY_PATTERN for those).
function verificationPassed(event) {
  if (!event || event.ok === false || event.status === "error") return false;
  const out = String(event.out ?? event.output ?? "");
  if (/\b(?:exit code|exit status|exited with code)\s+(?!0\b)\d+/i.test(out)) return false;
  if (/\bcommand failed\b/i.test(out)) return false;
  if (/(?:^|[\s#])fail\s+[1-9]\d*/i.test(out)) return false;
  if (/\b[1-9]\d*\s+(?:tests?|checks?|assertions?)\s+(?:failed|failing)\b/i.test(out)) return false;
  if (/\bTests?:\s+.*\b[1-9]\d*\s+failed\b/i.test(out)) return false;
  if (/\bTest Files?\s+\d+\s+failed\b/i.test(out)) return false;
  if (/\bFAILED\b/.test(out)) return false;
  if (/\bAssertionError\b/.test(out)) return false;
  if (/\bnpm ERR!\b/i.test(out)) return false;
  if (/\berror TS\d+\b/i.test(out)) return false;
  if (/\berror\[E\d+\]/i.test(out)) return false;
  if (/(?:^|\n)\s*error(?::|\[)/i.test(out)) return false;
  if (/\b[1-9]\d*\s+errors?\b/i.test(out)) return false;
  return true;
}

function isGitCommitPassed(event) {
  if (!event || event.ok === false || event.status === "error") return false;
  const command =
    typeof event.cmd === "string" && event.cmd
      ? event.cmd
      : typeof event.input === "object"
        ? commandOf(event.input)
        : String(event.input ?? "");
  if (!/\bgit\s+(?:-C\s+\S+\s+)?commit\b/i.test(stripQuoted(command))) return false;
  const out = String(event.out ?? event.output ?? "");
  if (/\b(?:nothing to commit|nothing added to commit|fatal:|error:|exit code\s+(?!0\b)\d+)\b/i.test(out)) {
    return false;
  }
  return true;
}

// Replay the events in an item's window in chronological order. Any edit
// (other than docs/images/lockfiles) resets verification; a later passing
// verification command satisfies the ledger until the next edit.
function ledgerVerdict(events, { contradictedAt = 0, adHocVerifiedAt = 0 } = {}) {
  let edited = false;
  let verified = false;
  let verifyKind = "none";
  let lastEditPath = "";
  let lastEditAt = 0;
  let failedSinceEdit = false;
  const editCounts = new Map();
  let repeatedEditPath = "";
  let exploreCount = 0;
  let usedSubagent = false;

  // Post-contradiction tracking: after the user reports a fix still fails,
  // require a probe/repro before patching and behavioral verification after.
  let sawProbe = false;
  let probedBeforeEdit = false;
  let editedAfterContradiction = false;
  let postEditBehavioral = false;
  let postEditProbes = [];

  for (const event of Array.isArray(events) ? events : []) {
    if (!event || /^todowrite$/i.test(String(event.tool ?? ""))) continue;
    const toolName = String(event.tool ?? "");
    if (SUBAGENT_TOOL_RE.test(toolName)) usedSubagent = true;
    else if (EXPLORE_TOOL_RE.test(toolName)) exploreCount++;
    const inContradiction = contradictedAt > 0 && (event.t ?? 0) >= contradictedAt;
    const edit = editInfo(event);
    if (edit.edit) {
      edited = true;
      verified = false;
      verifyKind = "none";
      failedSinceEdit = false;
      lastEditPath = edit.path || "file";
      lastEditAt = event.t ?? 0;
      const count = (editCounts.get(lastEditPath) ?? 0) + 1;
      editCounts.set(lastEditPath, count);
      if (count >= 3 && !repeatedEditPath) repeatedEditPath = lastEditPath;
      if (inContradiction) {
        editedAfterContradiction = true;
        if (sawProbe) probedBeforeEdit = true;
        postEditBehavioral = false;
        postEditProbes = [];
      }
      continue;
    }
    if (SHELL_TOOL_RE.test(toolName) && !isVerificationEvent(event)) {
      exploreCount++;
      if (isGitCommitPassed(event)) {
        editCounts.clear();
        repeatedEditPath = "";
      }
    }
    if (inContradiction) {
      if (isProbeEvent(event)) sawProbe = true;
      if (isBehavioralVerifyEvent(event)) {
        if (editedAfterContradiction) postEditBehavioral = true;
        else sawProbe = true;
      } else if (
        editedAfterContradiction &&
        SHELL_TOOL_RE.test(String(event.tool ?? "")) &&
        isProbeEvent(event) &&
        verificationPassed(event)
      ) {
        postEditProbes.push(event);
      }
    }
    if (isVerificationEvent(event)) {
      const command =
        typeof event.cmd === "string" && event.cmd
          ? event.cmd
          : typeof event.input === "object"
            ? commandOf(event.input)
            : String(event.input ?? "");
      const passed = verificationPassed(event);
      const kind = verificationKind(command);
      if (edited) {
        if (passed) {
          verified = true;
          failedSinceEdit = false;
          editCounts.clear();
          repeatedEditPath = "";
          if (kind === "behavioral" || verifyKind !== "behavioral") verifyKind = kind;
        } else {
          verified = false;
          verifyKind = "none";
          failedSinceEdit = true;
        }
      }
    } else if (edited && verified && RUNTIME_PROBE_TOOL_RE.test(String(event.tool ?? "")) && event.ok !== false && event.status !== "error") {
      verifyKind = "behavioral";
    }
  }

  if (adHocVerifiedAt > 0 && adHocVerifiedAt >= lastEditAt && postEditProbes.length > 0) {
    postEditBehavioral = true;
    if (edited) {
      verified = true;
      verifyKind = "behavioral";
      failedSinceEdit = false;
    }
  }

  const reproConfirmed =
    contradictedAt <= 0
      ? true
      : editedAfterContradiction
        ? probedBeforeEdit && postEditBehavioral
        : sawProbe;

  return {
    edited,
    verified,
    verifyKind,
    lastEditPath,
    lastEditAt,
    failedSinceEdit,
    repeatedEditPath,
    exploreCount,
    usedSubagent,
    contradictedAt,
    probedBeforeEdit,
    editedAfterContradiction,
    postEditBehavioral,
    postEditProbes,
    reproConfirmed,
  };
}

function ledgerCheck(verdict) {
  const check = {
    id: "ledger:verify",
    skill: "",
    source: "ledger",
    text: "since the last file edit in this session, a verification command ran and passed (tests, build, lint, or type-check); documentation, image, and lockfile edits do not require verification",
    label: "run a passing verification after the last edit",
    state: "met",
  };
  return updateLedgerCheck(check, verdict);
}

function updateLedgerCheck(check, verdict) {
  if (!verdict?.edited || verdict.verified) {
    check.state = "met";
    check.label = "run a passing verification after the last edit";
    check.text =
      "since the last file edit in this session, a verification command ran and passed (tests, build, lint, or type-check); documentation, image, and lockfile edits do not require verification";
    return check;
  }
  check.state = "unmet";
  const where = verdict.lastEditPath || "the last edit";
  if (verdict.failedSinceEdit) {
    check.label = "rerun the failing verification after the last edit";
    check.text = `the last verification command after the edit to ${where} failed; rerun a passing verification`;
  } else {
    check.label = "run a passing verification after the last edit";
    check.text = `the edit to ${where} has no passing verification command after it; run a passing verification`;
  }
  return check;
}

function reproCheck(verdict) {
  const check = {
    id: "repro:confirm",
    skill: "",
    source: "ledger",
    text: "after a failed fix, reproduce or investigate the failure via a different probe before editing, then verify with a behavioral test or runtime probe",
    label: "reproduce and behaviorally verify after failed fix",
    state: "unmet",
  };
  return updateReproCheck(check, verdict);
}

function updateReproCheck(check, verdict) {
  if (!verdict?.contradictedAt || verdict.reproConfirmed) {
    check.state = "met";
    check.label = "reproduce and behaviorally verify after failed fix";
    check.text =
      "after a failed fix, reproduce or investigate the failure via a different probe before editing, then verify with a behavioral test or runtime probe";
    return check;
  }
  check.state = "unmet";
  if (verdict.editedAfterContradiction && !verdict.probedBeforeEdit) {
    check.label = "reproduce or probe before patching again";
    check.text =
      "the user reported the issue persists; run a different repro, probe, browser check, or primary-source check before patching again";
  } else if (verdict.editedAfterContradiction && !verdict.postEditBehavioral) {
    check.label = "verify fix with behavioral test or runtime probe";
    check.text =
      "after a failed fix, build/lint alone is not enough; verify the fix with a behavioral test or runtime probe";
  } else {
    check.label = "reproduce or probe the reported failure";
    check.text =
      "the user reported the issue persists; reproduce the failure via a materially different route before claiming it fixed";
  }
  return check;
}

function isBlockingCheck(check) {
  return (
    check?.id === "ledger:verify" ||
    check?.id === "repro:confirm" ||
    check?.id === "skills:decide" ||
    /:load$/.test(String(check?.id ?? ""))
  );
}

function applyDeterministicState(check, { loaded, ledger }) {
  if (!isBlockingCheck(check)) return false;
  const before = check.state;
  const beforeLabel = check.label;
  const beforeText = check.text;
  if (check.id === "skills:decide") check.state = "unmet";
  else if (/:load$/.test(String(check.id))) check.state = loaded.has(check.skill) ? "met" : "unmet";
  else if (check.id === "ledger:verify") updateLedgerCheck(check, ledger);
  else if (check.id === "repro:confirm") updateReproCheck(check, ledger);
  return check.state !== before || check.label !== beforeLabel || check.text !== beforeText;
}

// Deterministic evidence window: the in-memory ledger plus the append-only
// on-disk event log, deduplicated, in chronological order.
function ledgerEventsFor(state, sessionID, since) {
  const memory = (Array.isArray(state?.events) ? state.events : []).filter((event) => (event?.t ?? 0) >= since);
  const disk = sessionID ? readEvents(sessionID, since) : [];
  const seen = new Set();
  const merged = [];
  for (const event of [...disk, ...memory].sort((a, b) => (a?.t ?? 0) - (b?.t ?? 0))) {
    const key = `${event.t}|${event.tool}|${event.cmd ?? ""}|${
      Array.isArray(event.paths) ? event.paths.join(",") : ""
    }|${String(event.input ?? "").slice(0, 80)}|${String(event.out ?? "").slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(event);
  }
  return merged.slice(-400);
}

function computeLedger(state, sessionID, item) {
  const since = item?.createdAt ?? item?.startedAt ?? 0;
  const contradictedAt = item?.contradictedAt ?? 0;
  const adHocVerifiedAt = item?.adHocVerifiedAt ?? 0;
  const windowStart = contradictedAt > 0 && contradictedAt < since ? contradictedAt : since;
  let events = ledgerEventsFor(state, sessionID, windowStart);
  if (!events.length && windowStart > 0) events = ledgerEventsFor(state, sessionID, 0);
  return ledgerVerdict(events, { contradictedAt, adHocVerifiedAt });
}

const NON_CONTRADICTION_RE =
  /^(?:ok(?:ay)?|yes|yep|yeah|sure|thanks|thank you|thx|ty|lgtm|looks good|sounds good|good|great|nice|cool|continue|go ahead|proceed|do it|commit(?: and push)?|push|ship it|next|done|được|tiếp tục|làm đi|ok bạn)[.!,\s]*$/iu;

// Hybrid semantic fallback (only invoked when judgeEnabled() is true and
// deterministic regexes did not already decide). Stays 0-network offline.
async function classifyContradiction(userText, priorAssistantText) {
  if (!judgeEnabled()) return false;
  const trimmed = String(userText ?? "").trim();
  if (!trimmed || trimmed.length > 320 || NON_CONTRADICTION_RE.test(trimmed)) return false;
  // Skip obvious pure gratitude / commit-push commands even with short qualifiers
  if (/^(?:thanks|thank you|ok(?:ay)?|yes|yeah|sure|great|nice)[,.\s]+(?:commit|push|continue|go ahead|do it|looks good|next)\b/iu.test(trimmed)) {
    return false;
  }
  const input = [
    "PRIOR ASSISTANT MESSAGE:",
    clip(priorAssistantText || "(prior work completed)", 1200),
    "",
    "NEW USER MESSAGE:",
    clip(userText, 1200),
  ].join("\n");
  const answers = await ask(
    input,
    {
      contradiction: {
        type: "noul",
        instructions:
          "The user is reporting that a prior fix or change still fails, did not solve the problem, or reproduces the same bug.",
        criteria: {
          true_description:
            "The user contradicts a prior fix or says the bug/error still happens (even indirectly or in any language).",
          false_description:
            "The user is asking a new unrelated task, follow-up question, or approving the previous work.",
        },
      },
    },
    { bypassGap: true },
  );
  return Number(answers?.contradiction?.noul ?? 0) >= 0.75;
}

async function classifyAdhocBehavioralVerify(item, probes) {
  if (!judgeEnabled() || !probes?.length) return false;
  const detail = probes
    .slice(-4)
    .map((e) => `- cmd: ${clip(e.cmd || e.input, 200)}\n  out: ${clip(e.out, 400)}`)
    .join("\n");
  const input = [`TODO ITEM: ${clip(item.text, 400)}`, "", "POST-EDIT COMMANDS:", detail].join("\n");
  const answers = await ask(
    input,
    {
      behavioral_verify: {
        type: "noul",
        instructions:
          "These post-edit commands actually exercised and verified the fix's runtime behavior (reproduction script, endpoint check, behavioral probe) and passed, rather than merely compiling, linting, or inspecting files.",
        criteria: {
          true_description: "A command ran the fixed code/behavior and observed a passing behavioral result.",
          false_description: "Commands only compiled, linted, printed status/files, or showed a failure/inconclusive output.",
        },
      },
    },
    { bypassGap: true },
  );
  return Number(answers?.behavioral_verify?.noul ?? 0) >= 0.7;
}

function decisionKey() {
  const env = process.env.GEMINI_DECISION_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (env && env.trim()) return env.trim();
  try {
    return readFileSync(DECISION_KEY_FILE, "utf8").trim();
  } catch {
    return "";
  }
}

// The judge is optional. With no key, or with SHAN_JUDGE=off, semantic checks
// stay advisory/unknown and no request leaves the machine.
function judgeEnabled() {
  const flag = String(process.env.SHAN_JUDGE ?? "").trim().toLowerCase();
  if (["off", "0", "false", "no", "disabled"].includes(flag)) return false;
  return Boolean(decisionKey());
}

const ASK_MIN_GAP_MS = 10_000;
let apiBackoffUntil = 0;
let lastAskAt = 0;

function readSharedBackoff() {
  try {
    const data = JSON.parse(readFileSync(SHARED_BACKOFF_FILE, "utf8"));
    return Number(data?.until ?? 0) || 0;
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

// One request, many typed questions. The model returns labels and
// probabilities, never prose, so nothing here parses a judgement.
async function ask(input, questions, { bypassGap = false } = {}) {
  if (!judgeEnabled()) {
    trace("decision disabled");
    return null;
  }
  const key = decisionKey();
  if (!key) {
    trace("decision no-key");
    return null;
  }
  const now = Date.now();
  const sharedUntil = /^test-/i.test(key) ? 0 : readSharedBackoff();
  if (now < Math.max(apiBackoffUntil, sharedUntil)) {
    trace("decision cooldown");
    return null;
  }
  if (!bypassGap && now - lastAskAt < ASK_MIN_GAP_MS) {
    trace("decision min-gap");
    return null;
  }
  lastAskAt = now;
  try {
    const response = await fetch(DECISION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ model: DECISION_MODEL, input, questions }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        apiBackoffUntil = Date.now() + 30_000;
        writeSharedBackoff(apiBackoffUntil, key);
      }
      trace("decision http " + response.status);
      return null;
    }
    const body = await response.json();
    return body.answers ?? null;
  } catch (error) {
    trace("decision fail " + String(error).slice(0, 100));
    return null;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const sessions = new Map();
const chains = new Map();

function emptyState() {
  return { items: [], events: [], done: [], bootstrapped: false, lastAudit: 0, auditedAt: 0, lastUser: "" };
}

async function load(ctx, sessionID) {
  if (sessions.has(sessionID)) return sessions.get(sessionID);
  let raw;
  try {
    raw = await ctx.storage.get("ws/" + sessionID);
  } catch (error) {
    trace(`[${tag(sessionID)}] storage-get ${String(error).slice(0, 80)}`);
  }
  const state = raw && typeof raw === "object" ? { ...emptyState(), ...raw } : emptyState();
  if (!Array.isArray(state.items)) state.items = [];
  if (!Array.isArray(state.events)) state.events = [];
  if (!Array.isArray(state.done)) state.done = [];
  // Migration from the session-level timestamp: an item judged before this
  // field existed has checks with a real state but no audit time. The last
  // session audit is the best evidence of when that happened; an item whose
  // checks are all unknown has never been judged and keeps "never".
  if (state.auditedAt) {
    for (const item of state.items) {
      if (item.auditedAt == null && item.checks?.some((check) => check.state !== "unknown")) {
        item.auditedAt = state.auditedAt;
      }
    }
  }
  markCompleted(state);
  sessions.set(sessionID, state);
  if (sessions.size > 64) sessions.delete(sessions.keys().next().value);
  return state;
}

async function save(ctx, sessionID, state) {
  try {
    // `auditing` is a live lock, not durable state: persisting it would make a
    // restart believe an audit is still running and block every later one.
    const { auditing, ...persisted } = state;
    await ctx.storage.set("ws/" + sessionID, persisted);
  } catch (error) {
    trace(`[${tag(sessionID)}] storage-set ${String(error).slice(0, 80)}`);
  }
}

// One writer at a time per session; hooks can overlap.
function serial(sessionID, work) {
  const previous = chains.get(sessionID) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => {});
  chains.set(sessionID, settled);
  settled.finally(() => {
    if (chains.get(sessionID) === settled) chains.delete(sessionID);
  });
  return next;
}

// ---------------------------------------------------------------------------
// Gate source: authored in the skill, else one generic outcome check
// ---------------------------------------------------------------------------

function labelOf(text) {
  const head = String(text).split(/[:—–]|\s—\s/)[0].trim();
  const label = (head || String(text)).replace(/\.$/, "");
  return label.length > 44 ? label.slice(0, 43) + "…" : label;
}

function checkOf(text, skillId, index) {
  return {
    id: `${skillId || "generic"}:c${index}`,
    skill: skillId,
    text,
    label: labelOf(text),
    state: "unknown",
  };
}

// `gate:` in the skill's YAML frontmatter is authored truth: a list of atomic
// completion criteria. No inference.
function authoredGate(content) {
  // A file written by a Windows editor often starts with a UTF-8 BOM. Node's
  // utf8 decode keeps it, and then the frontmatter never matches, so the gate
  // silently falls back to the generic check. Drop it before parsing.
  const text = String(content || "").replace(/^\uFEFF/, "");
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!front) return [];
  const lines = front[1].split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^gate:\s*(.*)$/i);
    if (!match) continue;
    const inline = match[1].trim();
    if (inline) {
      out.push(
        ...inline
          .replace(/^\[|\]$/g, "")
          .split(/[;,]/)
          .map((value) => value.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean),
      );
    }
    for (let j = i + 1; j < lines.length && /^\s+-\s+/.test(lines[j]); j++) {
      out.push(lines[j].replace(/^\s+-\s+/, "").trim().replace(/^["']|["']$/g, ""));
    }
    break;
  }
  return out.filter((value) => value.length >= 8 && value.length <= 200).slice(0, 6);
}

// The gate has exactly two sources, and neither invents work:
//   - the skill's authored `gate:` list (above);
//   - one generic check tied to the item's own stated outcome.
// A model reading skill prose was tried twice and returned the skill's workflow
// advice as criteria ("Paths", "Final prose…"), which no tool log can settle
// and which left the block permanently red. Completion criteria belong in the
// skill, written as observable conditions.
function skillContent(skill) {
  if (!skill) return "";
  // OpenCode's /api/skill strips YAML frontmatter from `skill.content`, while
  // `gate:` lives in the raw frontmatter on disk. Only short-circuit on
  // `skill.content` when it already carries leading YAML frontmatter.
  if (typeof skill.content === "string" && /^\uFEFF?---\r?\n/.test(skill.content)) {
    return skill.content;
  }
  const id = String(skill.id ?? skill.name ?? "");
  const candidates = [
    skill.path,
    skill.location,
    skill.filePath,
    skill.file,
    id ? join(homedir(), ".config", "opencode", "skills", id, "SKILL.md") : "",
    id ? join(process.cwd(), ".opencode", "skills", id, "SKILL.md") : "",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const text = readFileSync(String(candidate), "utf8");
      if (text.trim()) return text;
    } catch {}
  }
  return typeof skill.content === "string" ? skill.content : "";
}

// ---------------------------------------------------------------------------
// Skills: one decision-model choice over the whole catalogue
// ---------------------------------------------------------------------------

let skillCache = { at: 0, list: [] };
async function skillCatalogue(ctx, force = false) {
  const ttl = skillCache.list.length ? 300_000 : 10_000;
  if (!force && Date.now() - skillCache.at < ttl) return skillCache.list;
  try {
    const result = await ctx.skill.list();
    const list = Array.isArray(result) ? result : result?.data ?? result?.items ?? result?.skills ?? [];
    skillCache = { at: Date.now(), list };
    trace(`catalogue size=${list.length} shape=${Array.isArray(result) ? "array" : Object.keys(result ?? {}).join(",")}`);
    return list;
  } catch (error) {
    skillCache = { at: Date.now(), list: [] };
    trace("skill-list fail " + String(error).slice(0, 80));
    return [];
  }
}

// Skill selection is the model's, stated in the item: `[skills: id, id]` binds
// those skills, `[skills: none]` records that no listed skill fits. The plugin
// does not guess it from the item text: the catalogue is already in the model's
// context, and a separate classifier over it misroutes (a motion study was
// matched to pricing-strategy) and cannot be tuned generically. `mergeTodos`
// parses the annotation; the gate in `resolveItem` enforces that it exists.

function gateIsFallback(item) {
  const checks = Array.isArray(item?.checks) ? item.checks : [];
  return (
    checks.length > 0 &&
    checks.every((check) =>
      /^evidence that .+ was applied is present in the work log$/.test(String(check.text ?? "")),
    )
  );
}

// The gate is derived state: it depends on the skill's authored `gate:` list
// and on the gate rules' version. The item stores that key, so editing the
// gate re-derives the criteria instead of judging stale ones. Editing only the
// skill's prose does not invalidate a gate, because prose is not a criterion.
function gateKeyOf(sources) {
  return createHash("sha1")
    .update(`v${GATE_VERSION}\n` + sources.map((source) => `${source.id}\n${source.gate.join("\n")}`).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

async function skillSources(ctx, ids) {
  if (!ids.length) return [];
  let catalogue = await skillCatalogue(ctx);
  if (ids.some((id) => !catalogue.some((entry) => String(entry.id ?? entry.name ?? "") === id))) {
    catalogue = await skillCatalogue(ctx, true);
  }
  return ids.map((id) => {
    const skill = catalogue.find((entry) => String(entry.id ?? entry.name ?? "") === id);
    const content = skillContent(skill ?? { id });
    return { id, gate: authoredGate(content) };
  });
}

// The decision and load lines live in their own id namespace so they cannot
// collide with a skill's authored `:cN` lines.
function decisionCheck() {
  return {
    id: "skills:decide",
    skill: "",
    source: "item",
    text: "the item names the skill that owns it and that skill is loaded, or it records [skills: none] with the reason no listed skill fits",
    label: "record [skills: …] in the item",
    state: "unknown",
    instructions:
      "The TODO ITEM text itself names the skill that owns it ([skills: <id>]) or records [skills: none] with a brief reason why no listed skill fits.",
    truth:
      "The TODO ITEM text carries [skills: <id>] naming the skill that owns the work, or [skills: none] with a reason that no listed skill fits.",
    falsity: "The TODO ITEM text carries no skill annotation and no [skills: none] reason.",
  };
}
// The model's own position, not the user's instruction restated: what it adopts,
// changes or rejects, and why. A request that changes a user-facing surface also
// has to name what it was measured against, so a direction is judged rather than
// executed.
function positionCheck() {
  return {
    id: "position:state",
    skill: "",
    source: "item",
    text: "the item states the model's own position on the request: what it adopts, changes or rejects and why; when the request changes a user-facing surface, the position names the live external comparables actually opened and checked against, and any deviation",
    label: "state the position in the item",
    state: "unknown",
    instructions:
      "The TODO ITEM text states the model's own position on the request: what it adopts, changes, or rejects and why. For non-surface items, judge the TODO ITEM text directly (a separate position file is not required). When the request changes a user-facing surface, the TODO ITEM text must also name the comparables checked and any deviation, AND the tool log must show those external comparables were actually opened or read rather than cited from memory.",
    truth:
      "The TODO ITEM text states the model's own position with a reason; if a user-facing surface is changed, it names comparables and any deviation, and the work log shows those comparables were actually opened or read.",
    falsity:
      "The TODO ITEM text merely restates the request with no position or reason, omits comparables for a surface change, or cites surface comparables from memory with no matching read or browser capture in the tool log.",
  };
}
function outcomeCheck() {
  return {
    id: "generic:c0",
    skill: "",
    text: "the item's stated outcome is evidenced by the work log: the reads, writes or commands it names actually happened, not a chat claim",
    label: "evidence the item's outcome in the log",
    state: "unknown",
    truth:
      "Tool calls in the log did what the item names: the files were read, the edit or write was made, or the command ran. A chat claim alone is not evidence.",
    falsity:
      "Only the completion claim exists, or the calls touch the topic without doing the named work.",
  };
}
function loadCheck(id, loaded = false) {
  return {
    id: `${id}:load`,
    skill: id,
    text: `the skill ${id} was loaded (a skill call) in this work log`,
    label: `load ${id}`,
    state: loaded ? "met" : "unmet",
  };
}

// Idempotent: re-derives only when the item has no gate, a fallback gate, or a
// gate whose inputs changed. Returns whether anything was written. The skill
// list comes from the item's `[skills: …]` annotation; the plugin never guesses
// it. An unannotated item gets one line asking for that decision, so it cannot
// close undecided.
async function resolveItem(ctx, item, state, sessionID) {
  const skills = Array.isArray(item.skills) ? item.skills : [];
  const bound = skills.filter((id) => id && id.toLowerCase() !== "none");
  const loaded = new Set(Array.isArray(state?.loadedSkills) ? state.loadedSkills : []);
  let latchedContradiction = false;
  if (state?.contradictedAt && state.contradictedAt > (item.contradictedAt ?? 0) && item.status !== "completed") {
    item.contradictedAt = state.contradictedAt;
    latchedContradiction = true;
  }
  const ledger = computeLedger(state, sessionID, item);
  item.verifyKind = ledger.verifyKind;
  item.repeatedEditPath = ledger.repeatedEditPath;
  item.exploreCount = ledger.exploreCount;
  item.usedSubagent = ledger.usedSubagent;
  const deterministic = { loaded, ledger };
  const sources = await skillSources(ctx, bound);
  const key = gateKeyOf(sources);
  const settled = item.checks?.length && !gateIsFallback(item) && item.gateKey === key;
  if (settled) {
    // Deterministic lines are facts about the ledger and loaded skills, not
    // judged claims, so they stay current even when the gate shape is settled.
    let changed = latchedContradiction;
    if (item.contradictedAt && !item.checks.some((check) => check.id === "repro:confirm")) {
      item.checks.unshift(reproCheck(ledger));
      changed = true;
    }
    for (const check of item.checks) {
      if (applyDeterministicState(check, deterministic)) changed = true;
    }
    return changed;
  }

  // A re-derived gate must not forget a line that was already met: the model
  // edits the item and its annotation constantly, and a reset mark reads as a
  // failure it tries to fix again. Carry `met` by id.
  const prior = new Map();
  for (const check of item.priorChecks ?? []) if (check.state === "met") prior.set(check.id, true);
  const checks = [];
  const add = (check) => {
    if (prior.has(check.id)) check.state = "met";
    checks.push(check);
  };
  add(positionCheck());
  if (!skills.length) add(decisionCheck());
  for (const id of bound) add(loadCheck(id, loaded.has(id)));
  if (item.contradictedAt) add(reproCheck(ledger));
  add(ledgerCheck(ledger));
  for (const source of sources) {
    trace(`gate-source ${source.id} authored=${source.gate.length}`);
    for (const [index, text] of source.gate.entries()) add(checkOf(text, source.id, index + 1));
  }
  // Unset, a recorded `none`, or a skill with no authored gate still has to
  // evidence the outcome.
  if (!sources.some((source) => source.gate.length)) {
    add(outcomeCheck());
  }
  for (const check of checks) applyDeterministicState(check, deterministic);
  item.checks = checks.slice(0, MAX_CHECKS);
  delete item.priorChecks;
  item.gateKey = key;
  // New criteria have not been judged yet.
  item.auditedAt = undefined;
  // 0 means "since the session began": the fallback for an item that entered
  // the plan before the creation time was recorded. Setting this to `now`
  // would hide the work the claim is judged on.
  item.startedAt = item.startedAt ?? item.createdAt ?? 0;
  return true;
}

// ---------------------------------------------------------------------------
// Todo merge + composition
// ---------------------------------------------------------------------------

const normText = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/\[skills?:[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

// The model edits an item's text as it works: it appends the evidence it just
// produced ("… Commit c4f84c5", "… verify-shell 32/32") to an item it has
// already written. That is the same unit, not a new claim, so a rewritten text
// is matched by its identifying prefix. The minimum stops a short generic
// opening ("fix the header") from merging unrelated items.
const IDENTITY_MIN = 24;
const sameItem = (a, b) => {
  const x = normText(a);
  const y = normText(b);
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = x.length <= y.length ? y : x;
  return short.length >= IDENTITY_MIN && long.startsWith(short);
};

const normStatus = (status) => {
  const value = String(status || "").toLowerCase();
  if (value === "completed" || value === "in_progress") return value;
  return "pending";
};

// The todo store is a working plan, not a log. `done` is the ledger that lets
// the plugin tell an old completed item from a claim made in this call after
// the item itself has been pruned. It stores the normalized text, capped.
function markCompleted(state) {
  if (!Array.isArray(state.done)) state.done = [];
  for (const item of state.items ?? []) {
    const key = normText(item.text);
    // The ledger uses the same prefix identity as the merge: an item rewritten
    // with appended evidence is not a second completion.
    const at = state.done.findIndex((entry) => sameItem(entry, key));
    if (item.status === "completed") {
      if (at === -1) state.done.push(key);
    } else if (at !== -1) {
      // Re-opened: a later completion is a new claim and must be audited.
      state.done.splice(at, 1);
    }
  }
  if (state.done.length > 500) state.done.splice(0, state.done.length - 500);
}

// Keep every open item, every item newly claimed in this call (so its claim is
// audited), and the most recent already-completed item for context. Older
// completed items stay in `done` and out of the payload, so the visible list
// does not grow with the session.
function pruneTodos(todos, done = []) {
  if (!Array.isArray(todos) || todos.length <= 1) return todos;
  const keep = new Set();
  const oldDone = [];
  for (const todo of todos) {
    if (!todo || typeof todo !== "object") continue;
    if (normStatus(todo.status) !== "completed") {
      keep.add(todo);
      continue;
    }
    const key = normText(todo.content ?? todo.text);
    if (done.some((entry) => sameItem(entry, key))) oldDone.push(todo);
    else keep.add(todo);
  }
  if (oldDone.length) keep.add(oldDone[oldDone.length - 1]);
  if (keep.size === todos.length) return todos;
  return todos.filter((todo) => keep.has(todo));
}

function parseSkillAnnotation(text) {
  const match = String(text || "").match(/\[skills?:\s*([^\]]+)\]/i);
  if (!match) return null;
  const raw = match[1].trim();
  if (!raw) return [];
  if (/^none(?:\b|$)/i.test(raw)) return ["none"];
  const head = raw.split(/\s*[—–(;]|\s+-\s+/)[0].trim();
  return head
    .split(/[,\s]+/)
    .map((id) => id.trim())
    .filter((id) => /^[a-z0-9][a-z0-9._:/-]*$/i.test(id))
    .slice(0, 5);
}

function mergeTodos(state, todos) {
  const previous = state.items;
  const pruned = pruneTodos(todos, state.done);
  const openPrev = previous.filter((item) => item.status !== "completed");
  const openIncoming = pruned.filter((todo) => todo && typeof todo === "object" && normStatus(todo.status) !== "completed");
  const usedOld = new Set();
  const next = [];
  for (const todo of pruned) {
    if (!todo || typeof todo !== "object") continue;
    const text = String(todo.content ?? todo.text ?? "").trim();
    if (!text) continue;
    const old =
      previous.find((item) => !usedOld.has(item) && normText(item.text) === normText(text)) ??
      previous.find((item) => !usedOld.has(item) && sameItem(item.text, text)) ??
      // A whole-text rewrite: the model replaces the item rather than appending.
      // Only match when both previous and incoming have exactly one open item.
      (normStatus(todo.status) !== "completed" &&
      openPrev.length === 1 &&
      openIncoming.length === 1 &&
      !usedOld.has(openPrev[0])
        ? openPrev[0]
        : undefined);
    if (old) usedOld.add(old);
    const parsedSkills = parseSkillAnnotation(text);
    const skills = parsedSkills ?? [];
    const priorSkills = Array.isArray(old?.skills) ? old.skills : [];
    const gateChanged =
      old && parsedSkills !== null && skills.join(",") !== priorSkills.join(",");
    const base = old
      ? { ...old, text, status: normStatus(todo.status) }
      : { text, status: normStatus(todo.status), skills, checks: [], createdAt: Date.now() };
    if (old && !gateChanged && normText(old.text) !== normText(text) && Array.isArray(base.checks)) {
      // Editing an item's text invalidates any prior `unmet` judgement on
      // item-text checks (the old verdict was for the old text). Resetting
      // them to `unknown` clears stale nags until the next audit re-judges.
      base.checks = base.checks.map((check) =>
        check.state === "unmet" &&
        (check.source === "item" || check.id === "position:state" || check.id === "skills:decide")
          ? { ...check, state: "unknown" }
          : check,
      );
    }
    if (gateChanged) {
      // A changed annotation changes the completion criteria; re-derive the gate
      // but keep the original start time so existing evidence still counts. A
      // rewrite that merely drops the tag does not unbind the skill: the model
      // edits the item text constantly, and only an explicit [skills: none]
      // should remove a skill.
      base.skills = skills;
      base.priorChecks = old.checks ?? [];
      base.checks = [];
      base.gateKey = undefined;
      base.auditedAt = undefined;
    }
    next.push(base);
  }
  state.items = next;
  return next;
}

function currentItem(state) {
  return state.items.find((item) => item.status !== "completed") ?? null;
}

// A skill call is an observed fact, not a judgement: mark every open `:load`
// line for that skill the moment the call lands, and remember it on the session
// so a gate re-derived by an item rewrite does not make a loaded skill look
// unloaded and tempt a re-load.
function markLoaded(state, id) {
  if (!id) return false;
  if (!Array.isArray(state.loadedSkills)) state.loadedSkills = [];
  let marked = false;
  if (!state.loadedSkills.includes(id)) {
    state.loadedSkills.push(id);
    marked = true;
  }
  for (const item of state.items ?? []) {
    for (const check of item.checks ?? []) {
      if (check.skill === id && /:load$/.test(check.id) && check.state !== "met") {
        check.state = "met";
        marked = true;
      }
    }
  }
  return marked;
}

// An item is newly claimed when this call moves it to completed. A text
// rewritten with appended evidence is the same item, so it is not a claim and
// is not re-audited.
function newClaims(before, items, todos) {
  return items.filter((entry) => {
    const written = todos.find((todo) => normText(todo.content ?? todo.text) === normText(entry.text));
    if (!written || normStatus(written.status) !== "completed") return false;
    const was = before.find((prior) => sameItem(prior.text, entry.text));
    return !was || was.status !== "completed";
  });
}

const MARK = { met: "✓", unmet: "✗", unknown: "?" };

function metCount(item) {
  return item.checks.filter((check) => check.state === "met").length;
}

function nextGap(item) {
  return item.checks.find((check) => check.state !== "met") ?? null;
}

function isDeterministicCheck(check) {
  return isBlockingCheck(check);
}

// Only surface genuinely actionable gaps: deterministic checks immediately,
// and judge-evaluated checks only after an audit marks them unmet. Never nag
// on unaudited `unknown` judge checks before the first audit has run.
function actionableGap(item) {
  return (
    item.checks.find((check) => check.state !== "met" && isDeterministicCheck(check)) ??
    item.checks.find((check) => check.state === "unmet") ??
    null
  );
}

// Per item, not per session: a new item has never been judged, and inheriting
// the previous item's timestamp would say its gate was audited when it was not.
function auditAge(item) {
  if (!item?.auditedAt) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - item.auditedAt) / 1000));
  return seconds + "s ago";
}

// One line, not a block: the model needs the exact missing criterion and where
// it goes, only when the gap is deterministic or audited-unmet.
function workNote(state, item) {
  const gap = actionableGap(item);
  const repeat = item?.repeatedEditPath
    ? ` Repeated edits to ${item.repeatedEditPath}: re-check your root-cause hypothesis and test setup before patching again.`
    : "";
  const bloat =
    !item?.usedSubagent && (item?.exploreCount ?? 0) >= EXPLORE_NUDGE_THRESHOLD
      ? ` Context budget (${item.exploreCount} read/search calls in main session, 0 subagents): offload remaining multi-file exploration, independent parallel work, or noisy checks to subagents (explore/general/reviewer/verifier) returning compact digests.`
      : "";
  if (!gap && !repeat && !bloat) return "";
  const index = state.items.indexOf(item) + 1;
  if (!gap) {
    return `<work-state>Item ${index}/${state.items.length} ·${repeat}${bloat}</work-state>`;
  }
  const where =
    gap.source === "item" || gap.id === "position:state" || gap.id === "skills:decide"
      ? "Record it in the todo item text (do not create a separate file or restate this)."
      : /:load$/.test(String(gap.id ?? ""))
        ? "Call the skill tool (do not restate this)."
        : "Verify with tool calls (do not restate this).";
  return `<work-state>Item ${index}/${state.items.length} · gate ${metCount(item)}/${item.checks.length} · next: ${clip(gap.text ?? gap.label, 240)}. ${where}${repeat}${bloat}</work-state>`;
}

function footer(state, item) {
  const index = state.items.indexOf(item) + 1;
  const gap = actionableGap(item);
  if (!gap) return `⟨work ${index}/${state.items.length} · gate ${metCount(item)}/${item.checks.length} ✓⟩`;
  return `⟨work ${index}/${state.items.length} · gate ${metCount(item)}/${item.checks.length} · audited ${auditAge(item)} · next: ${gap.label}⟩`;
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return JSON.stringify(content ?? "");
}

function userMessage(text) {
  return { role: "user", content: [{ type: "text", text }] };
}

function appendText(result, text) {
  if (!result || typeof result !== "object") return result;
  const content = result.content;
  if (typeof content === "string") return { ...result, content: content + "\n\n" + text };
  if (Array.isArray(content)) return { ...result, content: [...content, { type: "text", text }] };
  return { ...result, content: text };
}

// A session that existed before this plugin loaded still has a todo in its
// transcript. Adopt the last todowrite payload instead of claiming there is
// none; this reads structured tool input, it does not infer.
function latestTodoFromMessages(messages) {
  let found;
  const stack = [...messages];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    const name = node.name ?? node.toolName ?? node.tool;
    if (typeof name === "string" && /^todowrite$/i.test(name)) {
      const payload = node.input ?? node.args ?? node.arguments ?? node.state?.input;
      if (payload && Array.isArray(payload.todos) && payload.todos.length) found = payload.todos;
    }
    for (const value of Object.values(node)) stack.push(value);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Tool events + audit
// ---------------------------------------------------------------------------

function resultText(event) {
  if (event.status === "error") return String(event.error?.message ?? "");
  const content = event.result?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && part.type === "text" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function eventPath(sessionID) {
  return join(EVENT_DIR, String(sessionID || "global").replace(/[^a-z0-9_-]/gi, "_") + ".jsonl");
}

// The event log is append-only on disk, not only in memory, so a plugin reload
// or a server restart does not erase the evidence a claim is judged against.
function recordEvent(sessionID, state, tool, input, event) {
  if (/^todowrite$/i.test(String(tool))) return;
  const lastT = Math.max(state.events.at(-1)?.t ?? 0, state.contradictedAt ?? 0);
  const entry = {
    t: Math.max(Date.now(), lastT + 1),
    tool,
    skill: /^skill$/i.test(tool) ? String(input?.id ?? input?.name ?? "") : "",
    ok: event.status === "completed",
    input: inputSummary(input),
    out: clipEvidence(resultText(event), 600),
  };
  if (EDIT_TOOL_RE.test(String(tool))) {
    const paths = extractEditPaths(input);
    if (paths.length) entry.paths = paths;
  }
  if (SHELL_TOOL_RE.test(String(tool))) {
    const command = redactSecrets(commandOf(input));
    if (command) entry.cmd = command.length > 4000 ? command.slice(0, 4000) : command;
  }
  state.events.push(entry);
  if (state.events.length > 300) state.events.splice(0, state.events.length - 300);
  try {
    mkdirSync(EVENT_DIR, { recursive: true });
    appendFileSync(eventPath(sessionID), JSON.stringify(entry) + "\n");
  } catch {}
}

function readEvents(sessionID, since) {
  try {
    const raw = readFileSync(eventPath(sessionID), "utf8");
    return raw
      .split("\n")
      .filter(Boolean)
      .slice(-400)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter((entry) => entry && entry.t >= since)
      .slice(-80);
  } catch {
    return [];
  }
}

function summarize(input) {
  if (typeof input === "string" && /^\s*\{/.test(input)) {
    try {
      return inputSummary(JSON.parse(input));
    } catch {}
  }
  return typeof input === "string" ? input : inputSummary(input);
}

function partText(part) {
  const content = part?.state?.content ?? part?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (item && item.type === "text" ? item.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

// The transcript is the primary evidence: it holds every tool call and its
// full result, including calls made before this plugin was installed, and it
// survives a plugin reload. The side log is only a fallback.
async function transcriptLog(ctx, sessionID, since) {
  try {
    const history = await ctx.session.context({ sessionID });
    if (!Array.isArray(history)) return [];
    const out = [];
    for (const message of history) {
      const messageTime = message?.time?.created ?? message?.created ?? 0;
      for (const part of message?.content ?? []) {
        if (!part || part.type !== "tool") continue;
        // A todo entry is a plan, not evidence: including it lets the audit
        // accept the task's own wording as proof that the task was done.
        if (/^todowrite$/i.test(String(part.name ?? ""))) continue;
        const time =
          part.time?.completed ??
          part.state?.time?.completed ??
          part.time?.created ??
          part.state?.time?.created ??
          messageTime;
        if (since && time && time < since) continue;
        const input = part.state?.input ?? part.input ?? "";
        const toolName = String(part.name ?? "tool");
        const result = partText(part) || part.state?.output || part.state?.result || "";
        const entry = {
          t: time || 0,
          tool: toolName,
          skill: /^skill$/i.test(toolName) ? String(input?.id ?? input?.name ?? "") : "",
          ok: part.state?.status === "completed",
          input: inputSummary(input),
          out: clipEvidence(result, 600),
          _src: "transcript",
        };
        if (EDIT_TOOL_RE.test(toolName)) {
          const paths = extractEditPaths(input);
          if (paths.length) entry.paths = paths;
        }
        if (SHELL_TOOL_RE.test(toolName)) {
          const command = redactSecrets(commandOf(input));
          if (command) entry.cmd = command.length > 4000 ? command.slice(0, 4000) : command;
        }
        out.push(entry);
      }
    }
    return out.slice(-400);
  } catch (error) {
    trace(`[${tag(sessionID)}] context-read fail ${String(error).slice(0, 100)}`);
    return [];
  }
}

// An item can run for hours. Keeping only the tail drops the reads and checks
// that happened first — exactly the evidence for "read before editing". Keep
// the beginning and the end of the item's work, and say how many were left out.
function sampleLog(events) {
  if (events.length <= LOG_HEAD + LOG_TAIL) return events;
  return [...events.slice(0, LOG_HEAD), ...events.slice(-LOG_TAIL)];
}

// Evidence for an item, from the transcript, the side log and the in-memory
// buffer, deduplicating cross-source copies of the same call within 2.5s
// (preferring non-empty `out`) while preserving distinct calls from the same source.
async function gatherEvidence(ctx, sessionID, state, since) {
  const transcript = await transcriptLog(ctx, sessionID, since);
  const disk = readEvents(sessionID, since).map((e) => ({ ...e, _src: "disk" }));
  const memory = state.events.filter((event) => event.t >= since).slice(-80).map((e) => ({ ...e, _src: "memory" }));
  const normalized = [...disk, ...memory, ...transcript]
    .map((event) => ({ ...event, input: summarize(event.input) }))
    .sort((a, b) => a.t - b.t);
  const merged = [];
  for (const event of normalized) {
    const head = String(event.input).slice(0, 80);
    const dupIndex = merged.findIndex(
      (prior) =>
        prior.tool === event.tool &&
        String(prior.input).slice(0, 80) === head &&
        (prior.t === event.t || (prior._src !== event._src && Math.abs(prior.t - event.t) <= 2500)),
    );
    if (dupIndex !== -1) {
      if (String(event.out ?? "").length > String(merged[dupIndex].out ?? "").length) {
        merged[dupIndex] = event;
      }
      continue;
    }
    merged.push(event);
  }
  return merged.map(({ _src, ...clean }) => clean);
}

function evidenceDigest(item, checks, merged) {
  // Bound both the index and sampled detail so Decisions API payloads stay
  // compact (~4-12 KB) instead of bloating to 50+ KB in long sessions.
  const log = sampleLog(merged);
  const indexed =
    merged.length <= INDEX_HEAD + INDEX_TAIL
      ? merged
      : [...merged.slice(0, INDEX_HEAD), ...merged.slice(-INDEX_TAIL)];
  const index = indexed.map(
    (event) => `- ${new Date(event.t).toISOString().slice(11, 19)} ${event.tool}${event.skill ? `(${event.skill})` : ""} ${event.ok ? "ok" : "failed"} ${clip(event.input, 70)}`,
  );
  if (merged.length > indexed.length) {
    index.splice(INDEX_HEAD, 0, `- … (${merged.length - indexed.length} middle calls omitted)`);
  }
  return [
    `TODO ITEM: ${item.text}`,
    `SKILLS: ${item.skills?.join(", ") || "none"}`,
    `SINCE: window start`,
    "",
    "REQUIREMENTS TO CHECK:",
    ...checks.map((check, index) => `${index}. ${check.text}`),
    "",
    "EVERY TOOL CALL IN THE WINDOW (index):",
    ...index,
    "",
    "DETAIL FOR THE SAMPLED CALLS (inputs and results):",
    ...log.map(
      (event) =>
        `- ${new Date(event.t).toISOString().slice(11, 19)} ${event.tool}${event.skill ? `(${event.skill})` : ""} ${event.ok ? "ok" : "failed"}\n  in: ${clip(event.input, 180)}\n  out: ${clip(event.out, 300)}`,
    ),
  ].join("\n");
}

async function judgeChecks(checks, digest, opts) {
  const questions = Object.fromEntries(
    checks.map((check, index) => [
      `c${index}`,
      {
        type: "noul",
        instructions:
          check.instructions ??
          `The work log — the tool calls and the artifacts they produced — shows this requirement met: ${check.text}`,
        criteria: {
          true_description:
            check.truth ??
            "Tool calls in the log wrote, ran or observed the specific artifact or fact the requirement names.",
          false_description:
            check.falsity ??
            "The log only states the intention or the completion claim, or the calls touch the topic without producing the named artifact.",
        },
      },
    ]),
  );
  const answers = await ask(digest, questions, opts);
  if (!answers) return null;
  const scores = new Map();
  checks.forEach((check, index) => {
    const answer = answers[`c${index}`];
    if (answer) scores.set(check.id, Number(answer.noul));
  });
  return scores;
}

async function audit(ctx, sessionID, state, item, reason) {
  await resolveItem(ctx, item, state, sessionID);
  const blockingOpen = item.checks.filter((check) => isBlockingCheck(check) && check.state !== "met");
  if (blockingOpen.length) {
    trace(`[${tag(sessionID)}] audit blocked reason=${reason} open=${blockingOpen.map((check) => check.id).join(",")}`);
    return "blocked";
  }
  // Only optional, model-judged lines go to the judge; deterministic lines
  // are already decided from the ledger and loaded skills above.
  const open = item.checks.filter((check) => !isBlockingCheck(check) && check.state !== "met");
  if (!open.length) return "ok";
  if (!judgeEnabled()) return "skipped";
  const openAtStart = open.length;
  // Evidence is what happened for this item, so the window opens at the item's
  // creation. But the model often writes even the first version of a plan entry
  // after doing the work, and a wholesale rewrite loses the creation time, so
  // the window can start after the work it is meant to evidence. The narrow
  // window keeps the common case cheap; a check that fails on it is re-judged
  // once per item against the whole session before it is finalized, so a
  // finished item is not held open by a window that opened too late.
  const since = item.createdAt ?? item.startedAt ?? 0;
  let merged = await gatherEvidence(ctx, sessionID, state, since);
  let windowSince = since;
  if (!merged.length && since > 0) {
    merged = await gatherEvidence(ctx, sessionID, state, 0);
    windowSince = 0;
  }
  if (!merged.length) return "no-evidence";

  const digest = evidenceDigest(item, open, merged);
  if (process.env.SHAN_DEBUG_AUDIT === "1") {
    try {
      appendFileSync(
        join(tmpdir(), "work-state-audit.log"),
        `\n--- ${new Date().toISOString()} ${sessionID} ${reason} window=${windowSince} events=${merged.length} ---\n${digest}\n`,
      );
    } catch {}
  }

  state.lastAudit = Date.now();
  const scores = await judgeChecks(open, digest, { bypassGap: reason === "claim" });
  if (!scores) return "unavailable";

  if (windowSince > 0 && !item.windowWidened) {
    const failing = open.filter((check) => (scores.get(check.id) ?? 1) < 0.7);
    if (failing.length) {
      // One session pass per item, and ONLY when widening actually adds earlier
      // events; re-sending the exact same event list burns quota and triggers 429s.
      item.windowWidened = true;
      const all = await gatherEvidence(ctx, sessionID, state, 0);
      if (all.length > merged.length) {
        trace(`[${tag(sessionID)}] audit-recheck window=${windowSince} failing=${failing.length} sessionEvents=${all.length}`);
        const retry = await judgeChecks(failing, evidenceDigest(item, failing, all), { bypassGap: true });
        if (retry) for (const check of failing) if (retry.has(check.id)) scores.set(check.id, retry.get(check.id));
      }
    }
  }

  let met = 0;
  let unmet = 0;
  const reported = [];
  open.forEach((check, index) => {
    const score = scores.get(check.id);
    if (score === undefined) return;
    reported.push(`${index}=${score.toFixed(2)}`);
    if (score >= 0.7) {
      check.state = "met";
      met++;
    } else if (score <= 0.3) {
      check.state = "unmet";
      unmet++;
    }
  });
  item.auditedAt = Date.now();
  state.auditedAt = item.auditedAt;
  // A run of audits that clears no line is evidence the work has not reached
  // the gate yet, not a reason to ask again twenty seconds later. Back off per
  // item; only a line that turned met resets the interval.
  const stillOpen = item.checks.filter((check) => check.state !== "met").length;
  if (openAtStart > 0 && stillOpen === 0) item.clearancePending = true;
  if (stillOpen < openAtStart) item.auditGap = AUDIT_MIN_MS;
  else item.auditGap = Math.min((item.auditGap ?? AUDIT_MIN_MS) * 2, 5 * 60_000);
  await save(ctx, sessionID, state);
  trace(
    `[${tag(sessionID)}] audit reason=${reason} asked=${open.length} met=${met} unmet=${unmet} scores=${reported.join(",") || "-"}`,
  );
  return "ok";
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

async function isChildSession(ctx, sessionID, state) {
  if (typeof state?.isChild === "boolean") return state.isChild;
  if (!sessionID || typeof ctx?.session?.get !== "function") return false;
  try {
    const session = await ctx.session.get({ sessionID });
    state.isChild = Boolean(session?.parentID);
    return state.isChild;
  } catch {
    return false;
  }
}

export default {
  id: SOURCE,
  async setup(ctx) {
    const registrations = [];

    // Per request: one message at the end of the list. Nothing is stored, so
    // compaction cannot remove it; it is rebuilt from state before every call.
    registrations.push(
      await ctx.session.hook("context", async (event) => {
        try {
          if (!Array.isArray(event?.messages)) return;
          const sessionID = event.sessionID;
          const state = await load(ctx, sessionID);
          if (await isChildSession(ctx, sessionID, state)) return;
          let lastUserIdx = -1;
          let lastUser = null;
          let text = "";
          for (let i = event.messages.length - 1; i >= 0; i--) {
            const msg = event.messages[i];
            if (msg?.role !== "user") continue;
            const raw = messageText(msg.content);
            if (raw.trim().startsWith("<work-state>")) continue;
            lastUserIdx = i;
            lastUser = msg;
            text = raw;
            break;
          }
          if (text) state.lastUser = clip(text, 4000);
          const lastUserKey = lastUser ? String(lastUser.id ?? `${lastUserIdx}:${clip(text, 160)}`) : "";
          const hasAssistantAfterUser =
            lastUserIdx >= 0 && event.messages.slice(lastUserIdx + 1).some((m) => m?.role === "assistant");

          if (text && lastUserKey && state.lastCheckedUserKey !== lastUserKey) {
            state.lastCheckedUserKey = lastUserKey;
            const hadPriorWork =
              (state.done?.length ?? 0) > 0 ||
              state.events.some((entry) => editInfo(entry).edit);
            if (hadPriorWork) {
              let contradicted = CONTRADICTION_RE.test(text);
              if (!contradicted && judgeEnabled()) {
                let priorAssistant = "";
                for (let i = lastUserIdx - 1; i >= 0; i--) {
                  if (event.messages[i]?.role === "assistant") {
                    priorAssistant = messageText(event.messages[i].content);
                    break;
                  }
                }
                contradicted = await classifyContradiction(text, priorAssistant);
              }
              if (contradicted) {
                const lastT = Math.max(state.events.at(-1)?.t ?? 0, state.contradictedAt ?? 0);
                state.contradictedAt = Math.max(Date.now(), lastT + 1);
                await save(ctx, sessionID, state);
                trace(`[${tag(sessionID)}] contradiction armed at=${state.contradictedAt}`);
              }
            }
          }

          if (!state.items.length) {
            const adopted = latestTodoFromMessages(event.messages);
            if (adopted) {
              mergeTodos(state, adopted);
              markCompleted(state);
              trace(`[${tag(sessionID)}] adopt items=${state.items.length}`);
            }
          }

          const item = currentItem(state);
          if (!item) {
            if (hasAssistantAfterUser && lastUserKey && state.bootstrappedUser !== lastUserKey) {
              state.bootstrapped = true;
              state.bootstrappedUser = lastUserKey;
              event.messages.push(
                userMessage(
                  state.items.length
                    ? "<work-state>\nAll previous todo items are completed. If this new request needs more than one step, add new open item(s) with todowrite annotated with [skills: id1, id2] (or [skills: none]) before the next tool call. If it is a single-step question, ignore this line.\n</work-state>"
                    : "<work-state>\nNo todo is recorded for this session. If the request needs more than one step, write one with todowrite before the next tool call, and put [skills: id1, id2] on each item. If it is a single-step question, ignore this line.\n</work-state>",
                ),
              );
              await save(ctx, sessionID, state);
              trace(`[${tag(sessionID)}] bootstrap ${state.items.length ? "new-turn" : "initial"}`);
            } else {
              trace(`[${tag(sessionID)}] context ${state.items.length ? "all-done" : "no-state"}`);
            }
            return;
          }
          if (await resolveItem(ctx, item, state, sessionID)) {
            await save(ctx, sessionID, state);
            trace(
              `[${tag(sessionID)}] resolve item=${state.items.indexOf(item) + 1} skills=${item.skills.join(",") || "-"} checks=${item.checks.length} key=${item.gateKey}`,
            );
          }
          const note = workNote(state, item);
          if (note) event.messages.push(userMessage(note));
          trace(`[${tag(sessionID)}] context item=${state.items.indexOf(item) + 1} checks=${item.checks.length} met=${metCount(item)}`);
        } catch (error) {
          trace(`[${tag(event?.sessionID)}] error context ${String(error).slice(0, 120)}`);
        }
      }),
    );

    // Before the todo tool stores a payload: drop old completed items so the
    // list stays a working plan. A newly claimed item is not in `done` yet, so
    // it survives to the claim audit; older completed items do not.
    registrations.push(
      await ctx.tool.hook("execute.before", async (event) => {
        try {
          if (!/^todowrite$/i.test(String(event?.tool ?? ""))) return;
          const todos = Array.isArray(event.input?.todos) ? event.input.todos : [];
          if (todos.length <= 1) return;
          const state = await load(ctx, event.sessionID);
          const pruned = pruneTodos(todos, state.done);
          if (pruned.length === todos.length) return;
          event.input.todos = pruned;
          trace(`[${tag(event.sessionID)}] prune todos=${todos.length} kept=${pruned.length}`);
        } catch (error) {
          trace(`[${tag(event?.sessionID)}] error prune ${String(error).slice(0, 120)}`);
        }
      }),
    );

    // Per tool call: record it, append the footer the next action is chosen
    // from, and run a cadence audit so the marks do not go stale mid-turn.
    // `execute` (Code Mode) is still recorded for audit cadence/evidence, but
    // its result is not mutated with a footer because it is a structured return value.
    registrations.push(
      await ctx.tool.hook("execute.after", async (event) => {
        try {
          const tool = String(event?.tool ?? "");
          if (/^todowrite$/i.test(tool)) return;
          const isExecute = /^execute$/i.test(tool);
          const sessionID = event.sessionID;
          const state = await load(ctx, sessionID);
          if (await isChildSession(ctx, sessionID, state)) return;
          recordEvent(sessionID, state, tool, event.input, event);
          if (markLoaded(state, /^skill$/i.test(tool) ? String(event.input?.id ?? event.input?.name ?? "") : "")) {
            await save(ctx, sessionID, state);
          }

          const item = currentItem(state);
          if (!item) return;
          if (await resolveItem(ctx, item, state, sessionID)) {
            await save(ctx, sessionID, state);
          }
          if (!item.checks?.length) return;
          // A footer is debt, not status: append it only while an actionable
          // gap exists, or once as a clearance mark when the item hits all met.
          if (event.status === "completed" && !isExecute) {
            if (actionableGap(item)) {
              event.result = appendText(event.result, footer(state, item));
              trace(`[${tag(sessionID)}] footer tool=${tool}`);
            } else if (item.clearancePending) {
              item.clearancePending = false;
              await save(ctx, sessionID, state);
              event.result = appendText(event.result, footer(state, item));
              trace(`[${tag(sessionID)}] footer-clear tool=${tool}`);
            }
          }

          if (
            judgeEnabled() &&
            !state.auditing &&
            !item.checks.some((check) => isBlockingCheck(check) && check.state !== "met") &&
            Date.now() - (item.auditedAt ?? 0) >= (item.auditGap ?? AUDIT_MIN_MS) &&
            state.events.filter((entry) => entry.t >= (item.auditedAt ?? item.startedAt ?? 0)).length >= AUDIT_EVENTS
          ) {
            state.auditing = true;
            void serial(sessionID, async () => {
              const liveState = await load(ctx, sessionID);
              const liveItem = currentItem(liveState);
              if (!liveItem || !liveItem.checks?.length || !sameItem(liveItem.text, item.text)) return;
              await audit(ctx, sessionID, liveState, liveItem, "cadence");
            })
              .catch((error) => trace(`[${tag(sessionID)}] audit-error ${String(error).slice(0, 100)}`))
              .finally(() => {
                state.auditing = false;
              });
          }
        } catch (error) {
          trace(`[${tag(event?.sessionID)}] error footer ${String(error).slice(0, 120)}`);
        }
      }),
    );

    // On todowrite: merge the plan, resolve the new item's skills and gate, and
    // audit before accepting a completion.
    registrations.push(
      await ctx.tool.hook("execute.after", async (event) => {
        try {
          if (!/^todowrite$/i.test(String(event?.tool ?? ""))) return;
          const sessionID = event.sessionID;
          await serial(sessionID, async () => {
            const state = await load(ctx, sessionID);
            const todos = Array.isArray(event.input?.todos) ? event.input.todos : [];
            if (!todos.length) return;
            // A claim is a transition to completed, not a re-statement of an
            // item that was already closed; re-auditing the whole list on every
            // call would spend judgements on finished work.
            const before = state.items.map((entry) => ({ text: entry.text, status: entry.status }));
            mergeTodos(state, todos);

            // A claim is accepted only when the deterministic gate passes; the
            // optional judge is advisory and never blocks. Rejected claims stay
            // in_progress. The pointer may already have moved to the next item.
            const claimed = newClaims(before, state.items, todos);
            let auditUnavailable = false;
            const rejectedList = [];
            for (const entry of claimed) {
              await resolveItem(ctx, entry, state, sessionID);
              // Hybrid fallback: when repro:confirm is waiting on behavioral
              // verification and an ad-hoc non-build shell probe ran after the
              // edit, ask the decision model (if configured) before blocking.
              if (entry.contradictedAt && judgeEnabled()) {
                const repro = entry.checks.find((c) => c.id === "repro:confirm");
                if (repro && repro.state !== "met") {
                  const ledgerNow = computeLedger(state, sessionID, entry);
                  if (ledgerNow.probedBeforeEdit && !ledgerNow.postEditBehavioral && ledgerNow.postEditProbes.length) {
                    const ok = await classifyAdhocBehavioralVerify(entry, ledgerNow.postEditProbes);
                    if (ok) {
                      entry.adHocVerifiedAt = Math.max(Date.now(), ledgerNow.lastEditAt);
                      await resolveItem(ctx, entry, state, sessionID);
                    }
                  }
                }
              }
              const blockingOpen = entry.checks.filter((check) => isBlockingCheck(check) && check.state !== "met");
              if (blockingOpen.length) {
                entry.status = "in_progress";
                rejectedList.push(entry);
                continue;
              }
              if (
                judgeEnabled() &&
                entry.checks.some((check) => !isBlockingCheck(check) && check.state !== "met")
              ) {
                const verdict = await audit(ctx, sessionID, state, entry, "claim");
                if (verdict === "unavailable") {
                  auditUnavailable = true;
                  trace(`[${tag(sessionID)}] audit-skipped unavailable`);
                }
              }
              if (entry.checks.some((check) => isBlockingCheck(check) && check.state !== "met")) {
                entry.status = "in_progress";
                rejectedList.push(entry);
              } else if (entry.contradictedAt && state.contradictedAt === entry.contradictedAt) {
                state.contradictedAt = 0;
              }
            }

            const item = currentItem(state);
            if (item) await resolveItem(ctx, item, state, sessionID);

            const rejected = rejectedList[0];
            // Keep the ledger in step with what actually stayed completed after
            // the audit; a rejected claim remains open and is not `done`.
            markCompleted(state);
            let note = "Work-state: no open item.";
            if (rejected) {
              const open = rejected.checks.filter(
                (check) => check.state !== "met" && (isBlockingCheck(check) || check.state === "unmet"),
              );
              note = `Work-state: item "${clip(rejected.text, 80)}" is NOT complete. Open gate lines: ${open.map((check) => check.label).join(", ")}. It stays in_progress.`;
            } else if (auditUnavailable) {
              note = "Work-state: audit skipped (decision API unavailable); continuing.";
            } else if (item) {
              note = `Work-state: item "${clip(item.text, 80)}" in progress (${metCount(item)}/${item.checks.length} gate lines met).`;
            } else if (claimed.length) {
              const last = claimed[claimed.length - 1];
              const allMet = last.checks.every((check) => check.state === "met");
              const advisoryUnmet = last.checks
                .filter((check) => !isBlockingCheck(check) && check.state === "unmet")
                .map((check) => check.id);
              const buildOnlyTag =
                last.verifyKind === "build_only" ? " [build/lint only — runtime behavior unverified]" : "";
              note = allMet
                ? `Work-state: item "${clip(last.text, 80)}" complete (all gate lines met).${buildOnlyTag}`
                : advisoryUnmet.length
                  ? `Work-state: item "${clip(last.text, 80)}" complete (deterministic gate met; advisory unmet: ${advisoryUnmet.join(", ")}).${buildOnlyTag}`
                  : `Work-state: item "${clip(last.text, 80)}" complete (deterministic gate met).${buildOnlyTag}`;
            }
            if (event.status === "completed") {
              event.result = appendText(event.result, note);
            }
            await save(ctx, sessionID, state);
            trace(`[${tag(sessionID)}] todo items=${state.items.length} cur=${item ? state.items.indexOf(item) + 1 : 0} skills=${item?.skills?.join(",") || "-"} checks=${item?.checks?.length || 0} met=${item ? metCount(item) : 0}`);
          });
        } catch (error) {
          trace(`[${tag(event?.sessionID)}] error todo ${String(error).slice(0, 120)}`);
        }
      }),
    );

    // On idle: refresh the deterministic ledger only (offline, 0 API calls).
    // Skipping the advisory judge at idle prevents simultaneous 2-request
    // collisions with follow-through.js on the shared Gemini Decisions API key.
    registrations.push(
      await ctx.session.hook("experimental.idle", async ({ sessionID, background }) => {
        if (background?.some((job) => job.sessionID === sessionID && job.kind !== "shell")) return;
        try {
          const session = await ctx.session.get({ sessionID });
          if (session?.parentID) return;
          await serial(sessionID, async () => {
            const state = await load(ctx, sessionID);
            const item = currentItem(state);
            if (!item) return;
            if (await resolveItem(ctx, item, state, sessionID)) {
              await save(ctx, sessionID, state);
            }
          });
        } catch (error) {
          trace(`[${tag(sessionID)}] error idle ${String(error).slice(0, 120)}`);
        }
      }),
    );

    return async () => {
      for (const registration of registrations) {
        try {
          await registration?.dispose?.();
        } catch {}
      }
    };
  },
};

// Exported for the offline test; not used by OpenCode.
export const __test = { authoredGate, gateIsFallback, labelOf, parseSkillAnnotation, mergeTodos, newClaims, markLoaded, actionableGap, workNote, footer, normText, pruneTodos, markCompleted, resolveItem, clipEvidence, redactSecrets, partText, gatherEvidence, sameItem, evidenceDigest, isBlockingCheck, judgeEnabled, ledgerVerdict, verificationPassed, verificationKind, isProbeEvent, isBehavioralVerifyEvent, shellEditPaths, editInfo, CONTRADICTION_RE };
