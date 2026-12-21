import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SKILLS_PKG = join(REPO_ROOT, "packages", "shan-harness-skills");
const WS_PATH = join(REPO_ROOT, "opencode", "plugins", "work-state.js");
const FT_PATH = join(SKILLS_PKG, "opencode", "plugins", "follow-through.js");
const SR_PATH = join(SKILLS_PKG, "opencode", "plugins", "skill-router", "index.js");
const TC_PATH = join(SKILLS_PKG, "opencode", "plugins", "temporal-context.js");
const AGY_DIR = join(SKILLS_PKG, "agy-plugin");
const HOOKS_DIR = join(AGY_DIR, "hooks");
const CLI_PATH = join(SKILLS_PKG, "bin", "shan-harness.mjs");
const ROOT_ENTRY_PATH = join(REPO_ROOT, "opencode", "plugins", "index.js");
const DEMO_PATH = join(REPO_ROOT, "scripts", "guardrail-demo.mjs");
const EVAL_PATH = join(REPO_ROOT, "scripts", "evaluate.mjs");
const LIVE_PATH = join(REPO_ROOT, "scripts", "eval-live.mjs");

function offlineChildEnv(extra = {}) {
  const env = { ...process.env, ...extra, SHAN_JUDGE: "off", npm_config_update_notifier: "false" };
  delete env.SHAN_VERIFY_PATTERN;
  delete env.GEMINI_DECISION_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  return env;
}

const { default: wsPlugin, __test: ws } = await import(pathToFileURL(WS_PATH).href);
const { default: ftPlugin, shouldContinue, __test: ft } = await import(pathToFileURL(FT_PATH).href);
const { default: srPlugin } = await import(pathToFileURL(SR_PATH).href);
const { default: tcPlugin } = await import(pathToFileURL(TC_PATH).href);

function runHook(file, inputObj, extraEnv = {}) {
  const res = spawnSync(process.execPath, [join(HOOKS_DIR, file)], {
    cwd: AGY_DIR,
    input: JSON.stringify(inputObj),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_ROOT: AGY_DIR, ...extraEnv },
  });
  return { status: res.status, out: res.stdout?.trim() ?? "", err: res.stderr?.trim() ?? "" };
}

// ---------------------------------------------------------------------------
// 1. work-state.js tests
// ---------------------------------------------------------------------------

test("work-state: windowWidened session-wide audit-recheck is NOT blocked by ASK_MIN_GAP_MS", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_DECISION_API_KEY;
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let fetchCalls = 0;
  globalThis.fetch = async (_url, init) => {
    fetchCalls++;
    const body = JSON.parse(init.body);
    const hasEarlyProof = String(body.input).includes("path=early_proof.txt");
    const answers = Object.fromEntries(
      Object.keys(body.questions).map((k) => [k, { noul: hasEarlyProof ? 0.95 : 0.1 }]),
    );
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  try {
    const store = new Map();
    const hooks = { session: {}, tool: [] };
    const earlyTime = Date.now() - 60_000;
    const lateTime = Date.now();
    const mockCtx = {
      storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
      skill: { list: async () => ({ data: [] }) },
      session: {
        hook: async (name, fn) => { hooks.session[name] = fn; return { dispose() {} }; },
        context: async () => [
          {
            time: { created: earlyTime },
            content: [
              {
                type: "tool",
                name: "read",
                time: { completed: earlyTime },
                state: { status: "completed", input: { path: "early_proof.txt" }, content: [{ type: "text", text: "verified" }] },
              },
            ],
          },
          {
            time: { created: lateTime + 50 },
            content: [
              {
                type: "tool",
                name: "shell",
                time: { completed: lateTime + 50 },
                state: { status: "completed", input: { command: "echo ping" }, content: [{ type: "text", text: "ping" }] },
              },
            ],
          },
        ],
        get: async () => ({}),
      },
      tool: { hook: async (name, fn) => { hooks.tool.push({ name, fn }); return { dispose() {} }; } },
    };
    const dispose = await wsPlugin.setup(mockCtx);
    const todoAfter = hooks.tool.filter((h) => h.name === "execute.after")[1].fn;
    const ev = {
      tool: "todowrite",
      sessionID: "ses_widened_retry",
      status: "completed",
      input: { todos: [{ content: "Verify early_proof.txt. Position: read directly [skills: none]", status: "completed" }] },
      result: { content: "Todos updated" },
    };
    await todoAfter(ev);
    await dispose();
    assert.equal(fetchCalls, 2, `expected narrow + widened session fetch (2), got ${fetchCalls}`);
    assert.ok(String(ev.result.content).includes("complete (all gate lines met)"), `got: ${ev.result.content}`);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = origKey;
  }
});

test("work-state: bulk todowrite claims audit item #2 instead of skipping via ASK_MIN_GAP_MS (advisory)", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_DECISION_API_KEY;
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let fetchCalls = 0;
  const auditedOwners = [];
  globalThis.fetch = async (_url, init) => {
    fetchCalls++;
    const body = JSON.parse(init.body);
    const isSecond = String(body.input).includes("Second unverified task");
    auditedOwners.push(isSecond ? "second" : "first");
    const answers = Object.fromEntries(
      Object.keys(body.questions).map((k) => [k, { noul: isSecond ? 0.05 : 0.95 }]),
    );
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  try {
    const store = new Map();
    const hooks = { session: {}, tool: [] };
    const mockCtx = {
      storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
      skill: { list: async () => ({ data: [] }) },
      session: {
        hook: async (name, fn) => { hooks.session[name] = fn; return { dispose() {} }; },
        context: async () => [
          {
            time: { created: Date.now() },
            content: [
              {
                type: "tool",
                name: "read",
                time: { completed: Date.now() },
                state: { status: "completed", input: { path: "first.txt" }, content: [{ type: "text", text: "ok" }] },
              },
            ],
          },
        ],
        get: async () => ({}),
      },
      tool: { hook: async (name, fn) => { hooks.tool.push({ name, fn }); return { dispose() {} }; } },
    };
    const dispose = await wsPlugin.setup(mockCtx);
    const todoAfter = hooks.tool.filter((h) => h.name === "execute.after")[1].fn;
    const ev = {
      tool: "todowrite",
      sessionID: "ses_bulk_claims",
      status: "completed",
      input: {
        todos: [
          { content: "First verified task. Position: done [skills: none]", status: "completed" },
          { content: "Second unverified task. Position: pending [skills: none]", status: "completed" },
        ],
      },
      result: { content: "Todos updated" },
    };
    await todoAfter(ev);
    await dispose();
    assert.ok(fetchCalls >= 2, `expected >= 2 fetch calls for 2 claimed items, got ${fetchCalls}`);
    assert.ok(auditedOwners.includes("first") && auditedOwners.includes("second"), `judge must audit both claims, got ${JSON.stringify(auditedOwners)}`);
    const saved = store.get("ws/ses_bulk_claims");
    assert.equal(saved.items[0].status, "completed");
    assert.equal(saved.items[1].status, "completed", "advisory judge cannot block the deterministic pass");
    const advisoryUnmet = saved.items[1].checks.filter((check) => !ws.isBlockingCheck(check) && check.state === "unmet");
    assert.ok(advisoryUnmet.length >= 1, "second item's low judge score is recorded as advisory unmet");
    assert.ok(String(ev.result.content).includes("complete (deterministic gate met; advisory unmet:"), `advisory note should name the unmet line, got: ${ev.result.content}`);
    assert.ok(!String(ev.result.content).includes("NOT complete"));
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = origKey;
  }
});

test("work-state: markLoaded handles skill input.name and execute calls record events without mutating result", async () => {
  const store = new Map();
  const hooks = { session: {}, tool: [] };
  const mockCtx = {
    storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
    skill: { list: async () => ({ data: [] }) },
    session: {
      hook: async (name, fn) => { hooks.session[name] = fn; return { dispose() {} }; },
      context: async () => [],
      get: async () => ({}),
    },
    tool: { hook: async (name, fn) => { hooks.tool.push({ name, fn }); return { dispose() {} }; } },
  };
  const dispose = await wsPlugin.setup(mockCtx);
  const [toolAfter, todoAfter] = hooks.tool.filter((h) => h.name === "execute.after").map((h) => h.fn);
  await todoAfter({
    tool: "todowrite",
    sessionID: "ses_exec_skill",
    status: "completed",
    input: { todos: [{ content: "Inspect page [skills: ui-test]", status: "in_progress" }] },
    result: { content: "ok" },
  });
  await toolAfter({
    tool: "skill",
    sessionID: "ses_exec_skill",
    status: "completed",
    input: { name: "ui-test" },
    result: { content: "loaded" },
  });
  const savedAfterSkill = store.get("ws/ses_exec_skill");
  assert.ok(savedAfterSkill.loadedSkills?.includes("ui-test"), "markLoaded should accept input.name");
  const loadCheck = savedAfterSkill.items[0].checks.find((c) => c.id === "ui-test:load");
  assert.equal(loadCheck?.state, "met", "ui-test:load should turn met immediately on skill { name }");

  const execEv = {
    tool: "execute",
    sessionID: "ses_exec_skill",
    status: "completed",
    input: { code: "await tabs()" },
    result: { content: '{"tabs":1}' },
  };
  await toolAfter(execEv);
  assert.equal(execEv.result.content, '{"tabs":1}', "execute result must NOT receive footer");
  // Wait for any state mutation; events are in-memory on state, check via second toolAfter or persisted events
  await todoAfter({
    tool: "todowrite",
    sessionID: "ses_exec_skill",
    status: "completed",
    input: { todos: [{ content: "Inspect page [skills: ui-test]", status: "in_progress" }] },
    result: { content: "ok" },
  });
  const savedAfterExec = store.get("ws/ses_exec_skill");
  assert.ok(savedAfterExec.events.some((e) => e.tool === "execute"), "execute call must be recorded in state.events");
  await dispose();
});

test("work-state: context hook skips array-content <work-state> messages and extracts plain lastUser", async () => {
  const store = new Map();
  let ctxHook;
  const mockCtx = {
    storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
    skill: { list: async () => ({ data: [] }) },
    session: {
      hook: async (name, fn) => { if (name === "context") ctxHook = fn; return { dispose() {} }; },
      context: async () => [],
      get: async () => ({}),
    },
    tool: { hook: async () => ({ dispose() {} }) },
  };
  const dispose = await wsPlugin.setup(mockCtx);
  const ev = {
    sessionID: "ses_arr_ws",
    messages: [
      { id: "u1", role: "user", content: [{ type: "text", text: "Real user prompt" }] },
      { role: "assistant", content: [{ type: "text", text: "Working..." }] },
      { role: "user", content: [{ type: "text", text: "<work-state>\nBootstrap reminder\n</work-state>" }] },
    ],
  };
  await ctxHook(ev);
  const saved = store.get("ws/ses_arr_ws");
  assert.equal(saved.lastUser, "Real user prompt", `lastUser should ignore array <work-state> and extract plain text, got: ${saved?.lastUser}`);
  await dispose();
});

test("work-state: mergeTodos re-adding same skill tag after temporary drop does not reset gateKey/auditedAt", () => {
  const st = {
    items: [
      {
        text: "Audit module layout without tag",
        status: "in_progress",
        skills: ["testing"],
        checks: [{ id: "testing:load", state: "met" }],
        gateKey: "abc123",
        auditedAt: 99999,
        createdAt: 100,
      },
    ],
    done: [],
  };
  ws.mergeTodos(st, [{ content: "Audit module layout without tag [skills: testing]", status: "in_progress" }]);
  assert.equal(st.items[0].gateKey, "abc123");
  assert.equal(st.items[0].auditedAt, 99999);
});

