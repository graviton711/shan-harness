// Skill router: instrumentation, plus one line naming the skill rule.
//
// The corrective was removed on 2026-12-01 after measurement, not after argument.
// Findings from the Girder session (ses_dd9e4c4a..., 1136 assistant messages,
// 27 user messages, 3 compactions):
//   1. Its "task boundary" test (last user message after last skill call) is a
//      standing inequality, not a boundary: no user message arrived between
//      06:01 and 08:17, yet the corrective fired at 08:09, 08:13 and twice at
//      08:15. It fires through a long execution stretch, so it becomes noise.
//   2. Compaction resets the state and refires it, so each checkpoint restarts
//      the cycle instead of reducing it.
//   3. ~18 deliveries produced 0 skill calls afterwards. The model already had
//      the 106-entry catalogue in context and had opened `impeccable` for that
//      task, so the text added no information it did not already have.
// Delivery itself was never the problem: a cache collapse at the moment of
// injection (in=235k, cache_read=18.4k on the first delivery) proves the changed
// system block reached the provider.
//
// What remains is the part with evidence behind it: a countable record of skill
// use per session, so a future mechanism can be judged instead of assumed.
//
// Verification: %TEMP%/skill-router.log, every line tagged with a short session
// id: `[sid] hook <name>`, `[sid] state ...`, `[sid] skill <id> at=<i>`,
// `[sid] inject`. Absence of `nudge` lines is expected from this version.
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROUTER = `## Skill router
At every stage of the task, not only at the start, check the available skills and load any skill that would improve the next step's result; do not wait for a new task boundary or a new user message, and one ongoing goal is not exempt. Re-check as the work changes shape; load more than one when helpful; reload an active skill when its workflow is no longer fresh — after compaction, a long execution stretch, or before a decision gate. Choose by what achieves the best result, not by task boundaries. Load by calling the skill tool. If no skill applies, proceed.`;

const log = (line) => {
  try {
    appendFileSync(join(tmpdir(), "skill-router.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {}
};

// ---------------------------------------------------------------------------
// Transcript reading. Message shape is {id, role, content:[...], metadata}.
// ---------------------------------------------------------------------------

const hasCallPayload = (node) =>
  node.input !== undefined || node.args !== undefined || node.arguments !== undefined ||
  (typeof node.type === "string" && /tool/i.test(node.type));

const isToolResultPart = (node) =>
  node.result !== undefined || (typeof node.type === "string" && /result|output/i.test(node.type));

const isSkillToolPart = (node) => {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  if (isToolResultPart(node)) return false;
  for (const field of ["name", "toolName", "tool", "toolID"]) {
    const v = node[field];
    if (typeof v === "string" && (v === "skill" || v.endsWith(".skill")) && hasCallPayload(node)) return true;
  }
  return false;
};

const skillIdOf = (node) => {
  const pick = (o) => {
    if (!o || typeof o !== "object") return undefined;
    for (const f of ["name", "skill", "id", "skillID"]) {
      if (typeof o[f] === "string" && o[f].trim()) return o[f].trim();
    }
    return undefined;
  };
  const direct = pick(node.input) || pick(node.args) || pick(node.arguments);
  if (direct) return direct;
  const raw = node.input ?? node.args ?? node.arguments;
  if (typeof raw === "string") {
    const m = raw.match(/"(?:name|skill|id)"\s*:\s*"([\w.:-]+)"/i);
    if (m) return m[1];
  }
  return undefined;
};

const collectSkillCalls = (messages) => {
  const found = [];
  messages.forEach((m, i) => {
    const stack = [m];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (isSkillToolPart(node)) { found.push({ id: skillIdOf(node), index: i }); continue; }
      stack.push(...Object.values(node));
    }
  });
  return found;
};

const isTodoCall = (node) => {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  if (isToolResultPart(node)) return false;
  for (const field of ["name", "toolName", "tool"]) {
    if (typeof node[field] === "string" && /^todowrite$/i.test(node[field])) return true;
  }
  return false;
};

const latestTodoList = (messages) => {
  let found;
  for (const m of messages) {
    const stack = [m];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (isTodoCall(node)) {
        const payload = node.input ?? node.args ?? node.arguments ?? node.state?.input;
        if (payload && Array.isArray(payload.todos) && payload.todos.length) found = payload.todos;
      }
      stack.push(...Object.values(node));
    }
  }
  return found;
};

const clip = (value, max) => {
  const s = typeof value === "string" ? value : "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};

const assistantTurnsAfter = (messages, index) =>
  messages.filter((m, i) => i > index && m && m.role === "assistant").length;

const lastUserIndex = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === "user") return i;
  }
  return -1;
};

