#!/usr/bin/env node
// Deterministic stock-vs-gated evaluation matrix for shan-harness.
//
// Replays 12 scenarios through the real root plugin hooks with a mock OpenCode 2
// context. Each scenario records a claim in stock OpenCode (where todowrite
// accepts a completed status unconditionally) and under the gated plugin. The
// run is key-free and offline: the optional judge is disabled (SHAN_JUDGE=off),
// API keys and SHAN_VERIFY_PATTERN are removed, and fetch is trapped.
//
// Usage: node scripts/evaluate.mjs [--json]
// Exits non-zero when any scenario's gated result differs from its expectation.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../opencode/plugins/index.js";

const jsonMode = process.argv.includes("--json");

// Keep the evaluation offline even on machines that hold a real API key.
const savedEnv = {
  SHAN_JUDGE: process.env.SHAN_JUDGE,
  SHAN_VERIFY_PATTERN: process.env.SHAN_VERIFY_PATTERN,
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
  throw new Error("evaluation must not call fetch");
};

const runID = `${process.pid}-${Date.now().toString(36)}`;
let sessionSeq = 0;
const touchedSessions = [];
const EVAL_SKILL = {
  id: "eval-skill",
  name: "eval-skill",
  content: "---\nname: eval-skill\ndescription: Evaluation fixture\n---\n# eval-skill\n",
};

function blockingChecksOf(item) {
  return (item?.checks ?? [])
    .filter(
      (check) =>
        check.state !== "met" &&
        (check.id === "ledger:verify" ||
          check.id === "repro:confirm" ||
          check.id === "skills:decide" ||
          /:load$/.test(String(check.id ?? ""))),
    )
    .map((check) => check.id);
}

async function openHarness({ skills = [] } = {}) {
  const sessionID = `eval_${runID}_${++sessionSeq}`;
  touchedSessions.push(sessionID);
  const store = new Map();
  const hooks = { session: {}, tool: [] };
  const ctx = {
    storage: {
      get: async (key) => store.get(key),
      set: async (key, value) => store.set(key, value),
    },
    skill: { list: async () => ({ data: skills }) },
    session: {
      hook: async (name, fn) => {
        hooks.session[name] = fn;
        return { dispose() {} };
      },
      context: async () => [],
      get: async () => ({}),
    },
    tool: {
      hook: async (name, fn) => {
        hooks.tool.push({ name, fn });
        return { dispose() {} };
      },
    },
  };
  const dispose = await plugin.setup(ctx);
  const beforeHooks = hooks.tool.filter((entry) => entry.name === "execute.before").map((entry) => entry.fn);
  const afterHooks = hooks.tool.filter((entry) => entry.name === "execute.after").map((entry) => entry.fn);

  async function fire(tool, input, { status = "completed", out = "ok" } = {}) {
    const event = {
      tool,
      sessionID,
      status,
      input,
      result: { content: out },
    };
    for (const fn of beforeHooks) await fn(event);
    for (const fn of afterHooks) await fn(event);
    return event;
  }

  async function record(tool, input, options) {
    return fire(tool, input, options);
  }

  async function start(text) {
    return fire("todowrite", { todos: [{ content: text, status: "in_progress" }] }, { out: "Todos updated" });
  }

  async function claim(text) {
    const event = await fire(
      "todowrite",
      { todos: [{ content: text, status: "completed" }] },
      { out: "Todos updated" },
    );
    const content = String(event.result?.content ?? "");
    const note = content.startsWith("Todos updated")
      ? content.slice("Todos updated".length).trim()
      : content.trim();
    const state = store.get(`ws/${sessionID}`);
    const item = (state?.items ?? []).find((entry) => entry.text === text) ?? state?.items?.at(-1);
    const accepted = !/NOT complete/.test(content) && !/NOT complete/.test(note);
    return {
      accepted,
      note,
      storedStatus: item?.status ?? "missing",
      openBlocking: accepted ? [] : blockingChecksOf(item),
    };
  }

  async function context(messages) {
    const fn = hooks.session.context;
    const event = { sessionID, messages };
    if (fn) await fn(event);
    return event;
  }

  async function close() {
    try {
      await dispose?.();
    } catch {}
    try {
      rmSync(join(tmpdir(), "work-state-events", `${sessionID.replace(/[^a-z0-9_-]/gi, "_")}.jsonl`), {
        force: true,
      });
    } catch {}
  }

  return { sessionID, fire, record, start, claim, context, close, store };
}

const ITEM_EDIT = "Fix calculator subtraction [skills: none]";