let wsSessionSeq = 0;
async function createWorkStateHarness({ skills = [] } = {}) {
  const store = new Map();
  const hooks = { session: {}, tool: [] };
  const mockCtx = {
    storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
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
  const dispose = await wsPlugin.setup(mockCtx);
  const afters = hooks.tool.filter((h) => h.name === "execute.after").map((h) => h.fn);
  const before = hooks.tool.find((h) => h.name === "execute.before")?.fn;
  return {
    store,
    hooks,
    dispose,
    todoBefore: before,
    toolAfter: afters[0],
    todoAfter: afters[1],
    idleHook: hooks.session["experimental.idle"],
    sessionID: `ses_ws_${Date.now()}_${++wsSessionSeq}`,
  };
}

async function writeTodos(todoAfter, sessionID, todos, resultText = "Todos updated") {
  const event = {
    tool: "todowrite",
    sessionID,
    status: "completed",
    input: { todos },
    result: { content: resultText },
  };
  await todoAfter(event);
  return event;
}

async function recordToolCall(h, tool, input, { status = "completed", out = "ok" } = {}) {
  const event = {
    tool,
    sessionID: h.sessionID,
    status,
    input,
    result: { content: out },
    ...(status === "error" ? { error: { message: out } } : {}),
  };
  await h.toolAfter(event);
  return event;
}

async function withNoNetworkJudge(fn) {
  const saved = {
    SHAN_JUDGE: process.env.SHAN_JUDGE,
    SHAN_VERIFY_PATTERN: process.env.SHAN_VERIFY_PATTERN,
    GEMINI_DECISION_API_KEY: process.env.GEMINI_DECISION_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
  };
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  process.env.SHAN_JUDGE = "off";
  delete process.env.GEMINI_DECISION_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("key-free gate must not call fetch");
  };
  try {
    return await fn(() => fetchCalls);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("work-state deterministic key-free gate blocks an edit claim until a passing verification runs", async () => {
  await withNoNetworkJudge(async (fetchCalls) => {
    const h = await createWorkStateHarness();
    try {
      const text = "Fix calculator subtraction [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);
      await recordToolCall(h, "write", { filePath: "src/calc.js", content: "export const subtract = (a, b) => a - b" });

      const blocked = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.match(blocked.result.content, /NOT complete/, `edit without verification must be blocked, got: ${blocked.result.content}`);
      assert.match(blocked.result.content, /run a passing verification after the last edit/i);
      const savedBlocked = h.store.get("ws/" + h.sessionID);
      assert.equal(savedBlocked.items[0].status, "in_progress", "blocked item stays in_progress");
      assert.equal(
        savedBlocked.items[0].checks.find((check) => check.id === "ledger:verify")?.state,
        "unmet",
        "ledger:verify must be deterministically unmet",
      );
      assert.equal(fetchCalls(), 0, "deterministic gate must not call fetch");

      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# tests 3\n# pass 3\n# fail 0" });
      const accepted = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `passing verification should accept claim, got: ${accepted.result.content}`);
      assert.match(accepted.result.content, /complete/i);
      const savedAccepted = h.store.get("ws/" + h.sessionID);
      assert.equal(savedAccepted.items[0].status, "completed");
      assert.equal(savedAccepted.items[0].checks.find((check) => check.id === "ledger:verify")?.state, "met");
      assert.equal(fetchCalls(), 0, "key-free verification path must not call fetch");
    } finally {
      await h.dispose();
    }
  });
});

test("work-state deterministic key-free gate rejects stale and failed verification", async () => {
  await withNoNetworkJudge(async () => {
    const h = await createWorkStateHarness();
    try {
      const text = "Fix calculator subtraction [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);

      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# pass 3\n# fail 0" });
      await recordToolCall(h, "edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      const stale = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.match(stale.result.content, /NOT complete/, "verification before the last edit is stale");

      await recordToolCall(h, "shell", { command: "npm test" }, { out: "not ok 2 - subtract\n# tests 3\n# pass 2\n# fail 1" });
      const failed = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.match(failed.result.content, /NOT complete/, "failed verification must keep the claim blocked");
      assert.match(failed.result.content, /failing verification/i);
      assert.equal(
        h.store.get("ws/" + h.sessionID).items[0].checks.find((check) => check.id === "ledger:verify")?.state,
        "unmet",
      );

      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# pass 3\n# fail 0" });
      const accepted = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `rerun passing verification should accept, got: ${accepted.result.content}`);
    } finally {
      await h.dispose();
    }
  });
});

test("work-state deterministic key-free gate ignores docs/images/lockfiles and catches shell source edits", async () => {
  await withNoNetworkJudge(async () => {
    const docsHarness = await createWorkStateHarness();
    try {
      const text = "Document the change [skills: none]";
      await writeTodos(docsHarness.todoAfter, docsHarness.sessionID, [{ content: text, status: "in_progress" }]);
      await recordToolCall(docsHarness, "write", { filePath: "README.md", content: "# docs" });
      await recordToolCall(docsHarness, "write", { filePath: "assets/diagram.png", content: "binary" });
      await recordToolCall(docsHarness, "write", { filePath: "package-lock.json", content: "{}" });
      await recordToolCall(docsHarness, "shell", { command: "node probe.mjs *> probe.log" }, { out: "ok" });
      await recordToolCall(docsHarness, "shell", { command: "node -e 'console.log([1,2].map(x=>x+1))'" }, { out: "[ 2, 3 ]" });
      await recordToolCall(docsHarness, "write", { filePath: ".temp/scratch-probe.mjs", content: "console.log(1)" });
      await recordToolCall(docsHarness, "write", { filePath: ".visual-ratchet/r128/capture-overview.mjs", content: "console.log(2)" });
      await recordToolCall(docsHarness, "write", { filePath: ".scratch/check.mjs", content: "console.log(3)" });
      const accepted = await writeTodos(docsHarness.todoAfter, docsHarness.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `docs/images/lockfiles/logs/temp/ratchet-probes need no verification, got: ${accepted.result.content}`);
    } finally {
      await docsHarness.dispose();
    }

    const shellHarness = await createWorkStateHarness();
    try {
      const text = "Patch app via shell [skills: none]";
      await writeTodos(shellHarness.todoAfter, shellHarness.sessionID, [{ content: text, status: "in_progress" }]);
      await recordToolCall(shellHarness, "shell", { command: 'echo "export const x = 1" > src/app.js' });
      const blocked = await writeTodos(shellHarness.todoAfter, shellHarness.sessionID, [{ content: text, status: "completed" }]);
      assert.match(blocked.result.content, /NOT complete/, "shell redirect source edit must require verification");

      await recordToolCall(shellHarness, "shell", { command: "echo done > README.md" });
      await recordToolCall(shellHarness, "shell", { command: "node --test" }, { out: "# tests 2\n# pass 2\n# fail 0" });
      const accepted = await writeTodos(shellHarness.todoAfter, shellHarness.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `shell edit followed by passing node --test should accept, got: ${accepted.result.content}`);
    } finally {
      await shellHarness.dispose();
    }
  });
});

test("work-state deterministic key-free gate blocks missing skill annotation and unloaded bound skill", async () => {
  await withNoNetworkJudge(async () => {
    const noTag = await createWorkStateHarness();
    try {
      const text = "Fix the layout";
      await writeTodos(noTag.todoAfter, noTag.sessionID, [{ content: text, status: "in_progress" }]);
      const blocked = await writeTodos(noTag.todoAfter, noTag.sessionID, [{ content: text, status: "completed" }]);
      assert.match(blocked.result.content, /NOT complete/);
      assert.match(blocked.result.content, /record \[skills:/i);
      const saved = noTag.store.get("ws/" + noTag.sessionID);
      assert.equal(saved.items[0].checks.find((check) => check.id === "skills:decide")?.state, "unmet");
    } finally {
      await noTag.dispose();
    }

    const skillId = `gate-test-skill-${Date.now()}`;
    const bound = await createWorkStateHarness({
      skills: [{ id: skillId, name: skillId, content: `\n# ${skillId}\n` }],
    });
    try {
      const text = `Apply ${skillId} [skills: ${skillId}]`;
      await writeTodos(bound.todoAfter, bound.sessionID, [{ content: text, status: "in_progress" }]);
      const blocked = await writeTodos(bound.todoAfter, bound.sessionID, [{ content: text, status: "completed" }]);
      assert.match(blocked.result.content, /NOT complete/);
      assert.match(blocked.result.content, new RegExp(`load ${skillId}`, "i"));
      assert.equal(
        bound.store.get("ws/" + bound.sessionID).items[0].checks.find((check) => check.id === `${skillId}:load`)?.state,
        "unmet",
      );

      await recordToolCall(bound, "skill", { name: skillId });
      const accepted = await writeTodos(bound.todoAfter, bound.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `loading bound skill should unblock, got: ${accepted.result.content}`);
    } finally {
      await bound.dispose();
    }
  });
});

test("work-state optional Gemini judge is advisory and cannot block a deterministic pass", async () => {
  const savedJudge = process.env.SHAN_JUDGE;
  const savedKey = process.env.GEMINI_DECISION_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.SHAN_JUDGE = "on";
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let fetchCalls = 0;
  globalThis.fetch = async (_url, init) => {
    fetchCalls++;
    const body = JSON.parse(init.body);
    const answers = Object.fromEntries(Object.keys(body.questions).map((key) => [key, { noul: 0.05 }]));
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  const h = await createWorkStateHarness();
  try {
    const text = "Adopt direct subtraction and reject string parsing [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);
    await recordToolCall(h, "read", { filePath: "src/calc.js" }, { out: "export function subtract(a, b) { return a - b }" });
    const claim = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
    assert.ok(fetchCalls >= 1, "judge should run when a key is configured");
    assert.ok(!/NOT complete/.test(claim.result.content), `advisory judge must not block, got: ${claim.result.content}`);
    const saved = h.store.get("ws/" + h.sessionID);
    assert.equal(saved.items[0].status, "completed");
    const advisory = saved.items[0].checks.filter((check) => !ws.isBlockingCheck(check));
    assert.ok(advisory.some((check) => check.state === "unmet"), "judge verdict is still recorded as an advisory state");
    assert.ok(saved.items[0].checks.every((check) => !ws.isBlockingCheck(check) || check.state === "met"));
  } finally {
    await h.dispose();
    globalThis.fetch = originalFetch;
    if (savedJudge === undefined) delete process.env.SHAN_JUDGE;
    else process.env.SHAN_JUDGE = savedJudge;
    if (savedKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = savedKey;
  }
});

test("work-state SHAN_JUDGE=off disables the judge even when an API key is present", async () => {
  const savedJudge = process.env.SHAN_JUDGE;
  const savedKey = process.env.GEMINI_DECISION_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.SHAN_JUDGE = "off";
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error("judge disabled must not fetch");
  };
  const h = await createWorkStateHarness();
  try {
    const text = "Adopt direct subtraction [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);
    const claim = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
    assert.ok(!/NOT complete/.test(claim.result.content), `key-free deterministic path should accept, got: ${claim.result.content}`);
    assert.equal(fetchCalls, 0);
  } finally {
    await h.dispose();
    globalThis.fetch = originalFetch;
    if (savedJudge === undefined) delete process.env.SHAN_JUDGE;
    else process.env.SHAN_JUDGE = savedJudge;
    if (savedKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = savedKey;
  }
});

test("work-state idle hook refreshes the deterministic ledger key-free and never fetches", async () => {
  await withNoNetworkJudge(async (fetchCalls) => {
    const h = await createWorkStateHarness();
    try {
      const text = "Fix calculator subtraction [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "src/calc.js", oldString: "a + b", newString: "a - b" });
      await h.idleHook({ sessionID: h.sessionID, background: undefined });
      let saved = h.store.get("ws/" + h.sessionID);
      assert.equal(saved.items[0].status, "in_progress");
      assert.equal(saved.items[0].checks.find((check) => check.id === "ledger:verify")?.state, "unmet");
      assert.equal(fetchCalls(), 0, "idle audit must stay offline when the judge is off");

      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# tests 3\n# pass 3\n# fail 0" });
      await h.idleHook({ sessionID: h.sessionID, background: undefined });
      saved = h.store.get("ws/" + h.sessionID);
      assert.equal(saved.items[0].checks.find((check) => check.id === "ledger:verify")?.state, "met");
      assert.equal(fetchCalls(), 0);
    } finally {
      await h.dispose();
    }
  });
});

test("work-state SHAN_VERIFY_PATTERN overrides verification detection and quoted text does not count", async () => {
  await withNoNetworkJudge(async (fetchCalls) => {
    const savedPattern = process.env.SHAN_VERIFY_PATTERN;
    process.env.SHAN_VERIFY_PATTERN = "^mycheck\\b";
    const h = await createWorkStateHarness();
    try {
      const text = "Apply custom verification [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "in_progress" }]);
      await recordToolCall(h, "write", { filePath: "src/app.js", content: "export const x = 1" });
      await recordToolCall(h, "shell", { command: 'echo "mycheck" && git status' }, { out: "mycheck" });
      const stillBlocked = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.match(stillBlocked.result.content, /NOT complete/, "a quoted custom verification word inside echo is not a check run");

      await recordToolCall(h, "shell", { command: "mycheck" }, { out: "ok" });
      const accepted = await writeTodos(h.todoAfter, h.sessionID, [{ content: text, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `custom pattern pass should accept, got: ${accepted.result.content}`);
      assert.equal(fetchCalls(), 0);
    } finally {
      await h.dispose();
      if (savedPattern === undefined) delete process.env.SHAN_VERIFY_PATTERN;
      else process.env.SHAN_VERIFY_PATTERN = savedPattern;
    }
  });
});

test("work-state build-only verification flags runtime unverified while behavioral tests do not", async () => {
  await withNoNetworkJudge(async (fetchCalls) => {
    const h = await createWorkStateHarness();
    try {
      const item1 = "Adjust layout styles [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: item1, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "web/ui/src/index.css", oldString: "a", newString: "b" });
      await recordToolCall(h, "shell", { command: "npm run build" }, { out: "built in 1.2s" });
      const buildOnly = await writeTodos(h.todoAfter, h.sessionID, [{ content: item1, status: "completed" }]);
      assert.ok(!/NOT complete/.test(buildOnly.result.content), `build-only still passes floor, got: ${buildOnly.result.content}`);
      assert.match(buildOnly.result.content, /build\/lint only/i, `expected build/lint honesty tag, got: ${buildOnly.result.content}`);

      const item2 = "Fix calc math [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: item2, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "src/calc.js", oldString: "+", newString: "-" });
      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# tests 3\n# pass 3\n# fail 0" });
      const tested = await writeTodos(h.todoAfter, h.sessionID, [{ content: item2, status: "completed" }]);
      assert.ok(!/NOT complete/.test(tested.result.content));
      assert.ok(!/build\/lint only/i.test(tested.result.content), `behavioral test must not get build-only tag: ${tested.result.content}`);
      assert.equal(fetchCalls(), 0);
    } finally {
      await h.dispose();
    }
  });
});

test("work-state contradiction gate blocks blind re-patch and build-only after user says still broken, then accepts repro + behavioral check", async () => {
  await withNoNetworkJudge(async (fetchCalls) => {
    const h = await createWorkStateHarness();
    try {
      // Turn 1: initial bug report mentioning "still broken" must NOT arm contradiction before any prior fix/edit.
      const ctxHook = h.hooks.session.context;
      await ctxHook({
        sessionID: h.sessionID,
        messages: [{ id: "u1", role: "user", content: "The toggle animation is still broken in prod, please fix it" }],
      });
      const firstItem = "Fix toggle animation [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: firstItem, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "src/theme.tsx", oldString: "a", newString: "b" });
      await recordToolCall(h, "shell", { command: "npm run build" }, { out: "ok" });
      const firstDone = await writeTodos(h.todoAfter, h.sessionID, [{ content: firstItem, status: "completed" }]);
      assert.ok(!/NOT complete/.test(firstDone.result.content), "turn-1 bug report must not falsely arm post-fix contradiction");

      // Turn 2: user contradicts the prior fix -> arms repro:confirm.
      const ctxEvent2 = {
        sessionID: h.sessionID,
        messages: [
          { id: "u1", role: "user", content: "Fix toggle animation" },
          { id: "a1", role: "assistant", content: "Fixed and shipped." },
          { id: "u2", role: "user", content: "still running into the same error. nothing different" },
        ],
      };
      await ctxHook(ctxEvent2);
      const retryItem = "Re-diagnose toggle animation bug [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: retryItem, status: "in_progress" }]);

      // Blind edit + build-only right after contradiction -> MUST be blocked on repro:confirm.
      await recordToolCall(h, "edit", { filePath: "src/theme.tsx", oldString: "b", newString: "c" });
      await recordToolCall(h, "shell", { command: "npm run build" }, { out: "built ok" });
      const blockedBlind = await writeTodos(h.todoAfter, h.sessionID, [{ content: retryItem, status: "completed" }]);
      assert.match(blockedBlind.result.content, /NOT complete/, `blind re-patch with build-only must be blocked, got: ${blockedBlind.result.content}`);
      const savedMid = h.store.get("ws/" + h.sessionID);
      assert.equal(savedMid.items.find((i) => i.text === retryItem)?.checks.find((c) => c.id === "repro:confirm")?.state, "unmet");

      // Now do a real repro/investigation step BEFORE a new edit, then verify with a behavioral test.
      await recordToolCall(h, "websearch", { query: "startViewTransition clip-path mobile address bar" }, { out: "Chromium 544452046" });
      await recordToolCall(h, "edit", { filePath: "src/theme.tsx", oldString: "c", newString: "d" });
      // Build-only is STILL not enough for repro:confirm.
      await recordToolCall(h, "shell", { command: "npm run build" }, { out: "built ok" });
      const stillBlockedBuild = await writeTodos(h.todoAfter, h.sessionID, [{ content: retryItem, status: "completed" }]);
      assert.match(stillBlockedBuild.result.content, /NOT complete/, "build-only must not clear repro:confirm");

      // Behavioral verification (test or browser probe) clears repro:confirm.
      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# tests 4\n# pass 4\n# fail 0" });
      const accepted = await writeTodos(h.todoAfter, h.sessionID, [{ content: retryItem, status: "completed" }]);
      assert.ok(!/NOT complete/.test(accepted.result.content), `repro + behavioral test must accept, got: ${accepted.result.content}`);

      // Next unrelated item should not inherit cleared contradiction.
      const nextItem = "Update CSS spacing [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: nextItem, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "src/index.css", oldString: "8px", newString: "6px" });
      await recordToolCall(h, "shell", { command: "npm run build" }, { out: "ok" });
      const nextDone = await writeTodos(h.todoAfter, h.sessionID, [{ content: nextItem, status: "completed" }]);
      assert.ok(!/NOT complete/.test(nextDone.result.content), "cleared contradiction must not leak to later items");
      assert.equal(fetchCalls(), 0);
    } finally {
      await h.dispose();
    }
  });
});

test("work-state repeated-edit hint surfaces after 3 unverified edits and clears after passing verification or git commit", async () => {
  await withNoNetworkJudge(async () => {
    const h = await createWorkStateHarness();
    try {
      const item = "Debug parser edge case [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: item, status: "in_progress" }]);
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "1", newString: "2" });
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "2", newString: "3" });
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "3", newString: "4" });
      const ctxEvent = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "fix parser" }] };
      await h.hooks.session.context(ctxEvent);
      const injected = ctxEvent.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.match(injected, /repeated edits to src\/parser\.js/i, `expected repeated-edit hint in context, got: ${injected}`);

      // Passing verification clears the stale repeated-edit warning
      await recordToolCall(h, "shell", { command: "npm test" }, { out: "# pass 3\n# fail 0" });
      const ctxAfterPass = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "fix parser" }] };
      await h.hooks.session.context(ctxAfterPass);
      const injectedAfterPass = ctxAfterPass.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.doesNotMatch(injectedAfterPass, /repeated edits to src\/parser\.js/i, `passing verification must clear repeated-edit hint, got: ${injectedAfterPass}`);

      // Another 3 edits then a passing git commit also clears repeated-edit thrashing
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "4", newString: "5" });
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "5", newString: "6" });
      await recordToolCall(h, "edit", { filePath: "src/parser.js", oldString: "6", newString: "7" });
      await recordToolCall(h, "shell", { command: 'git commit -m "Fix parser"' }, { out: "[main abc1234] Fix parser" });
      const ctxAfterCommit = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "fix parser" }] };
      await h.hooks.session.context(ctxAfterCommit);
      const injectedAfterCommit = ctxAfterCommit.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.doesNotMatch(injectedAfterCommit, /repeated edits to src\/parser\.js/i, `passing git commit must clear repeated-edit hint, got: ${injectedAfterCommit}`);
    } finally {
      await h.dispose();
    }
  });
});