// ---------------------------------------------------------------------------

const states = new Map();
const stateFor = (id) => {
  const key = String(id || "global");
  if (!states.has(key)) states.set(key, { announced: false, skills: new Map(), lastSeen: 0, remind: false });
  return states.get(key);
};

const tag = (id) => String(id || "global").slice(-8);

export default {
  id: "skill-router",
  async setup(ctx) {
    const inject = (event, kind) => {
      try {
        if (kind !== "context" || !Array.isArray(event?.system)) return;
        const messages = Array.isArray(event.messages) ? event.messages : [];
        const st = stateFor(event.sessionID);
        const t = tag(event.sessionID);

        // A drop in transcript length on a normal context call means a
        // compaction collapsed the transcript. Remind once on this request
        // which skills were used in the window that just compacted.
        if (messages.length > 0 && st.lastSeen > 0 && messages.length < st.lastSeen) {
          st.remind = true;
          st.lastSeen = messages.length;
        } else if (messages.length > st.lastSeen) {
          st.lastSeen = messages.length;
        }

        let newest = -1;
        let fresh = null;
        for (const call of collectSkillCalls(messages)) {
          const id = call.id || "unknown";
          const prev = st.skills.get(id);
          if (!prev) fresh = call;
          if (!prev || call.index > prev.lastIndex) st.skills.set(id, { uses: (prev?.uses ?? 0) + 1, lastIndex: call.index });
          if (call.index > newest) newest = call.index;
        }

        if (!st.announced) {
          st.announced = true;
          const userAt = lastUserIndex(messages);
          log(`[${t}] state kind=${kind} msgs=${messages.length} lastSkill=${newest} user=${userAt} turnsSinceUser=${userAt >= 0 ? assistantTurnsAfter(messages, userAt) : 0} skills=${[...st.skills.keys()].join(",") || "none"}`);
        }

        if (fresh) log(`[${t}] skill ${fresh.id || "unknown"} at=${fresh.index}`);

        const hasRouter = event.system.some(
          (p) => p && p.type === "text" && typeof p.text === "string" && p.text.startsWith("## Skill router"),
        );
        if (!hasRouter) {
          event.system.push({ type: "text", text: ROUTER });
          log(`[${t}] inject kind=${kind}`);
        }

        // After a compaction the earlier turns and the loaded skill text are gone.
        // Name the skills used in the window that just compacted, once, then clear
        // the window so stale skills from hours earlier do not accumulate forever.
        if (st.remind) {
          st.remind = false;
          if (st.skills.size > 0) {
            const used = [...st.skills.entries()]
              .sort((a, b) => b[1].lastIndex - a[1].lastIndex)
              .slice(0, 5)
              .map(([id]) => id)
              .join(", ");
            st.skills.clear();
            event.system.push({
              type: "text",
              text: `## After compaction\nContext was compacted and the earlier turns are gone, including any skill text you had loaded. Skills used before compaction: ${used}. Before continuing, re-check the catalogue and reload the skill that fits the current step.`,
            });
            log(`[${t}] inject kind=${kind} after-compaction skills=${used}`);
          }
        }

        // The todo block moved to the work-state plugin: it needs to sit at the
        // end of the message list, not in the system prompt, and it needs a
        // gate. One owner, one position.
      } catch (err) {
        log(`[${tag(event?.sessionID)}] error kind=${kind} ${String(err).slice(0, 120)}`);
      }
    };

    try {
      await ctx.session.hook("context", (event) => inject(event, "context"));
      log("hook context");
    } catch (err) {
      log(`hook-fail context ${String(err).slice(0, 120)}`);
    }
  },
};