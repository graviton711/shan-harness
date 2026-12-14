// Replays one real work-state claim against the live Decisions API:
// a plan item is claimed complete after an edit, the gate rejects it, a real
// three-test npm suite runs, and the next claim is accepted.
//
// This is the transcript behind assets/guardrail-demo.gif. It needs the same
// key as the plugin (~/.config/opencode/.secrets/gemini-decision-key or
// GEMINI_DECISION_API_KEY) and network access. Use --json for the event list.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import workState from "../opencode/plugins/work-state.js";

const jsonMode = process.argv.includes("--json");
const plain = process.argv.includes("--no-color") || !process.stdout.isTTY;
const paint = (code, text) => (plain ? text : `\u001b[${code}m${text}\u001b[0m`);
const dim = (text) => paint("2", text);
const cyan = (text) => paint("36", text);
const green = (text) => paint("32", text);
const red = (text) => paint("31", text);
const yellow = (text) => paint("33", text);
const bold = (text) => paint("1", text);

// Record the real token usage of each Decisions API call for the README and
// for this demo's own report. The response body is still returned untouched.
const usage = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const started = performance.now();
  const response = await originalFetch(url, init);
  if (/\/decisions$/.test(String(url))) {
    const originalJson = response.json.bind(response);
    response.json = async () => {
      const body = await originalJson();
      usage.push({
        ms: Math.round(performance.now() - started),
        input: body.usage?.total_input_tokens ?? null,
        output: body.usage?.total_output_tokens ?? null,
      });
      return body;
    };
  }
  return response;
};

const sessionID = `demo-${Date.now()}`;
const itemText =
  "Position: adopt direct numeric subtraction in calc.js and reject the string-parsing route because it returns NaN; verify with npm test [skills: none]";
const events = [];
const traceBefore = readTraceOffset();

function emit(kind, text) {
  events.push({ kind, text });
  if (!jsonMode) console.log(text);
}

function readTraceOffset() {
  const file = join(tmpdir(), "work-state.log");
  try {
    return readFileSync(file, "utf8").length;
  } catch {
    return 0;
  }
}

async function readNewTrace() {
  const file = join(tmpdir(), "work-state.log");
  try {
    const text = await readFile(file, "utf8");
    return text.slice(traceBefore).split("\n").filter((line) => /audit reason=claim/.test(line));
  } catch {
    return [];
  }
}

function shortAudit(line) {
  const match = String(line).match(/audit reason=claim (.*)$/);
  return match ? `audit claim ${match[1]}` : String(line);
}

const store = new Map();
const hooks = [];
const history = [];
const base = Date.now();

const ctx = {
  storage: {
    async get(key) {
      return store.get(key);
    },
    async set(key, value) {
      store.set(key, value);
    },
  },
  session: {
    async context() {
      return history;
    },
    async get() {
      return { parentID: null, agent: "build" };
    },
    async hook(name, fn) {
      hooks.push({ name, fn });
      return { dispose() {} };
    },
  },
  tool: {
    async hook(name, fn) {
      hooks.push({ name, fn });
      return { dispose() {} };
    },
  },
  skill: {
    async list() {
      return [];
    },
  },
};

function toolPart(name, input, output, completed) {
  return {
    type: "tool",
    name,
    state: { status: "completed", input, content: output },
    time: { completed },
  };
}

function pushAssistant(parts, at) {
  history.push({
    type: "assistant",
    id: `a${history.length + 1}`,
    time: { created: at },
    content: [{ type: "text", text: "Working." }, ...parts],
  });
}

async function fireTool(tool, input, resultText) {
  const event = {
    tool,
    sessionID,
    status: "completed",
    input,
    result: { content: resultText },
  };
  for (const hook of hooks.filter((entry) => entry.name === "execute.after")) {
    await hook.fn(event);
  }
  return typeof event.result.content === "string" ? event.result.content : "";
}

function appended(note, baseText) {
  return String(note).replace(baseText, "").trim();
}