test("work-state hybrid decision model detects indirect contradiction and verifies ad-hoc repro scripts when key is present", async () => {
  const savedJudge = process.env.SHAN_JUDGE;
  const savedKey = process.env.GEMINI_DECISION_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.SHAN_JUDGE = "on";
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  const askedQuestions = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const keys = Object.keys(body.questions ?? {});
    askedQuestions.push(keys);
    const answers = {};
    for (const k of keys) {
      if (k === "contradiction") answers[k] = { noul: 0.92 };
      else if (k === "behavioral_verify") answers[k] = { noul: 0.88 };
      else answers[k] = { noul: 0.9 };
    }
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  const h = await createWorkStateHarness();
  try {
    // Prior completed fix
    const first = "Fix theme reveal [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: first, status: "in_progress" }]);
    await recordToolCall(h, "edit", { filePath: "src/theme.tsx", oldString: "a", newString: "b" });
    await recordToolCall(h, "shell", { command: "npm test" }, { out: "# pass 1\n# fail 0" });
    await writeTodos(h.todoAfter, h.sessionID, [{ content: first, status: "completed" }]);

    // Indirect user contradiction (does NOT match CONTRADICTION_RE) -> hybrid decision model arms repro:confirm
    await h.hooks.session.context({
      sessionID: h.sessionID,
      messages: [
        { id: "u1", role: "user", content: "Fix theme reveal" },
        { id: "a1", role: "assistant", content: "Fixed." },
        { id: "u2", role: "user", content: "nope, try again" },
      ],
    });
    assert.ok(askedQuestions.some((keys) => keys.includes("contradiction")), "expected decision model contradiction check on indirect reply");

    const retry = "Re-investigate theme reveal [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: retry, status: "in_progress" }]);

    // Pre-edit probe + edit + build-only MUST stay blocked (build-only never cleared by judge)
    await recordToolCall(h, "shell", { command: "node repro.mjs" }, { out: "repro FAILED: bottom band clipped" });
    await recordToolCall(h, "edit", { filePath: "src/theme.tsx", oldString: "b", newString: "c" });
    await recordToolCall(h, "shell", { command: "npm run build" }, { out: "built ok" });
    const blockedBuild = await writeTodos(h.todoAfter, h.sessionID, [{ content: retry, status: "completed" }]);
    assert.match(blockedBuild.result.content, /NOT complete/, "build-only must stay blocked under repro:confirm even with judge on");

    // Ad-hoc behavioral repro script after edit -> hybrid decision model confirms behavioral verification and accepts
    await recordToolCall(h, "shell", { command: "node repro.mjs" }, { out: "repro PASSED: full height covered" });
    const accepted = await writeTodos(h.todoAfter, h.sessionID, [{ content: retry, status: "completed" }]);
    assert.ok(askedQuestions.some((keys) => keys.includes("behavioral_verify")), "expected decision model check for ad-hoc post-edit probe");
    assert.ok(!/NOT complete/.test(accepted.result.content), `ad-hoc repro script verified by decision model should accept, got: ${accepted.result.content}`);
  } finally {
    await h.dispose();
    globalThis.fetch = originalFetch;
    if (savedJudge === undefined) delete process.env.SHAN_JUDGE;
    else process.env.SHAN_JUDGE = savedJudge;
    if (savedKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = savedKey;
  }
});

test("work-state decision efficiency: skips redundant recheck when window adds no events, skips idle fetch, and skips obvious non-contradictions", async () => {
  const savedJudge = process.env.SHAN_JUDGE;
  const savedKey = process.env.GEMINI_DECISION_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.SHAN_JUDGE = "on";
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let fetchCalls = 0;
  const asked = [];
  globalThis.fetch = async (_url, init) => {
    fetchCalls++;
    const body = JSON.parse(init.body);
    asked.push(Object.keys(body.questions ?? {}));
    const answers = Object.fromEntries(Object.keys(body.questions ?? {}).map((k) => [k, { noul: 0.1 }]));
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
  const h = await createWorkStateHarness();
  try {
    const item = "Check file contents [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: item, status: "in_progress" }]);
    await recordToolCall(h, "read", { filePath: "src/a.js" }, { out: "const a = 1;" });

    // Claim with failing advisory scores and ZERO pre-creation events -> must NOT make a 2nd identical recheck fetch
    await writeTodos(h.todoAfter, h.sessionID, [{ content: item, status: "completed" }]);
    assert.equal(fetchCalls, 1, `widening window with zero new events must not fire a 2nd fetch, got ${fetchCalls}`);

    // Idle hook must NOT call the decision API (avoid colliding with follow-through at idle)
    const item2 = "Open item during idle [skills: none]";
    await writeTodos(h.todoAfter, h.sessionID, [{ content: item2, status: "in_progress" }]);
    await recordToolCall(h, "read", { filePath: "src/b.js" }, { out: "const b = 2;" });
    const beforeIdle = fetchCalls;
    await h.idleHook({ sessionID: h.sessionID, background: undefined });
    assert.equal(fetchCalls, beforeIdle, "idle hook must refresh deterministic ledger only and not hit Decisions API");

    // Obvious approvals/continuations after prior work must NOT call classifyContradiction
    const beforeMsgs = fetchCalls;
    await h.hooks.session.context({
      sessionID: h.sessionID,
      messages: [
        { id: "u1", role: "user", content: "Check file" },
        { id: "a1", role: "assistant", content: "Done." },
        { id: "u2", role: "user", content: "thanks, commit and push" },
      ],
    });
    await h.hooks.session.context({
      sessionID: h.sessionID,
      messages: [
        { id: "u2", role: "user", content: "thanks, commit and push" },
        { id: "a2", role: "assistant", content: "Committed." },
        { id: "u3", role: "user", content: "ok continue" },
      ],
    });
    assert.equal(fetchCalls, beforeMsgs, `obvious approvals must not spend contradiction API calls, asked=${JSON.stringify(asked)}`);
  } finally {
    await h.dispose();
    globalThis.fetch = originalFetch;
    if (savedJudge === undefined) delete process.env.SHAN_JUDGE;
    else process.env.SHAN_JUDGE = savedJudge;
    if (savedKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = savedKey;
  }
});

test("work-state skips todowrite bootstrap on child subagent sessions (parentID) and treats subagent delegation as a probe", async () => {
  await withNoNetworkJudge(async () => {
    const store = new Map();
    const hooks = { session: {}, tool: [] };
    let sessionGetCalls = 0;
    const mockCtx = {
      storage: { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) },
      skill: { list: async () => ({ data: [] }) },
      session: {
        hook: async (name, fn) => { hooks.session[name] = fn; return { dispose() {} }; },
        context: async () => [],
        get: async () => {
          sessionGetCalls++;
          return { parentID: "ses_parent_root" };
        },
      },
      tool: { hook: async (name, fn) => { hooks.tool.push({ name, fn }); return { dispose() {} }; } },
    };
    const dispose = await wsPlugin.setup(mockCtx);
    try {
      const ctxHook = hooks.session.context;
      const ev1 = {
        sessionID: "ses_child_subagent",
        messages: [
          { id: "u1", role: "user", content: "Search all call sites of foo()" },
          { id: "a1", role: "assistant", content: "Searching..." },
        ],
      };
      await ctxHook(ev1);
      assert.equal(ev1.messages.length, 2, "child subagent session must not receive <work-state> todowrite bootstrap");
      const ev2 = {
        sessionID: "ses_child_subagent",
        messages: [...ev1.messages, { id: "a2", role: "assistant", content: "Done" }],
      };
      await ctxHook(ev2);
      assert.equal(ev2.messages.length, 3);
      assert.equal(sessionGetCalls, 1, `child session check must be cached per session, got ${sessionGetCalls} calls`);
      assert.equal(ws.isProbeEvent({ tool: "subagent", input: { agent: "verifier" } }), true, "subagent tool must count as investigative probe");
      assert.equal(ws.isProbeEvent({ tool: "task", input: { subagent_type: "explore" } }), true, "task tool must count as investigative probe");
    } finally {
      await dispose();
    }
  });
});

test("work-state injects a context-budget subagent hint after 6 read/search calls with 0 subagents and clears it once a subagent runs", async () => {
  await withNoNetworkJudge(async () => {
    const h = await createWorkStateHarness();
    try {
      const item = "Audit multi-module repo [skills: none]";
      await writeTodos(h.todoAfter, h.sessionID, [{ content: item, status: "in_progress" }]);
      for (let i = 1; i <= 5; i++) {
        await recordToolCall(h, "read", { filePath: `src/mod${i}.js` }, { out: `// mod ${i}` });
      }
      const ctx5 = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "audit repo" }] };
      await h.hooks.session.context(ctx5);
      const msg5 = ctx5.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.ok(!/Context budget/i.test(msg5), `5 reads must not trigger subagent nudge yet, got: ${msg5}`);

      await recordToolCall(h, "grep", { pattern: "TODO" }, { out: "src/mod6.js:1" });
      const ctx6 = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "audit repo" }] };
      await h.hooks.session.context(ctx6);
      const msg6 = ctx6.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.match(msg6, /Context budget/i, `6th read/search with 0 subagents must trigger subagent hint, got: ${msg6}`);
      assert.match(msg6, /subagent/i);

      // Once a subagent runs, the hint must clear immediately
      await recordToolCall(h, "subagent", { agent: "explore", description: "Scan remaining modules", prompt: "List exports" }, { out: "digest" });
      const ctx7 = { sessionID: h.sessionID, messages: [{ id: "u1", role: "user", content: "audit repo" }] };
      await h.hooks.session.context(ctx7);
      const msg7 = ctx7.messages.at(-1)?.content?.[0]?.text ?? "";
      assert.ok(!/Context budget/i.test(msg7), `subagent call must clear context-budget hint, got: ${msg7}`);
    } finally {
      await h.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. follow-through.js tests
// ---------------------------------------------------------------------------

test("follow-through: nextStep parses markdown-fenced JSON", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_DECISION_API_KEY;
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ answers: { left_open: { noul: 0.9 }, can_advance: { noul: 0.9 }, user_blocked: { noul: 0.05 } } }),
  });
  try {
    let syntheticPayload = null;
    let idleHook;
    const mockCtx = {
      rpc: () => ({ get: async () => null }),
      session: {
        hook: async (name, fn) => { if (name === "experimental.idle") idleHook = fn; return { dispose() {} }; },
        context: async () => [
          { type: "user", id: "u1", text: "Fix all bugs and run tests" },
          { type: "assistant", id: "a1", finish: "stop", agent: "build", content: [{ type: "text", text: "I fixed one file; tests still need to run." }] },
        ],
        get: async () => ({ agent: "build", parentID: null }),
        generate: async () => ({ text: '```json\n{"action":"continue","next_step":"Run npm test to verify the fix"}\n```' }),
        synthetic: async (p) => { syntheticPayload = p; },
      },
    };
    const dispose = await ftPlugin.setup(mockCtx);
    await idleHook({ sessionID: "ses_ft_fence", background: undefined });
    await dispose();
    assert.ok(syntheticPayload && syntheticPayload.text.includes("Run npm test"), `expected continuation on fenced JSON, got: ${JSON.stringify(syntheticPayload)}`);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = origKey;
  }
});

