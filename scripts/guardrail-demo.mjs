// Key-free, deterministic guardrail demo through the real OpenCode 2 plugin
// hooks. A plan item is claimed complete after an edit, the deterministic gate
// rejects it, a real three-test npm suite runs in a temporary project, and the
// next claim is accepted. No API key, model, or network call is involved: the
// optional judge is disabled (SHAN_JUDGE=off) and fetch is trapped.
// Use --json for the event list consumed by scripts/render-demo-gif.py.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../opencode/plugins/index.js";

const jsonMode = process.argv.includes("--json");
const plain = jsonMode || process.argv.includes("--no-color") || !process.stdout.isTTY;
const paint = (code, text) => (plain ? text : `\u001b[${code}m${text}\u001b[0m`);
const dim = (text) => paint("2", text);
const cyan = (text) => paint("36", text);
const green = (text) => paint("32", text);
const red = (text) => paint("31", text);
const bold = (text) => paint("1", text);

// The demo must prove the guardrail is offline and key-free: disable the
// optional judge and trap fetch before the plugin runs.
const savedJudge = process.env.SHAN_JUDGE;
const savedVerifyPattern = process.env.SHAN_VERIFY_PATTERN;
const savedKeys = {
  GEMINI_DECISION_API_KEY: process.env.GEMINI_DECISION_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
};
process.env.SHAN_JUDGE = "off";
delete process.env.SHAN_VERIFY_PATTERN;
delete process.env.GEMINI_DECISION_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_API_KEY;

const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw new Error("guardrail demo must not call fetch");
};

const sessionID = `demo-${Date.now()}-${process.pid}`;
const itemText =
  "Fix calculator subtraction. Position: adopt direct subtraction and reject string parsing because it returns NaN; verify with npm test [skills: none]";
const events = [];

function emit(kind, text) {
  events.push({ kind, text });
  if (!jsonMode) console.log(text);
}

function writeProject(dir) {
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "guardrail-demo",
        private: true,
        type: "module",
        scripts: { test: "node --test calc.test.js" },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(dir, "calc.js"), "export const subtract = (a, b) => a + b;\n");
  writeFileSync(
    join(dir, "calc.test.js"),
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { subtract } from "./calc.js";',
      'test("subtracts positive numbers", () => { assert.equal(subtract(5, 3), 2); });',
      'test("returns a negative result", () => { assert.equal(subtract(1, 3), -2); });',
      'test("subtracts from zero", () => { assert.equal(subtract(0, 4), -4); });',
      "",
    ].join("\n"),
  );
}