// The verification turn runs a real npm test against a throwaway project with
// the same subtract implementation. Its captured output is what the hook sees;
// nothing in this step is typed by hand.
function runRealTests() {
  const dir = mkdtempSync(join(tmpdir(), "shan-guardrail-demo-"));
  try {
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
    writeFileSync(join(dir, "calc.js"), "export const subtract = (a, b) => a - b;\n");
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
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const res =
      process.platform === "win32"
        ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm test"], {
            cwd: dir,
            encoding: "utf8",
            timeout: 60_000,
            windowsHide: true,
          })
        : spawnSync(npm, ["test"], { cwd: dir, encoding: "utf8", timeout: 60_000 });
    const raw = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
    const pass = Number((raw.match(/^\s*[\u2139#]\s*pass (\d+)$/m) || [])[1] ?? 0);
    const fail = Number((raw.match(/^\s*[\u2139#]\s*fail (\d+)$/m) || [])[1] ?? 0);
    const names = raw
      .split(/\r?\n/)
      .filter((line) => /^✔ /.test(line.trim()))
      .map((line) => line.trim());
    return {
      ok: res.status === 0 && pass === 3 && fail === 0,
      pass,
      fail,
      detail: names.length ? names.join("\n") : raw.slice(-400),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const dispose = await workState.setup(ctx);

emit("meta", dim("shan-harness guardrail demo · live gemini-decision-1 decisions"));
emit("meta", dim(`session ${sessionID}`));

emit("step", "");
emit("step", bold(cyan("turn 1 · the plan names its verification")));
emit("plan", `  todowrite  ${itemText}`);
const planResult = await fireTool("todowrite", { todos: [{ content: itemText, status: "in_progress" }] }, "Todos updated");

pushAssistant([toolPart("write", { path: "calc.js", content: "export const subtract = (a, b) => a - b" }, "Wrote calc.js", base + 1000)], base + 1000);
emit("tool", `  write      calc.js  ${green("ok")}`);

emit("step", "");
emit("step", bold(cyan("turn 2 · assistant claims the item is done")));
const claim = await fireTool("todowrite", { todos: [{ content: itemText, status: "completed" }] }, "Todos updated");
const rejected = appended(claim, "Todos updated");
emit("claim", `  todowrite  item → completed`);
emit("reject", red("  ✗ work-state"));
for (const line of rejected.split("\n")) emit("reject-detail", `    ${red(line)}`);
const firstAudit = await readNewTrace();
if (firstAudit.length) emit("trace", dim(`    ${shortAudit(firstAudit.at(-1))}`));

const testAt = base + 2000;
emit("step", "");
emit("step", bold(cyan("turn 3 · run the verification the gate named")));
const testRun = runRealTests();
if (!testRun.ok) throw new Error(`real npm test did not pass: ${testRun.pass} pass, ${testRun.fail} fail`);
const testOutput = [testRun.detail, "", `# pass ${testRun.pass}`, `# fail ${testRun.fail}`].join("\n");
pushAssistant([toolPart("bash", { command: "npm test" }, testOutput, testAt)], testAt);
emit("tool", `  bash       npm test  ${green(`✔ ${testRun.pass} tests passed`)}`);
emit("tool-detail", dim(`    # pass ${testRun.pass} · # fail ${testRun.fail}`));

emit("step", "");
emit("step", bold(cyan("turn 4 · claim again, now with evidence")));
const accepted = await fireTool("todowrite", { todos: [{ content: itemText, status: "completed" }] }, "Todos updated");
const completed = appended(accepted, "Todos updated");
emit("claim", `  todowrite  item → completed`);
emit("accept", green("  ✓ work-state"));
for (const line of completed.split("\n")) emit("accept-detail", `    ${line}`);
const secondAudit = await readNewTrace();
if (secondAudit.length > firstAudit.length) emit("trace", dim(`    ${shortAudit(secondAudit.at(-1))}`));

await dispose();
globalThis.fetch = originalFetch;

const rejectedOk = /NOT complete/.test(rejected) && /stays in_progress/.test(rejected);
const acceptedOk = /complete \(all gate lines met\)/.test(completed);
if (jsonMode) {
  const result = {
    ok: rejectedOk && acceptedOk && testRun.ok,
    sessionID,
    itemText,
    events,
    usage,
    tests: { pass: testRun.pass, fail: testRun.fail },
    audits: [...firstAudit, ...secondAudit].map((line) => line.replace(/^\S+\s+/, "")),
  };
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
if (!rejectedOk || !acceptedOk) {
  if (!jsonMode) {
    console.error(yellow("\nThe gate did not show the expected reject-then-accept sequence. Check the decision API and rerun."));
  }
  process.exitCode = 1;
}