test("follow-through: continues after compaction removed the user message from the active context", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_DECISION_API_KEY;
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let sentBody = "";
  globalThis.fetch = async (_url, init) => {
    sentBody = init.body;
    return {
      ok: true,
      status: 200,
      json: async () => ({ answers: { left_open: { noul: 0.9 }, can_advance: { noul: 0.9 }, user_blocked: { noul: 0.05 } } }),
    };
  };
  try {
    let syntheticPayload = null;
    let idleHook;
    const mockCtx = {
      rpc: () => ({ get: async () => null }),
      session: {
        hook: async (name, fn) => { if (name === "experimental.idle") idleHook = fn; return { dispose() {} }; },
        context: async () => [
          {
            type: "compaction",
            id: "c1",
            summary: "## Objective\n- The user asked to fix all bugs and run the tests.",
          },
          {
            type: "assistant",
            id: "a2",
            finish: "stop",
            agent: "build",
            content: [
              { type: "text", text: "Fixed one file; tests still need to run." },
              { type: "tool", name: "edit", state: { status: "completed" } },
            ],
          },
        ],
        get: async () => ({ agent: "build", parentID: null }),
        generate: async () => ({ text: '{"action":"continue","next_step":"Run npm test to verify the fix"}' }),
        synthetic: async (p) => { syntheticPayload = p; },
      },
    };
    const dispose = await ftPlugin.setup(mockCtx);
    await idleHook({ sessionID: "ses_ft_compacted", background: undefined });
    await dispose();
    assert.ok(String(sentBody).includes("fix all bugs and run the tests"), "decision input must use the compaction summary as the request anchor");
    assert.ok(syntheticPayload && syntheticPayload.text.includes("Run npm test"), `expected continuation after compaction, got: ${JSON.stringify(syntheticPayload)}`);
    assert.equal(syntheticPayload.metadata.userMessageID, "c1", "synthetic continuation must carry a stable turn anchor for dedupe");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = origKey;
  }
});

test("follow-through: compacted epoch that already holds a follow-through synthetic is left alone", async () => {
  let fetchCalls = 0;
  let syntheticPayload = null;
  let idleHook;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls++;
    return { ok: true, status: 200, json: async () => ({ answers: {} }) };
  };
  try {
    const mockCtx = {
      rpc: () => ({ get: async () => null }),
      session: {
        hook: async (name, fn) => { if (name === "experimental.idle") idleHook = fn; return { dispose() {} }; },
        context: async () => [
          { type: "compaction", id: "c1", summary: "## Objective\n- The user asked to fix all bugs." },
          {
            type: "synthetic",
            id: "s1",
            metadata: { source: "user.follow-through", userMessageID: "c1" },
            text: "Review the latest user request again.",
          },
          { type: "assistant", id: "a2", finish: "stop", agent: "build", content: [{ type: "text", text: "Done." }] },
        ],
        get: async () => ({ agent: "build", parentID: null }),
        generate: async () => ({ text: '{"action":"continue","next_step":"Run npm test"}' }),
        synthetic: async (p) => { syntheticPayload = p; },
      },
    };
    const dispose = await ftPlugin.setup(mockCtx);
    await idleHook({ sessionID: "ses_ft_compacted_done", background: undefined });
    await dispose();
    assert.equal(fetchCalls, 0, "an epoch that already received a synthetic must not call the decision API again");
    assert.equal(syntheticPayload, null, "an epoch that already received a synthetic must not inject again");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("follow-through: shouldContinue redacts secrets and returns immediately if signal already aborted on 429", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_DECISION_API_KEY;
  process.env.GEMINI_DECISION_API_KEY = "test-fake-key";
  let sentBody = "";
  const ac = new AbortController();
  globalThis.fetch = async (_url, init) => {
    sentBody = init.body;
    ac.abort();
    return { ok: false, status: 429, json: async () => ({}) };
  };
  try {
    const start = Date.now();
    const res = await shouldContinue(
      { text: "Use token vcp_1234567890abcdef1234 and Bearer secretTokenValue12345" },
      { content: [{ type: "text", text: "password=superSecretPass123" }] },
      [],
      ac.signal,
      "ses_ft_abort",
    );
    const elapsed = Date.now() - start;
    assert.equal(res, null);
    assert.ok(elapsed < 1000, `429 sleep should abort immediately when signal is aborted, took ${elapsed}ms`);
    assert.ok(!sentBody.includes("vcp_1234567890"), "user vcp token must be redacted");
    assert.ok(!sentBody.includes("secretTokenValue12345"), "Bearer token must be redacted");
    assert.ok(!sentBody.includes("superSecretPass123"), "password must be redacted");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISION_API_KEY;
    else process.env.GEMINI_DECISION_API_KEY = origKey;
  }
});

// ---------------------------------------------------------------------------
// 3. skill-router/index.js & temporal-context.js tests
// ---------------------------------------------------------------------------

test("skill-router: returns dispose callback and ignores 1-message drop as false compaction", async () => {
  let disposed = false;
  let ctxHook;
  const mockCtx = {
    session: {
      hook: async (_name, fn) => {
        ctxHook = fn;
        return { dispose() { disposed = true; } };
      },
    },
  };
  const dispose = await srPlugin.setup(mockCtx);
  assert.equal(typeof dispose, "function", "skill-router setup must return a dispose function");

  const ev1 = {
    sessionID: "ses_sr_1drop",
    system: [],
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "tool-call", name: "skill", input: { id: "testing" } }] },
      { role: "user", content: "continue" },
      { role: "assistant", content: "working" },
      { role: "user", content: "<work-state>temp</work-state>" },
    ],
  };
  ctxHook(ev1);
  // 1-message drop (5 -> 4) must NOT trigger compaction
  const ev2 = {
    sessionID: "ses_sr_1drop",
    system: [],
    messages: ev1.messages.slice(0, 4),
  };
  ctxHook(ev2);
  assert.ok(!ev2.system.some((p) => p.text.includes("## After compaction")), "1-message drop must not trigger false compaction");

  // Real compaction drop (5 -> 1) MUST trigger compaction
  const ev3 = {
    sessionID: "ses_sr_1drop",
    system: [],
    messages: [{ role: "user", content: "compacted summary" }],
  };
  ctxHook(ev3);
  assert.ok(ev3.system.some((p) => p.text.includes("## After compaction") && p.text.includes("testing")), "real drop must trigger after-compaction");

  await dispose();
  assert.equal(disposed, true, "dispose must call hook.dispose()");
});