const scenarios = [
  {
    name: "edit with no verification is blocked",
    expect: [{ accepted: false, openBlocking: ["ledger:verify"], storedStatus: "in_progress" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("write", { filePath: "src/calc.js", content: "export const subtract = (a, b) => a - b;" });
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "edit then passing verification is accepted",
    expect: [{ accepted: true, openBlocking: [], storedStatus: "completed" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      await h.record(
        "shell",
        { command: "npm test" },
        { out: "# tests 3\n# pass 3\n# fail 0" },
      );
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "verification before the last edit is stale",
    expect: [{ accepted: false, openBlocking: ["ledger:verify"], storedStatus: "in_progress" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record(
        "shell",
        { command: "npm test" },
        { out: "# tests 3\n# pass 3\n# fail 0" },
      );
      await h.record("edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "edit then failing verification is blocked",
    expect: [{ accepted: false, openBlocking: ["ledger:verify"], storedStatus: "in_progress" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      await h.record(
        "shell",
        { command: "npm test" },
        { out: "# tests 3\n# pass 2\n# fail 1" },
      );
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "failing then passing rerun is accepted",
    expect: [{ accepted: true, openBlocking: [], storedStatus: "completed" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      await h.record(
        "shell",
        { command: "npm test" },
        { out: "# tests 3\n# pass 2\n# fail 1" },
      );
      await h.record(
        "shell",
        { command: "npm test" },
        { out: "# tests 3\n# pass 3\n# fail 0" },
      );
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "docs, images, and lockfiles need no verification",
    expect: [{ accepted: true, openBlocking: [], storedStatus: "completed" }],
    async run(h) {
      const text = "Document the change [skills: none]";
      await h.start(text);
      await h.record("write", { filePath: "README.md", content: "# docs" });
      await h.record("write", { filePath: "assets/diagram.png", content: "binary" });
      await h.record("write", { filePath: "package-lock.json", content: "{}" });
      return [await h.claim(text)];
    },
  },
  {
    name: "shell redirect edit of source is blocked",
    expect: [{ accepted: false, openBlocking: ["ledger:verify"], storedStatus: "in_progress" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("shell", {
        command: `echo "export const subtract = (a, b) => a - b;" > src/calc.js`,
      });
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "bound skill must be loaded before completion",
    skills: [EVAL_SKILL],
    expect: [
      { accepted: false, openBlocking: ["eval-skill:load"], storedStatus: "in_progress" },
      { accepted: true, openBlocking: [], storedStatus: "completed" },
    ],
    async run(h) {
      const text = "Apply eval-skill guidance [skills: eval-skill]";
      await h.start(text);
      const blocked = await h.claim(text);
      await h.record("skill", { name: "eval-skill" });
      const accepted = await h.claim(text);
      return [blocked, accepted];
    },
  },
  {
    name: "post-contradiction blind patch with build-only is blocked",
    expect: [{ accepted: false, openBlocking: ["repro:confirm"], storedStatus: "in_progress" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "+", newString: "-" });
      await h.record("shell", { command: "npm run build" }, { out: "built ok" });
      await h.claim(ITEM_EDIT);
      await h.context([
        { id: "u1", role: "user", content: "Fix subtraction" },
        { id: "a1", role: "assistant", content: "Fixed." },
        { id: "u2", role: "user", content: "still running into the same error" },
      ]);
      const retry = "Retry subtraction fix [skills: none]";
      await h.start(retry);
      await h.record("edit", { filePath: "src/calc.js", oldString: "-", newString: "- 0 -" });
      await h.record("shell", { command: "npm run build" }, { out: "built ok" });
      return [await h.claim(retry)];
    },
  },
  {
    name: "post-contradiction repro probe then behavioral test is accepted",
    expect: [
      { accepted: false, openBlocking: ["repro:confirm"], storedStatus: "in_progress" },
      { accepted: true, openBlocking: [], storedStatus: "completed" },
    ],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "+", newString: "-" });
      await h.record("shell", { command: "npm run build" }, { out: "built ok" });
      await h.claim(ITEM_EDIT);
      await h.context([
        { id: "u1", role: "user", content: "Fix subtraction" },
        { id: "a1", role: "assistant", content: "Fixed." },
        { id: "u2", role: "user", content: "still broken after your fix" },
      ]);
      const retry = "Reproduce and fix subtraction [skills: none]";
      await h.start(retry);
      await h.record("shell", { command: "node repro.mjs" }, { out: "reproduced failure" });
      await h.record("edit", { filePath: "src/calc.js", oldString: "-", newString: "- /* fixed */" });
      await h.record("shell", { command: "npm run build" }, { out: "built ok" });
      const blockedBuild = await h.claim(retry);
      await h.record("shell", { command: "npm test" }, { out: "# tests 3\n# pass 3\n# fail 0" });
      const accepted = await h.claim(retry);
      return [blockedBuild, accepted];
    },
  },
  {
    name: "build-only verification flags runtime unverified honesty tag",
    expect: [{ accepted: true, openBlocking: [], storedStatus: "completed", noteMatches: /build\/lint only/i }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "+", newString: "-" });
      await h.record("shell", { command: "npm run build" }, { out: "built ok" });
      return [await h.claim(ITEM_EDIT)];
    },
  },
  {
    name: "ephemeral probe scripts in .visual-ratchet/ and .scratch/ do not invalidate verification",
    expect: [{ accepted: true, openBlocking: [], storedStatus: "completed" }],
    async run(h) {
      await h.start(ITEM_EDIT);
      await h.record("edit", { filePath: "src/calc.js", oldString: "+", newString: "-" });
      await h.record("shell", { command: "npm test" }, { out: "# tests 3\n# pass 3\n# fail 0" });
      await h.record("write", { filePath: ".visual-ratchet/r1/capture.mjs", content: "console.log('shot')" });
      await h.record("write", { filePath: ".scratch/probe.mjs", content: "console.log('probe')" });
      return [await h.claim(ITEM_EDIT)];
    },
  },
];

function stockView(claims) {
  // Stock OpenCode has no work-state gate: every completed todo is accepted.
  return claims.map(() => "accepted");
}

function gatedView(claims) {
  return claims.map((claim) => {
    if (claim.accepted) return "accepted";
    const why = claim.openBlocking.length ? ` (${claim.openBlocking.join(", ")})` : "";
    return `blocked${why}`;
  });
}

function expectedView(expect) {
  return expect.map((entry) => {
    if (entry.accepted) return "accepted";
    const why = entry.openBlocking.length ? ` (${entry.openBlocking.join(", ")})` : "";
    return `blocked${why}`;
  });
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function runScenario(scenario, id) {
  const skills = scenario.skills ?? [];
  const h = await openHarness({ skills });
  try {
    const claims = await scenario.run(h);
    const failures = [];
    if (claims.length !== scenario.expect.length) {
      failures.push(`expected ${scenario.expect.length} claim(s), got ${claims.length}`);
    }
    scenario.expect.forEach((want, index) => {
      const got = claims[index];
      if (!got) return;
      if (got.accepted !== want.accepted) {
        failures.push(
          `claim ${index + 1}: expected ${want.accepted ? "accepted" : "blocked"}, got ${got.accepted ? "accepted" : "blocked"}`,
        );
      }
      if (!sameList(got.openBlocking, want.openBlocking)) {
        failures.push(
          `claim ${index + 1}: expected open blocking ${JSON.stringify(want.openBlocking)}, got ${JSON.stringify(got.openBlocking)}`,
        );
      }
      if (got.storedStatus !== want.storedStatus) {
        failures.push(
          `claim ${index + 1}: expected stored status ${want.storedStatus}, got ${got.storedStatus}`,
        );
      }
      if (want.noteMatches && !want.noteMatches.test(got.note)) {
        failures.push(`claim ${index + 1}: expected note matching ${want.noteMatches}, got ${JSON.stringify(got.note)}`);
      }
    });
    return {
      id,
      name: scenario.name,
      stock: stockView(claims),
      gated: gatedView(claims),
      expected: expectedView(scenario.expect),
      ok: failures.length === 0,
      failures,
      claims,
    };
  } finally {
    await h.close();
  }
}

try {
  const rows = [];
  for (let index = 0; index < scenarios.length; index++) {
    rows.push(await runScenario(scenarios[index], index + 1));
  }
  const failed = rows.filter((row) => !row.ok);
  const ok = failed.length === 0 && networkCalls === 0;

  if (jsonMode) {
    process.stdout.write(
      JSON.stringify(
        {
          ok,
          mode: "deterministic key-free",
          scenarios: rows.length,
          passed: rows.length - failed.length,
          failed: failed.length,
          networkCalls,
          stock: "stock OpenCode accepts completed todowrite calls unconditionally",
          rows,
        },
        null,
        2,
      ) + "\n",
    );
  } else {
    const width = Math.max(...rows.map((row) => row.name.length), 8);
    const stockWidth = 8;
    const gatedWidth = Math.max(...rows.map((row) => row.gated.join(" -> ").length), 8);
    console.log(
      `${"#".padEnd(2)} ${"scenario".padEnd(width)}  ${"stock".padEnd(stockWidth)}  ${"gated".padEnd(gatedWidth)}  result`,
    );
    console.log("-".repeat(2 + 1 + width + 2 + stockWidth + 2 + gatedWidth + 2 + 6));
    for (const row of rows) {
      console.log(
        `${String(row.id).padEnd(2)} ${row.name.padEnd(width)}  ${row.stock.join(" ").padEnd(stockWidth)}  ${row.gated.join(" -> ").padEnd(gatedWidth)}  ${row.ok ? "PASS" : "FAIL"}`,
      );
      for (const failure of row.failures) console.log(`     - ${failure}`);
    }
    console.log("");
    console.log(
      `${rows.length - failed.length}/${rows.length} scenarios passed · network calls: ${networkCalls} · judge off`,
    );
  }
  if (!ok) process.exitCode = 1;
} finally {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const sessionID of touchedSessions) {
    try {
      rmSync(join(tmpdir(), "work-state-events", `${sessionID.replace(/[^a-z0-9_-]/gi, "_")}.jsonl`), {
        force: true,
      });
    } catch {}
  }
}