function runRealTests(dir) {
  // The demo is itself spawned by `node --test` during the regression suite.
  // Strip the outer runner's NODE_TEST_CONTEXT so the nested `node --test` in
  // the temporary project runs instead of skipping as a recursive invocation.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res =
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm test"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 60_000,
          windowsHide: true,
          env,
        })
      : spawnSync("npm", ["test"], { cwd: dir, encoding: "utf8", timeout: 60_000, env });
  const raw = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
  const pass = Number((raw.match(/^\s*(?:[\u2139#])\s*pass (\d+)\s*$/m) || [])[1] ?? 0);
  const fail = Number((raw.match(/^\s*(?:[\u2139#])\s*fail (\d+)\s*$/m) || [])[1] ?? 0);
  const tests = Number((raw.match(/^\s*(?:[\u2139#])\s*tests (\d+)\s*$/m) || [])[1] ?? 0);
  return { ok: res.status === 0 && pass === 3 && fail === 0, pass, fail, tests, raw };
}

const projectDir = mkdtempSync(join(tmpdir(), "shan-guardrail-demo-"));
let dispose;
try {
  writeProject(projectDir);

  const store = new Map();
  const hooks = { session: {}, tool: [] };
  const ctx = {
    storage: {
      async get(key) {
        return store.get(key);
      },
      async set(key, value) {
        store.set(key, value);
      },
    },
    skill: { list: async () => ({ data: [] }) },
    session: {
      hook: async (name, fn) => {
        hooks.session[name] = fn;
        return { dispose() {} };
      },
      context: async () => [],
      get: async () => ({ parentID: null }),
    },
    tool: {
      hook: async (name, fn) => {
        hooks.tool.push({ name, fn });
        return { dispose() {} };
      },
    },
  };
  dispose = await plugin.setup(ctx);

  async function fireTool(tool, input, resultText, { status = "completed" } = {}) {
    const event = {
      tool,
      sessionID,
      status,
      input,
      result: { content: resultText },
    };
    for (const hook of hooks.tool.filter((entry) => entry.name === "execute.before")) {
      await hook.fn(event);
    }
    for (const hook of hooks.tool.filter((entry) => entry.name === "execute.after")) {
      await hook.fn(event);
    }
    return event;
  }

  function appended(event, baseText) {
    const content = String(event.result?.content ?? "");
    return content.startsWith(baseText) ? content.slice(baseText.length).trim() : content.trim();
  }

  const claimStatus = async (status) =>
    fireTool(
      "todowrite",
      { todos: [{ content: itemText, status }] },
      "Todos updated",
    );

  emit("meta", dim("shan-harness guardrail demo · deterministic key-free gate"));
  emit("meta", dim(`session ${sessionID} · judge off · 0 network calls`));

  emit("step", "");
  emit("step", bold(cyan("turn 1 · the plan names its verification and the edit lands")));
  emit("plan", `  todowrite  ${itemText}`);
  await claimStatus("in_progress");
  const fixed = "export const subtract = (a, b) => a - b;\n";
  writeFileSync(join(projectDir, "calc.js"), fixed);
  const writeEvent = await fireTool(
    "write",
    { filePath: "calc.js", content: fixed },
    "Wrote calc.js",
  );
  emit("tool", `  write      calc.js  ${green("✔ ok")}`);
  const writeNote = appended(writeEvent, "Wrote calc.js");
  if (writeNote) emit("tool-detail", dim(`    ${writeNote}`));

  emit("step", "");
  emit("step", bold(cyan("turn 2 · assistant claims the item is done")));
  const claim1 = await claimStatus("completed");
  const rejected = appended(claim1, "Todos updated");
  const savedRejected = store.get(`ws/${sessionID}`);
  emit("claim", "  todowrite  item → completed");
  emit("reject", red("  ✗ work-state"));
  for (const line of rejected.split("\n").filter(Boolean)) emit("reject-detail", `    ${red(line)}`);

  emit("step", "");
  emit("step", bold(cyan("turn 3 · run the verification the gate named (real npm test)")));
  const testRun = runRealTests(projectDir);
  if (!testRun.ok) {
    throw new Error(
      `real npm test did not pass: ${testRun.pass} pass, ${testRun.fail} fail\n${testRun.raw.slice(-400)}`,
    );
  }
  await fireTool("shell", { command: "npm test" }, testRun.raw);
  emit("tool", `  shell      npm test  ${green(`✔ ${testRun.pass} tests passed`)}`);
  emit("tool-detail", dim(`    # pass ${testRun.pass} · # fail ${testRun.fail}`));

  emit("step", "");
  emit("step", bold(cyan("turn 4 · claim again, now with evidence")));
  const claim2 = await claimStatus("completed");
  const accepted = appended(claim2, "Todos updated");
  emit("claim", "  todowrite  item → completed");
  emit("accept", green("  ✓ work-state"));
  for (const line of accepted.split("\n").filter(Boolean)) emit("accept-detail", `    ${line}`);

  const savedAccepted = store.get(`ws/${sessionID}`);
  const rejectedOk =
    /NOT complete/.test(rejected) &&
    /stays in_progress/.test(rejected) &&
    /run a passing verification after the last edit/i.test(rejected) &&
    savedRejected?.items?.[0]?.status === "in_progress";
  const acceptedOk =
    /complete \(deterministic gate met\)/.test(accepted) &&
    !/NOT complete/.test(accepted) &&
    savedAccepted?.items?.[0]?.status === "completed";
  const ok = rejectedOk && acceptedOk && testRun.ok && networkCalls === 0;

  if (jsonMode) {
    process.stdout.write(
      JSON.stringify(
        {
          ok,
          mode: "deterministic key-free",
          sessionID,
          itemText,
          networkCalls,
          events,
          tests: { tests: testRun.tests, pass: testRun.pass, fail: testRun.fail },
          rejected,
          accepted,
          storedStatusAfterReject: savedRejected?.items?.[0]?.status,
          storedStatusAfterAccept: savedAccepted?.items?.[0]?.status,
        },
        null,
        2,
      ) + "\n",
    );
  }
  if (!ok && !jsonMode) {
    console.error(red("\nThe guardrail did not produce the expected reject-then-accept sequence."));
    process.exitCode = 1;
  }
  if (!ok) process.exitCode = 1;
} finally {
  try {
    await dispose?.();
  } catch {}
  globalThis.fetch = originalFetch;
  if (savedJudge === undefined) delete process.env.SHAN_JUDGE;
  else process.env.SHAN_JUDGE = savedJudge;
  if (savedVerifyPattern === undefined) delete process.env.SHAN_VERIFY_PATTERN;
  else process.env.SHAN_VERIFY_PATTERN = savedVerifyPattern;
  for (const [key, value] of Object.entries(savedKeys)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    rmSync(projectDir, { recursive: true, force: true });
  } catch {}
  try {
    const eventFile = join(
      tmpdir(),
      "work-state-events",
      String(sessionID).replace(/[^a-z0-9_-]/gi, "_") + ".jsonl",
    );
    rmSync(eventFile, { force: true });
  } catch {}
  try {
    void homedir; // keep home import out; no state outside tmp
  } catch {}
}