test("temporal-context & session-start: respect SHAN_TIMEZONE override instead of hardcoded timezone", async () => {
  const prevTz = process.env.SHAN_TIMEZONE;
  process.env.SHAN_TIMEZONE = "UTC";
  try {
    let ctxHook;
    const dispose = await tcPlugin.setup({
      session: { hook: async (_n, fn) => { ctxHook = fn; return { dispose() {} }; } },
    });
    const ev = { sessionID: "ses_tz", system: [] };
    await ctxHook(ev);
    await dispose();
    assert.ok(ev.system[0].text.includes("(UTC)"), `temporal-context should reflect timezone, got: ${ev.system[0].text}`);

    const r = runHook("session-start.mjs", { conversationId: "tz-test" }, { SHAN_TIMEZONE: "UTC" });
    assert.equal(r.status, 0);
    const parsed = JSON.parse(r.out);
    assert.ok(parsed.injectSteps[0].systemMessage.systemMessage.includes("(UTC)"));
  } finally {
    if (prevTz === undefined) delete process.env.SHAN_TIMEZONE;
    else process.env.SHAN_TIMEZONE = prevTz;
  }
});

// ---------------------------------------------------------------------------
// 4. Antigravity hooks tests (work-state-hook, follow-through-hook, hooks.json)
// ---------------------------------------------------------------------------

test("work-state-hook: parses JSON-stringified update_steps args, scopes skills to current turn, and deduplicates PreInvocation injections", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ws-hook-test-"));
  try {
    const txPath = join(tmp, "transcript.jsonl");
    const lines = [
      // Turn 1: loaded docs-writing (which has authored gate:)
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Write docs" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        content: "Reading skill",
        toolCalls: [{ name: "read_file", args: { Path: JSON.stringify(join(AGY_DIR, "skills", "docs-writing", "SKILL.md")) } }],
      }),
      // Turn 2: unrelated task with JSON-stringified update_steps args (real agy format)
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Fix a bug" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        content: "Updating steps",
        toolCalls: [
          {
            name: "update_steps",
            args: {
              steps: JSON.stringify([
                { status: "in_progress", title: "Fix bug without docs skill" },
                { status: "pending", title: "Verify fix" },
              ]),
            },
          },
        ],
      }),
      JSON.stringify({ type: "GENERIC", source: "MODEL", content: "Command exited with code 0.\nAll tests passed." }),
    ];
    writeFileSync(txPath, lines.join("\n") + "\n", "utf8");

    const r1 = runHook(
      "work-state-hook.mjs",
      { conversationId: "cid-json-steps", hookEventName: "PreInvocation", transcriptPath: txPath },
      { PLUGIN_DATA: tmp, GEMINI_DECISION_API_KEY: "" },
    );
    assert.equal(r1.status, 0);
    const st = JSON.parse(readFileSync(join(tmp, "work-state-cid-json-steps.json"), "utf8"));
    assert.equal(st.steps.length, 2, `should parse stringified steps from transcript, got: ${JSON.stringify(st.steps)}`);
    assert.equal(st.steps[0].title, "Fix bug without docs skill");
    assert.ok(
      !st.loadedSkills.includes("docs-writing"),
      `turn-1 docs-writing must not leak into turn 2 loadedSkills, got: ${JSON.stringify(st.loadedSkills)}`,
    );

    // Pre-seed cached unmet gate and verify PreInvocation injects ONCE, not twice in a row
    st.audited["Fix bug without docs skill"] = { at: Date.now(), unmet: ["missing proof"] };
    writeFileSync(join(tmp, "work-state-cid-json-steps.json"), JSON.stringify(st), "utf8");

    const p1 = runHook(
      "work-state-hook.mjs",
      { conversationId: "cid-json-steps", hookEventName: "PreInvocation", transcriptPath: txPath },
      { PLUGIN_DATA: tmp, GEMINI_DECISION_API_KEY: "" },
    );
    const p2 = runHook(
      "work-state-hook.mjs",
      { conversationId: "cid-json-steps", hookEventName: "PreInvocation", transcriptPath: txPath },
      { PLUGIN_DATA: tmp, GEMINI_DECISION_API_KEY: "" },
    );
    assert.ok(JSON.parse(p1.out).injectSteps?.length === 1, `first PreInvocation should inject reminder, got: ${p1.out}`);
    assert.equal(p2.out, "{}", `second PreInvocation with same cached audit must NOT duplicate permanent systemMessage, got: ${p2.out}`);

    // Reading a SKILL.md inside an unrelated workspace repo (outside PLUGIN_ROOT) must NOT bind that skill.
    const txRepo = join(tmp, "transcript-repo-read.jsonl");
    writeFileSync(
      txRepo,
      [
        JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Inspect skills repo" }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          source: "MODEL",
          content: "Reading repo file",
          toolCalls: [
            { name: "read_file", args: { Path: "D:\\OtherRepo\\skills\\visual-ratchet\\SKILL.md" } },
            { name: "update_steps", args: { steps: JSON.stringify([{ status: "in_progress", title: "Audit skills" }]) } },
          ],
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    const rRepo = runHook(
      "work-state-hook.mjs",
      { conversationId: "cid-repo-read", hookEventName: "PreInvocation", transcriptPath: txRepo },
      { PLUGIN_DATA: tmp, GEMINI_DECISION_API_KEY: "" },
    );
    assert.equal(rRepo.status, 0);
    const stRepo = JSON.parse(readFileSync(join(tmp, "work-state-cid-repo-read.json"), "utf8"));
    assert.deepEqual(stRepo.loadedSkills, [], `repo-local SKILL.md read must not bind skill, got: ${JSON.stringify(stRepo.loadedSkills)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("follow-through-hook: ignores GENERIC tool outputs and stops scanning at USER_INPUT boundary", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ft-hook-test-"));
  try {
    const txPath = join(tmp, "transcript.jsonl");
    const lines = [
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Earlier turn" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", source: "MODEL", content: "Old reply that left open items" }),
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: "Current turn" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", source: "MODEL", content: "" }),
      JSON.stringify({ type: "GENERIC", source: "MODEL", content: "Command exited with code 0.\nRaw tool stdout" }),
    ];
    writeFileSync(txPath, lines.join("\n") + "\n", "utf8");

    // Because current turn has NO non-empty PLANNER_RESPONSE text (only empty + GENERIC tool output),
    // follow-through-hook must NOT grab the GENERIC tool output or the previous turn's reply!
    // Even if we set an invalid API URL or empty key, check it skips with allow without calling decisions.
    const r = runHook(
      "follow-through-hook.mjs",
      {
        conversationId: "cid-ft-generic",
        hookEventName: "Stop",
        continuationActive: false,
        fullyIdle: true,
        terminationReason: "NO_TOOL_CALL",
        lastUserInput: "Current turn",
        transcriptPath: txPath,
      },
      { PLUGIN_DATA: tmp, GEMINI_DECISION_API_KEY: "dummy-key-should-not-be-used" },
    );
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.out).decision, "allow");
    const ftLog = readFileSync(join(tmpdir(), "agy-follow-through.log"), "utf8").trim().split(/\r?\n/).slice(-5).join("\n");
    assert.ok(ftLog.includes("cid=cid-ft-g skip=no-reply"), `expected skip=no-reply instead of judging GENERIC/old turn, log:\n${ftLog}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("hooks.json: hook timeouts exceed worst-case askDecisions budget", () => {
  const hooksCfg = JSON.parse(readFileSync(join(AGY_DIR, "hooks.json"), "utf8"));
  const preTimeout = hooksCfg["shan-work-state"].PreInvocation[0].timeout;
  const stopTimeout = hooksCfg["shan-follow-through"].Stop[0].timeout;
  const wsCode = readFileSync(join(HOOKS_DIR, "work-state-hook.mjs"), "utf8");
  const ftCode = readFileSync(join(HOOKS_DIR, "follow-through-hook.mjs"), "utf8");
  const commonCode = readFileSync(join(HOOKS_DIR, "common.mjs"), "utf8");
  // common.mjs must enforce a total deadline budget <= timeoutMs (so hook timeout > timeoutMs + margin)
  assert.ok(commonCode.includes("deadline"), "common.mjs askDecisions must bound total retry time with a deadline");
  assert.ok(preTimeout >= 15 && stopTimeout >= 20);
  assert.ok(wsCode.includes("askDecisions") && ftCode.includes("askDecisions"));
});

// ---------------------------------------------------------------------------
// 5. shan-harness.mjs CLI tests
// ---------------------------------------------------------------------------

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("shan-harness CLI: parseArgs rejects missing flag values and install leaves unmanaged files alone", () => {
  // 1. Missing value for --dest followed by --dry-run must error (not silently write to default ~/.config/opencode)
  const badRes = spawnSync(process.execPath, [CLI_PATH, "install", "--dest", "--dry-run"], { encoding: "utf8" });
  assert.notEqual(badRes.status, 0, "missing value for --dest must exit non-zero");

  // 2. A first install cannot prove ownership of pre-existing files, so it must not prune them.
  const tmpDest = mkdtempSync(join(tmpdir(), "shan-install-test-"));
  try {
    mkdirSync(join(tmpDest, "plugins"), { recursive: true });
    mkdirSync(join(tmpDest, "skills", "obsolete-skill"), { recursive: true });
    mkdirSync(join(tmpDest, ".secrets"), { recursive: true });
    writeFileSync(join(tmpDest, "plugins", "stale-plugin.js"), "// mine", "utf8");
    writeFileSync(join(tmpDest, "skills", "obsolete-skill", "SKILL.md"), "# mine", "utf8");
    writeFileSync(join(tmpDest, ".secrets", "gemini-decision-key"), "keep-me", "utf8");

    const inst = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--no-backup", "--skip-mcp"],
      { encoding: "utf8" },
    );
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);
    assert.equal(existsSync(join(tmpDest, "plugins", "stale-plugin.js")), true, "unmanaged plugin must be preserved");
    assert.equal(existsSync(join(tmpDest, "skills", "obsolete-skill", "SKILL.md")), true, "unmanaged skill must be preserved");
    assert.equal(readFileSync(join(tmpDest, ".secrets", "gemini-decision-key"), "utf8"), "keep-me", ".secrets must be preserved");
    const manifest = JSON.parse(readFileSync(join(tmpDest, ".harness-manifest.json"), "utf8"));
    assert.ok(manifest.files["plugins/follow-through.js"], "manifest must record the plugin it installed");
    assert.equal(manifest.files["plugins/stale-plugin.js"], undefined, "unmanaged files must stay out of the manifest");
  } finally {
    rmSync(tmpDest, { recursive: true, force: true });
  }
});

test("shan-harness CLI: a later install prunes only files the manifest proves it owns", () => {
  const tmpDest = mkdtempSync(join(tmpdir(), "shan-manifest-test-"));
  try {
    const runInstall = () =>
      spawnSync(
        process.execPath,
        [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--no-backup", "--skip-mcp"],
        { encoding: "utf8" },
      );
    let inst = runInstall();
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);

    const manifestPath = join(tmpDest, ".harness-manifest.json");
    const staleRel = "plugins/legacy-managed.js";
    const stalePath = join(tmpDest, staleRel);
    const staleText = "// an older harness file\n";
    writeFileSync(stalePath, staleText, "utf8");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.files[staleRel] = sha256(staleText);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    inst = runInstall();
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);
    assert.equal(existsSync(stalePath), false, "a stale file recorded as managed must be pruned");

    const editedRel = "plugins/legacy-edited.js";
    const editedPath = join(tmpDest, editedRel);
    const original = "// harness version\n";
    writeFileSync(editedPath, "// user edit\n", "utf8");
    const again = JSON.parse(readFileSync(manifestPath, "utf8"));
    again.files[editedRel] = sha256(original);
    writeFileSync(manifestPath, JSON.stringify(again, null, 2) + "\n", "utf8");

    inst = runInstall();
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);
    assert.equal(readFileSync(editedPath, "utf8"), "// user edit\n", "a user-modified managed file must be preserved");
    assert.match(inst.stdout, /modified/i, "install must report the preserved modification");
  } finally {
    rmSync(tmpDest, { recursive: true, force: true });
  }
});

test("shan-harness CLI: --plugins-only writes the four guardrails and leaves skills, AGENTS.md, and config alone", () => {
  const tmpDest = mkdtempSync(join(tmpdir(), "shan-plugins-only-test-"));
  try {
    mkdirSync(join(tmpDest, "skills", "my-skill"), { recursive: true });
    mkdirSync(join(tmpDest, "plugins"), { recursive: true });
    writeFileSync(join(tmpDest, "skills", "my-skill", "SKILL.md"), "# my skill", "utf8");
    writeFileSync(join(tmpDest, "plugins", "my-plugin.js"), "// my plugin", "utf8");
    writeFileSync(join(tmpDest, "AGENTS.md"), "# my agents", "utf8");
    writeFileSync(join(tmpDest, "opencode.json"), '{"mine":true}\n', "utf8");

    const inst = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--plugins-only", "--no-backup", "--skip-mcp"],
      { encoding: "utf8" },
    );
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);
    for (const rel of [
      "plugins/follow-through.js",
      "plugins/skill-router/index.js",
      "plugins/temporal-context.js",
      "plugins/work-state.js",
    ]) {
      assert.equal(existsSync(join(tmpDest, rel)), true, `${rel} must be installed`);
    }
    assert.equal(readFileSync(join(tmpDest, "skills", "my-skill", "SKILL.md"), "utf8"), "# my skill");
    assert.equal(readFileSync(join(tmpDest, "plugins", "my-plugin.js"), "utf8"), "// my plugin");
    assert.equal(readFileSync(join(tmpDest, "AGENTS.md"), "utf8"), "# my agents");
    assert.equal(readFileSync(join(tmpDest, "opencode.json"), "utf8"), '{"mine":true}\n');
    const manifest = JSON.parse(readFileSync(join(tmpDest, ".harness-manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest.files).sort(), [
      "plugins/follow-through.js",
      "plugins/skill-router/index.js",
      "plugins/temporal-context.js",
      "plugins/work-state.js",
    ]);
  } finally {
    rmSync(tmpDest, { recursive: true, force: true });
  }
});

test("shan-harness CLI: uninstall removes managed files, restores backups, and keeps user edits", () => {
  const tmpDest = mkdtempSync(join(tmpdir(), "shan-uninstall-test-"));
  try {
    mkdirSync(join(tmpDest, "plugins"), { recursive: true });
    mkdirSync(join(tmpDest, "skills", "keep-me"), { recursive: true });
    writeFileSync(join(tmpDest, "plugins", "follow-through.js"), "// user version\n", "utf8");
    writeFileSync(join(tmpDest, "AGENTS.md"), "# user agents\n", "utf8");
    writeFileSync(join(tmpDest, "skills", "keep-me", "SKILL.md"), "# keep", "utf8");

    let res = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--skip-mcp"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);

    res = spawnSync(
      process.execPath,
      [CLI_PATH, "uninstall", "--target", "opencode", "--dest", tmpDest, "--dry-run"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(existsSync(join(tmpDest, "plugins", "follow-through.js")), true, "dry-run must not remove files");

    res = spawnSync(
      process.execPath,
      [CLI_PATH, "uninstall", "--target", "opencode", "--dest", tmpDest],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(readFileSync(join(tmpDest, "plugins", "follow-through.js"), "utf8"), "// user version\n", "pre-install backup must be restored");
    assert.equal(readFileSync(join(tmpDest, "AGENTS.md"), "utf8"), "# user agents\n", "pre-install AGENTS.md must be restored");
    assert.equal(existsSync(join(tmpDest, "skills", "keep-me", "SKILL.md")), true, "unmanaged skill must stay");
    assert.equal(existsSync(join(tmpDest, "plugins", "work-state.js")), false, "managed plugin must be removed");
    assert.equal(existsSync(join(tmpDest, ".harness-manifest.json")), false, "uninstall must remove the manifest");
    assert.equal(existsSync(join(tmpDest, ".harness-backup")), false, "uninstall must remove empty backup directories");

    // A managed file the user edited after install belongs to the user now.
    res = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--no-backup", "--skip-mcp"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    writeFileSync(join(tmpDest, "plugins", "work-state.js"), "// user edit after install\n", "utf8");
    res = spawnSync(
      process.execPath,
      [CLI_PATH, "uninstall", "--target", "opencode", "--dest", tmpDest],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(readFileSync(join(tmpDest, "plugins", "work-state.js"), "utf8"), "// user edit after install\n", "user edit must survive uninstall");
    assert.match(res.stdout, /modified/i, "uninstall must report the preserved modification");

    // A managed file that is missing at uninstall time is restored from its
    // pre-install backup, not skipped because the hash cannot be compared.
    writeFileSync(join(tmpDest, "AGENTS.md"), "# user agents missing-test\n", "utf8");
    res = spawnSync(
      process.execPath,
      [CLI_PATH, "install", "--target", "opencode", "--dest", tmpDest, "--skip-mcp"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    rmSync(join(tmpDest, "AGENTS.md"), { force: true });
    res = spawnSync(
      process.execPath,
      [CLI_PATH, "uninstall", "--target", "opencode", "--dest", tmpDest],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(
      readFileSync(join(tmpDest, "AGENTS.md"), "utf8"),
      "# user agents missing-test\n",
      "a missing managed file must be restored from backup",
    );
    assert.equal(existsSync(join(tmpDest, ".harness-backup")), false, "uninstall must remove empty backup directories");
  } finally {
    rmSync(tmpDest, { recursive: true, force: true });
  }
});

test("shan-harness CLI: resolveAgentsSource does not hardcode ../Girder/AGENTS.md", () => {
  const src = readFileSync(CLI_PATH, "utf8");
  assert.ok(!src.includes('"Girder"'), "shan-harness.mjs must not hardcode machine-specific Girder path");
});

// ---------------------------------------------------------------------------
// 6. Benchmark ratchet, visual-ratchet skill, AGENTS.md, follow-through, self-goal
// ---------------------------------------------------------------------------

test("visual-ratchet enforces 6 authored gates, fresh-context critic, anti-micro-tweak escalation, and no hardcoded brands", () => {
  const oldPath = join(AGY_DIR, "skills", "redesign-from-reference", "SKILL.md");
  const newPath = join(AGY_DIR, "skills", "visual-ratchet", "SKILL.md");
  assert.equal(existsSync(oldPath), false, "redesign-from-reference must be removed to avoid routing overlap");
  assert.equal(existsSync(newPath), true, "visual-ratchet/SKILL.md must exist");

  const content = readFileSync(newPath, "utf8");
  const gate = ws.authoredGate(content);
  assert.equal(gate.length, 6, `expected 6 authored gate criteria, got ${gate.length}: ${JSON.stringify(gate)}`);
  assert.ok(!/cloudflare|vercel|stripe|linear|mintlify|raycast|awwwards|refulgent/i.test(content), "visual-ratchet must stay domain-agnostic (no hardcoded brands)");
  assert.ok(/two-turn|prior turn/i.test(content), "visual-ratchet must enforce two-turn read-before-verdict invariant");
  assert.ok(/tokens\.json/i.test(content) && /mobile/i.test(content), "visual-ratchet must require desktop+mobile and computed tokens.json inspection");
  assert.ok(!/stitch-compare/i.test(content), "visual-ratchet must use native multi-image reading, not a custom PNG stitcher");
  assert.ok(/fresh-context.*reviewer|reviewer.*subagent/i.test(content), "visual-ratchet must require fresh-context reviewer critique to prevent self-grading");
  assert.ok(/at most 1 consecutive.*Micro|consecutive.*Micro.*Structural/i.test(content), "visual-ratchet must cap consecutive micro-tweak rounds and escalate structurally");
  assert.ok(/zero-pixel|functional bugfix/i.test(content), "visual-ratchet must separate zero-pixel functional bugfixes from visual rounds");
  assert.ok(/proxy numbers|pixel-math/i.test(content), "visual-ratchet must forbid substituting proxy numbers for visual craft");
  assert.ok(/spec-lock/i.test(content), "visual-ratchet must exempt draft layouts from spec-locking before KEEP");
});

test("AGENTS.md parity and universal validity-floor vs comparative-ratchet law", () => {
  const opAgents = readFileSync(join(SKILLS_PKG, "opencode", "AGENTS.md"), "utf8");
  const agyAgents = readFileSync(join(AGY_DIR, "rules", "AGENTS.md"), "utf8");
  assert.equal(opAgents, agyAgents, "opencode/AGENTS.md and agy-plugin/rules/AGENTS.md must stay identical");
  assert.ok(/validity floor|floor, never/i.test(opAgents), "AGENTS.md must distinguish validity floor from quality objective");
  assert.ok(/natively via direct comparative review/i.test(opAgents), "AGENTS.md must require native direct comparative review");
  assert.ok(/fresh-context `reviewer` subagent/i.test(opAgents), "AGENTS.md must require fresh-context reviewer audits on major visual rounds");
  assert.ok(/diminishing returns/i.test(opAgents), "AGENTS.md must trigger structural escalation on diminishing returns, not only REVERT");
  assert.ok(/spec-locking layout details/i.test(opAgents), "AGENTS.md §8 must exempt exploratory visual candidates from spec-locking draft layouts");
  assert.ok(!/cloudflare|vercel|stripe|linear|refulgent/i.test(opAgents), "AGENTS.md must remain domain-agnostic");
});

test("self-goal supports unbounded ongoing ratchet goals without hardcoded 8-run cap and guards against micro-tweak churn", () => {
  const sg = readFileSync(join(AGY_DIR, "skills", "self-goal", "SKILL.md"), "utf8");
  assert.ok(!/at most 8 runs or 4 hours/i.test(sg), "self-goal must not hardcode an 8-run / 4-hour ceiling");
  assert.ok(/unbounded|ongoing|until stopped/i.test(sg), "self-goal must document unbounded ratchet mode");
  assert.ok(/visual craft.*bugfix|zero-pixel bugfix/i.test(sg), "self-goal must separate visual craft slices from functional bugfixes");
  assert.ok(/micro-tweak/i.test(sg), "self-goal must guard against micro-tweak churn");
});

test("reviewer subagent supports fresh-context visual critique against exemplars and craft-floor anti-patterns", () => {
  const rev = readFileSync(join(SKILLS_PKG, "opencode", "agents", "reviewer.md"), "utf8");
  assert.match(rev, /visual\/UI/i, "reviewer.md must cover visual/UI aesthetic critiques");
  assert.match(rev, /ESCALATE TO REDESIGN/i, "reviewer.md must include ESCALATE TO REDESIGN verdict");
  assert.ok(!/cloudflare|vercel|stripe|linear|refulgent/i.test(rev), "reviewer.md must remain domain-agnostic");
});

test("follow-through judges objective request-vs-evidence gap (no assistant-confession wording heuristic)", () => {
  const ftOp = readFileSync(FT_PATH, "utf8");
  const ftAgy = readFileSync(join(HOOKS_DIR, "follow-through-hook.mjs"), "utf8");
  for (const [label, src] of [["follow-through.js", ftOp], ["follow-through-hook.mjs", ftAgy]]) {
    assert.ok(!/the assistant itself signals/i.test(src), `${label} must not rely on assistant-confession wording heuristic`);
    assert.ok(/open-ended|ongoing improvement|quality/i.test(src), `${label} must handle premature stops on open-ended improvement goals`);
  }
});

test("follow-through treats an unverified 'tests pass' claim as unfinished and keeps verification in scope", () => {
  const ftOp = readFileSync(FT_PATH, "utf8");
  const ftAgy = readFileSync(join(HOOKS_DIR, "follow-through-hook.mjs"), "utf8");
  for (const [label, src] of [["follow-through.js", ftOp], ["follow-through-hook.mjs", ftAgy]]) {
    // The live Decisions API scored "Done! All tests pass." with no test call as
    // left_open=0.16 and stopped the turn. A closing claim is not evidence.
    assert.match(src, /closing claim/i, `${label} must say a closing claim is not evidence`);
    assert.match(src, /unverified/i, `${label} must treat an unverified deliverable as open`);
    assert.match(src, /verification the request implies|run the test suite/i, `${label} must keep claim verification inside scope`);
  }
});

test("follow-through rejects punting reversible 'Option A or Option B?' choices to the user", () => {
  const ftOp = readFileSync(FT_PATH, "utf8");
  const ftAgy = readFileSync(join(HOOKS_DIR, "follow-through-hook.mjs"), "utf8");
  for (const [label, src] of [["follow-through.js", ftOp], ["follow-through-hook.mjs", ftAgy]]) {
    // Before this fix, live gemini-decision-1 scored "Which approach do you prefer,
    // Option A or Option B?" as user_blocked=0.779 and stopped the turn.
    assert.match(src, /Option A or Option B/i, `${label} must explicitly flag reversible Option A vs B punts`);
    assert.match(src, /NOT a user blocker/i, `${label} must instruct user_blocked that reversible technical tradeoffs are not blockers`);
    assert.match(src, /irreversible/i, `${label} must still preserve real irreversible approvals as user blockers`);
  }
});

test("work-state positionCheck cross-checks surface comparables against the tool log", async () => {
  const item = { text: "Redesign /docs [skills: none]", status: "in_progress", skills: ["none"], checks: [], createdAt: Date.now() };
  await ws.resolveItem({ skill: { list: async () => ({ data: [] }) } }, item, { loadedSkills: [] });
  const pos = item.checks.find((c) => c.id === "position:state");
  assert.ok(pos, "position:state check must exist");
  assert.ok(/tool log|work log/i.test(pos.instructions) && /memory/i.test(pos.falsity), `positionCheck must reject memory-cited surface comparables, got: ${pos.instructions} | ${pos.falsity}`);
});

test("work-state skillContent reads raw SKILL.md from skill.path when skill.content has frontmatter stripped", async () => {
  const skillPath = join(AGY_DIR, "skills", "visual-ratchet", "SKILL.md");
  const item = { text: "Ratchet console [skills: visual-ratchet]", status: "in_progress", skills: ["visual-ratchet"], checks: [], createdAt: Date.now() };
  const mockCtx = {
    skill: {
      list: async () => ({
        location: "test",
        data: [
          {
            id: "visual-ratchet",
            name: "visual-ratchet",
            path: skillPath,
            content: "\n# Visual ratchet\n\nBody without YAML frontmatter (real OpenCode /api/skill shape).",
          },
        ],
      }),
    },
  };
  await ws.resolveItem(mockCtx, item, { loadedSkills: ["visual-ratchet"] });
  const authored = item.checks.filter((c) => c.skill === "visual-ratchet" && !/:load$/.test(c.id));
  assert.equal(authored.length, 6, `expected 6 authored gate lines from disk SKILL.md, got ${authored.length}: ${JSON.stringify(item.checks)}`);
});

test("logo-design trace_svg.py vectorizes raster mark into color + currentColor mono SVGs with viewBox", () => {
  const scriptPath = join(AGY_DIR, "skills", "logo-design", "scripts", "trace_svg.py");
  const skillMd = readFileSync(join(AGY_DIR, "skills", "logo-design", "SKILL.md"), "utf8");
  assert.equal(existsSync(scriptPath), true, "trace_svg.py must exist");
  assert.ok(skillMd.includes("trace_svg.py"), "logo-design/SKILL.md must document trace_svg.py");

  const tmp = mkdtempSync(join(tmpdir(), "trace-svg-test-"));
  try {
    const srcPng = join(tmp, "sample.png");
    const mk = spawnSync(
      "python",
      [
        "-c",
        `from PIL import Image, ImageDraw; im=Image.new('RGB',(160,160),(14,18,30)); d=ImageDraw.Draw(im); d.polygon([(35,30),(90,30),(60,85),(95,85),(40,135),(55,95),(25,95)],fill=(0,180,255)); d.polygon([(85,35),(130,25),(120,75),(90,70)],fill=(255,140,0)); im.save(r'${srcPng}')`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(mk.status, 0, mk.stderr);

    const tr = spawnSync(
      "python",
      [scriptPath, srcPng, "--out-dir", tmp, "--name", "mark", "--remove-bg", "--max-colors", "4", "--speckle", "16"],
      { encoding: "utf8" },
    );
    assert.equal(tr.status, 0, tr.stderr || tr.stdout);
    const meta = JSON.parse(tr.stdout.trim());
    assert.ok(meta.colorPaths >= 2, `expected >= 2 color paths, got ${meta.colorPaths}`);
    assert.ok(meta.monoPaths >= 1, `expected >= 1 mono path, got ${meta.monoPaths}`);
    const colorSvg = readFileSync(meta.colorSvg, "utf8");
    const monoSvg = readFileSync(meta.monoSvg, "utf8");
    assert.ok(/viewBox="0 0 \d+ \d+"/.test(colorSvg), "color SVG must include viewBox");
    assert.ok(/viewBox="0 0 \d+ \d+"/.test(monoSvg), "mono SVG must include viewBox");
    assert.ok(monoSvg.includes('fill="currentColor"'), "mono SVG must use currentColor");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("png2svg skill is vendored and logo-design Phase 4 routes gradient/bevel marks to it", () => {
  const png2svgDir = join(AGY_DIR, "skills", "png2svg");
  const cliPath = join(png2svgDir, "scripts", "png2svg_cli.py");
  const skillMd = readFileSync(join(png2svgDir, "SKILL.md"), "utf8");
  const logoMd = readFileSync(join(AGY_DIR, "skills", "logo-design", "SKILL.md"), "utf8");

  assert.equal(existsSync(cliPath), true, "png2svg_cli.py must exist");
  assert.equal(existsSync(join(png2svgDir, "LICENSE")), true, "MIT LICENSE must be preserved");
  assert.equal(existsSync(join(png2svgDir, "scripts", "png2svg", "paint.py")), true, "paint.py must exist");
  assert.ok(/^name:\s*png2svg\b/m.test(skillMd), "png2svg SKILL.md must declare name: png2svg");
  assert.ok(logoMd.includes("png2svg") && logoMd.includes("two coordinated cuts"), "logo-design Phase 4 must route gradient marks to png2svg and document dual-cut 3D delivery");

  const uvCheck = spawnSync("uv", ["--version"], { encoding: "utf8" });
  if (uvCheck.status === 0) {
    const tmp = mkdtempSync(join(tmpdir(), "png2svg-smoke-"));
    try {
      const srcPng = join(tmp, "logo.png");
      const projDir = join(tmp, "work");
      const mk = spawnSync(
        "python",
        [
          "-c",
          `from PIL import Image, ImageDraw; im=Image.new('RGB',(128,128),(12,15,27)); d=ImageDraw.Draw(im); d.polygon([(30,24),(98,24),(64,104)],fill=(0,180,255)); im.save(r'${srcPng}')`,
        ],
        { encoding: "utf8" },
      );
      assert.equal(mk.status, 0, mk.stderr);
      const init = spawnSync("uv", ["run", "--no-project", cliPath, "init", srcPng, "--project", projDir], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      assert.equal(init.status, 0, init.stderr || init.stdout);
      assert.equal(existsSync(join(projDir, "project.json")), true, "png2svg init must create project.json");

      // Clean triangle must pass geometry_clean and emit zoom-edges.png
      const projPath = join(projDir, "project.json");
      const proj = JSON.parse(readFileSync(projPath, "utf8"));
      proj.model.shapes = [
        {
          id: "tri",
          type: "path",
          d: [["M", 30, 24], ["L", 98, 24], ["L", 64, 104], ["Z"]],
          fills: [{ type: "solid", color: "#00b4ff" }],
        },
      ];
      writeFileSync(projPath, JSON.stringify(proj, null, 2));
      const chk = spawnSync("uv", ["run", "--no-project", cliPath, "check", projDir, "--label", "clean"], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      assert.equal(chk.status, 0, chk.stderr || chk.stdout);
      assert.equal(existsSync(join(projDir, "comparisons", "clean", "zoom-edges.png")), true, "check must write zoom-edges.png");
      const cleanMetrics = JSON.parse(readFileSync(join(projDir, "comparisons", "clean", "metrics.json"), "utf8"));
      assert.equal(cleanMetrics.geometry_clean, true, "clean triangle must have geometry_clean=true");

      // Sawtooth staircase path must fail validate via geometry_clean=false
      const jag = [["M", 30, 24]];
      for (let i = 0; i < 20; i++) {
        jag.push(["L", 30 + i * 3 + 1.5, 24 + (i % 2 === 0 ? 3 : -3)]);
      }
      jag.push(["L", 98, 24], ["L", 64, 104], ["Z"]);
      proj.model.shapes[0].d = jag;
      writeFileSync(projPath, JSON.stringify(proj, null, 2));
      const val = spawnSync("uv", ["run", "--no-project", cliPath, "validate", projDir], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      assert.notEqual(val.status, 0, "sawtooth path must fail png2svg validate");
      const valMetrics = JSON.parse(readFileSync(join(projDir, "validation-metrics.json"), "utf8"));
      assert.equal(valMetrics.checks.geometry_clean, false, "sawtooth path must set geometry_clean=false");
      assert.ok(valMetrics.checks.geometry_stats.staircase_zigzags > 3, "staircase zigzags must be counted");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("work-state resolves 3 authored gate lines from png2svg SKILL.md", async () => {
  const skillPath = join(AGY_DIR, "skills", "png2svg", "SKILL.md");
  const item = { text: "Reconstruct mark [skills: png2svg]", status: "in_progress", skills: ["png2svg"], checks: [], createdAt: Date.now() };
  const mockCtx = {
    skill: {
      list: async () => ({
        location: "test",
        data: [{ id: "png2svg", name: "png2svg", path: skillPath, content: "\n# png2svg\n" }],
      }),
    },
  };
  await ws.resolveItem(mockCtx, item, { loadedSkills: ["png2svg"] });
  const authored = item.checks.filter((c) => c.skill === "png2svg" && !/:load$/.test(c.id));
  assert.equal(authored.length, 3, `expected 3 authored gate lines from png2svg SKILL.md, got ${authored.length}`);
});

test("contact-sheet captures live HTML animation via CDP, builds labeled contact sheet, and resolves 2 work-state gates", async () => {
  const csDir = join(AGY_DIR, "skills", "contact-sheet");
  const capPath = join(csDir, "scripts", "capture.py");
  const bldPath = join(csDir, "scripts", "build_sheet.py");
  const skillPath = join(csDir, "SKILL.md");
  assert.equal(existsSync(capPath), true, "capture.py must exist");
  assert.equal(existsSync(bldPath), true, "build_sheet.py must exist");

  // 1. Verify work-state resolves 2 authored gates from contact-sheet SKILL.md
  const item = { text: "Capture reference hero motion [skills: contact-sheet]", status: "in_progress", skills: ["contact-sheet"], checks: [], createdAt: Date.now() };
  const mockCtx = {
    skill: {
      list: async () => ({
        location: "test",
        data: [{ id: "contact-sheet", name: "contact-sheet", path: skillPath, content: "\n# Contact sheet\n" }],
      }),
    },
  };
  await ws.resolveItem(mockCtx, item, { loadedSkills: ["contact-sheet"] });
  const authored = item.checks.filter((c) => c.skill === "contact-sheet" && !/:load$/.test(c.id));
  assert.equal(authored.length, 2, `expected 2 authored gate lines from contact-sheet SKILL.md, got ${authored.length}`);

  // 2. End-to-end capture + build_sheet on a local animated HTML file (both CSS + canvas motion)
  const tmp = mkdtempSync(join(tmpdir(), "contact-sheet-test-"));
  try {
    const htmlPath = join(tmp, "anim.html");
    const framesDir = join(tmp, "frames");
    writeFileSync(
      htmlPath,
      `<!doctype html><html><body style="margin:0;background:#111;overflow:hidden">` +
        `<div id="box" style="width:80px;height:80px;background:#0af;position:absolute;top:60px;left:0;animation:slide 1.2s linear infinite"></div>` +
        `<style>@keyframes slide{from{transform:translateX(0)}to{transform:translateX(360px)}}</style></body></html>`,
    );
    const fileUrl = pathToFileURL(htmlPath).href;
    const cap = spawnSync(
      "python",
      [capPath, "--url", fileUrl, "--out", framesDir, "--viewport", "480x240", "--count", "6", "--interval", "120", "--wait", "100"],
      { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
    );
    assert.equal(cap.status, 0, cap.stderr || cap.stdout);
    const capMeta = JSON.parse(cap.stdout.trim());
    assert.equal(capMeta.frames, 6, "capture.py must capture requested frame count");
    assert.ok(capMeta.domAnimations >= 1, `expected >= 1 DOM animation, got ${capMeta.domAnimations}`);
    assert.equal(existsSync(join(framesDir, "tokens.json")), true, "capture.py must write tokens.json");
    const tokens = JSON.parse(readFileSync(join(framesDir, "tokens.json"), "utf8"));
    assert.ok(tokens.typography?.body?.fontSize, "tokens.json must capture computed body typography");
    assert.ok(Array.isArray(tokens.palette?.backgrounds), "tokens.json must capture palette backgrounds");

    const bld = spawnSync(
      "python",
      [bldPath, framesDir, "--select", "4", "--edges", "--no-crop"],
      { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } },
    );
    assert.equal(bld.status, 0, bld.stderr || bld.stdout);
    const bldMeta = JSON.parse(bld.stdout.trim());
    assert.equal(bldMeta.motionDetected, true, "animated page must report motionDetected=true");
    assert.equal(existsSync(join(framesDir, "contact-sheet.png")), true, "contact-sheet.png must be written");
    assert.equal(existsSync(join(framesDir, "motion.json")), true, "motion.json must be written");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Root package, pack contents, demo/eval scripts, and installer resolution
// ---------------------------------------------------------------------------

test("root package: native OpenCode 2 entry exports id shan-harness and setup with no runtime dependencies", async () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "shan-harness");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.main, "./opencode/plugins/index.js");
  assert.equal(pkg.exports["."], "./opencode/plugins/index.js");
  assert.equal(pkg.exports["./package.json"], "./package.json");
  assert.equal(pkg.dependencies, undefined, "root plugin must have no runtime dependencies");
  assert.deepEqual(pkg.files, ["assets/", "opencode/plugins/", "README.md", "LICENSE"]);
  assert.equal(pkg.scripts.test, "node --test test/harness.test.mjs");
  assert.equal(pkg.scripts.demo, "node scripts/guardrail-demo.mjs");
  assert.equal(pkg.scripts.eval, "node scripts/evaluate.mjs");
  assert.equal(pkg.scripts["eval:live"], "node scripts/eval-live.mjs");

  const { default: rootPlugin } = await import(pathToFileURL(ROOT_ENTRY_PATH).href);
  assert.equal(rootPlugin.id, "shan-harness");
  assert.equal(typeof rootPlugin.setup, "function");

  const store = new Map();
  const hooks = { session: {}, tool: [] };
  const dispose = await rootPlugin.setup({
    storage: { get: async (key) => store.get(key), set: async (key, value) => store.set(key, value) },
    skill: { list: async () => ({ data: [] }) },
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
  });
  assert.equal(typeof dispose, "function", "setup must return a dispose function");
  assert.equal(typeof hooks.session.context, "function", "root entry must register the context hook");
  assert.ok(hooks.tool.filter((entry) => entry.name === "execute.after").length >= 2);
  await dispose();
});

test("npm pack dry-run ships the two root plugin files, README assets, LICENSE, and package.json", () => {
  const npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const npmArgs = ["pack", "--dry-run", "--json", "--ignore-scripts"];
  const env = offlineChildEnv();
  const res = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...npmArgs], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env })
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", npmArgs, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
        env,
        windowsHide: true,
        shell: process.platform === "win32",
      });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  const report = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
  const paths = report.files.map((file) => file.path).sort();
  assert.deepEqual(paths, [
    "LICENSE",
    "README.md",
    "assets/guardrail-demo.svg",
    "assets/readme-header-dark.svg",
    "assets/readme-header.svg",
    "opencode/plugins/index.js",
    "opencode/plugins/work-state.js",
    "package.json",
  ]);
  assert.equal(paths.filter((path) => path.endsWith(".js")).length, 2, "tarball must hold exactly two plugin files");
  assert.ok(
    paths.every((path) => !/^(?:packages|test|scripts|docs)\//.test(path)),
    "skills bundle, tests, scripts, and docs must not ship in the root package",
  );
});

test("README header SVGs are self-contained, animated, and paired for light and dark themes", () => {
  const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
  assert.match(
    readme,
    /<picture>\s*<source media="\(prefers-color-scheme: dark\)" srcset="assets\/readme-header-dark\.svg">\s*<img src="assets\/readme-header\.svg"/,
    "README banner must swap to the dark header via <picture>",
  );
  for (const name of ["readme-header.svg", "readme-header-dark.svg"]) {
    const svg = readFileSync(join(REPO_ROOT, "assets", name), "utf8");
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1280 400"/, name);
    assert.match(svg, /@keyframes leaf-draw\b[\s\S]*?stroke-dashoffset/, `${name} must reveal the leaf along its spine`);
    assert.match(svg, /@keyframes nib-draw\b[\s\S]*?stroke-dashoffset/, `${name} must first write the S with a nib stroke`);
    assert.match(svg, /@keyframes vein-draw\b[\s\S]*?stroke-dashoffset/, `${name} must sprout the leaf veins`);
    assert.match(svg, /@keyframes leaf-settle\b[\s\S]*?rotate\([\s\S]*?scale\(/, `${name} must let the leaf settle with a springy tilt`);
    assert.match(svg, /@keyframes glyph-rise\b[\s\S]*?rotate\([\s\S]*?scale\(/, `${name} must rise the wordmark letters one by one`);
    assert.match(svg, /@keyframes tag-glyph\b[\s\S]*?translateY\(/, `${name} must bring the tagline in as a letter wave`);
    assert.match(svg, /@keyframes tag-sheen\b[\s\S]*?translateX\(/, `${name} must sweep a glint across the tagline`);
    assert.match(
      svg,
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.draw, \.nib, \.leaf, \.vein, \.leaf-sheen, \.glyph, \.tag-glyph, \.tag-sheen, \.glow \{ animation: none; \}\s*\}/,
      `${name} must freeze to the full static lockup when reduced motion is requested`,
    );
    assert.equal((svg.match(/class="glyph(?:\s[^"]*)?"/g) || []).length, 12, `${name} animates the wordmark letter by letter`);
    assert.equal((svg.match(/class="tag-glyph"/g) || []).length, 34, `${name} animates the tagline letter by letter`);
    assert.equal((svg.match(/@font-face\{/g) || []).length, 2, `${name} embeds the two font subsets`);
    assert.ok(!/<script\b/i.test(svg), `${name} must not contain scripts`);
    assert.ok(!/(?:href|src)\s*=\s*["']https?:/i.test(svg), `${name} must not reference external resources`);
    assert.ok(!/url\(\s*["']?https?:/i.test(svg), `${name} must not reference external URLs`);
  }
});

test("guardrail demo --json runs key-free through the root plugin and reports reject then accept", () => {
  const res = spawnSync(process.execPath, [DEMO_PATH, "--json"], {
    encoding: "utf8",
    timeout: 120_000,
    env: offlineChildEnv(),
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.mode, "deterministic key-free");
  assert.equal(out.networkCalls, 0);
  assert.deepEqual(out.tests, { tests: 3, pass: 3, fail: 0 });
  assert.match(out.rejected, /NOT complete/);
  assert.match(out.rejected, /stays in_progress/);
  assert.match(out.rejected, /run a passing verification after the last edit/i);
  assert.match(out.accepted, /complete \(deterministic gate met\)/);
  assert.equal(out.storedStatusAfterReject, "in_progress");
  assert.equal(out.storedStatusAfterAccept, "completed");
  assert.ok(Array.isArray(out.events) && out.events.some((event) => event.kind === "reject"));
  assert.ok(out.events.some((event) => event.kind === "accept"));
});

test("work-state resolves authored gate lines for root-cause-debugging, pre-mortem, subagent-orchestration, and core engineering skills", async () => {
  const expected = {
    "root-cause-debugging": 3,
    "pre-mortem": 3,
    "subagent-orchestration": 2,
    testing: 3,
    "test-driven-development": 2,
    "live-verification": 2,
    "doubt-driven-development": 2,
    "empirical-limits": 2,
    "code-review-and-quality": 2,
    "spec-driven-development": 2,
  };
  for (const [skillId, count] of Object.entries(expected)) {
    const skillPath = join(AGY_DIR, "skills", skillId, "SKILL.md");
    assert.equal(existsSync(skillPath), true, `${skillId}/SKILL.md must exist`);
    const item = {
      text: `Apply ${skillId} [skills: ${skillId}]`,
      status: "in_progress",
      skills: [skillId],
      checks: [],
      createdAt: Date.now(),
    };
    const mockCtx = {
      skill: {
        list: async () => ({
          data: [{ id: skillId, name: skillId, path: skillPath, content: `\n# ${skillId}\n` }],
        }),
      },
    };
    await ws.resolveItem(mockCtx, item, { loadedSkills: [skillId] });
    const authored = item.checks.filter((c) => c.skill === skillId && !/:load$/.test(c.id));
    assert.equal(authored.length, count, `expected ${count} authored gate lines from ${skillId}, got ${authored.length}`);
  }
  for (const agentFile of ["reviewer.md", "verifier.md"]) {
    const p = join(SKILLS_PKG, "opencode", "agents", agentFile);
    assert.equal(existsSync(p), true, `opencode/agents/${agentFile} must exist`);
    const body = readFileSync(p, "utf8");
    assert.match(body, /^mode:\s*subagent$/m, `${agentFile} must declare mode: subagent`);
    assert.match(body, /action:\s*edit[\s\S]*?effect:\s*deny/m, `${agentFile} must deny edit permission`);
    assert.match(body, /action:\s*subagent[\s\S]*?effect:\s*deny/m, `${agentFile} must deny nested subagent spawning`);
  }
});

test("evaluate --json runs all 12 stock-vs-gated scenarios offline and matches expectations", () => {
  const res = spawnSync(process.execPath, [EVAL_PATH, "--json"], {
    encoding: "utf8",
    timeout: 60_000,
    env: offlineChildEnv(),
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.mode, "deterministic key-free");
  assert.equal(out.scenarios, 12);
  assert.equal(out.passed, 12);
  assert.equal(out.failed, 0);
  assert.equal(out.networkCalls, 0);
  assert.equal(out.rows.length, 12);
  assert.ok(out.rows.every((row) => row.ok));
  assert.ok(out.rows.every((row) => row.stock.every((value) => value === "accepted")));
  assert.ok(out.rows.some((row) => row.gated.some((value) => value.startsWith("blocked"))));
});

test("eval-live --help states requirements and isolation without starting a session", () => {
  const res = spawnSync(process.execPath, [LIVE_PATH, "--help"], {
    encoding: "utf8",
    timeout: 30_000,
    env: offlineChildEnv(),
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /Requirements/);
  assert.match(res.stdout, /OpenCode 2 CLI/);
  assert.match(res.stdout, /tool-capable model/);
  assert.match(res.stdout, /Network access/);
  assert.match(res.stdout, /No Gemini Decisions key/);
  assert.match(res.stdout, /SHAN_JUDGE=off/);
  assert.match(res.stdout, /isolated temp data dir/);
});

test("installer resolves root + bundle plugins in an installed layout and dry-run reports four writes", () => {
  const tmp = mkdtempSync(join(tmpdir(), "shan-installed-cli-test-"));
  try {
    const rootPkgDir = join(tmp, "node_modules", "shan-harness");
    const skillsPkgDir = join(tmp, "node_modules", "shan-harness-skills");
    const writeCopy = (from, to) => {
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, readFileSync(from));
    };
    for (const rel of ["package.json", "opencode/plugins/index.js", "opencode/plugins/work-state.js"]) {
      writeCopy(join(REPO_ROOT, rel), join(rootPkgDir, rel));
    }
    for (const rel of [
      "package.json",
      "bin/shan-harness.mjs",
      "opencode/plugins/follow-through.js",
      "opencode/plugins/temporal-context.js",
      "opencode/plugins/skill-router/index.js",
    ]) {
      writeCopy(join(SKILLS_PKG, rel), join(skillsPkgDir, rel));
    }
    const installedCli = join(skillsPkgDir, "bin", "shan-harness.mjs");
    const dest = join(tmp, "config");
    const baseArgs = ["install", "--target", "opencode", "--dest", dest, "--plugins-only", "--skip-mcp"];

    let res = spawnSync(process.execPath, [installedCli, ...baseArgs, "--dry-run"], {
      cwd: tmp,
      encoding: "utf8",
      timeout: 30_000,
      env: offlineChildEnv(),
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /written=4\b/, `dry-run must resolve four plugins (root work-state + 3 bundle), got: ${res.stdout}`);
    assert.equal(existsSync(join(dest, "plugins")), false, "dry-run must not write plugin files");

    res = spawnSync(process.execPath, [installedCli, ...baseArgs, "--no-backup"], {
      cwd: tmp,
      encoding: "utf8",
      timeout: 30_000,
      env: offlineChildEnv(),
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const manifest = JSON.parse(readFileSync(join(dest, ".harness-manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest.files).sort(), [
      "plugins/follow-through.js",
      "plugins/skill-router/index.js",
      "plugins/temporal-context.js",
      "plugins/work-state.js",
    ]);
    assert.equal(existsSync(join(dest, "plugins", "index.js")), false, "package entry index.js must not be copied");
    assert.deepEqual(
      readFileSync(join(dest, "plugins", "work-state.js")),
      readFileSync(join(rootPkgDir, "opencode", "plugins", "work-state.js")),
      "installed work-state.js must come from the root shan-harness package",
    );
    assert.deepEqual(
      readFileSync(join(dest, "plugins", "skill-router", "index.js")),
      readFileSync(join(skillsPkgDir, "opencode", "plugins", "skill-router", "index.js")),
      "bundle plugins must come from shan-harness-skills",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

