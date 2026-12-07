import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  askDecisions,
  clip,
  dataDir,
  loadJson,
  readStdinJson,
  readTranscript,
  saveJson,
  trace,
} from "./common.mjs";

const payload = readStdinJson();
const cid = String(payload.conversationId || "global").replace(/[^a-z0-9_-]/gi, "_");
const stateFile = join(dataDir(), `work-state-${cid}.json`);

function authoredGate(skillId) {
  const root = process.env.PLUGIN_ROOT;
  if (!root || !skillId) return [];
  const file = join(root, "skills", skillId, "SKILL.md");
  if (!existsSync(file)) return [];
  try {
    const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!front) return [];
    const lines = front[1].split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^gate:\s*(.*)$/i);
      if (!m) continue;
      const inline = m[1].trim();
      if (inline) {
        out.push(
          ...inline
            .replace(/^\[|\]$/g, "")
            .split(/[;,]/)
            .map((v) => v.trim().replace(/^["']|["']$/g, ""))
            .filter(Boolean),
        );
      }
      for (let j = i + 1; j < lines.length && /^\s+-\s+/.test(lines[j]); j++) {
        out.push(lines[j].replace(/^\s+-\s+/, "").trim().replace(/^["']|["']$/g, ""));
      }
      break;
    }
    return out.filter((v) => v.length >= 8 && v.length <= 200).slice(0, 6);
  } catch {
    return [];
  }
}

function parseSkills(title) {
  const m = String(title || "").match(/\[skills?:\s*([^\]]+)\]/i);
  if (!m) return [];
  const raw = m[1].trim();
  if (!raw || /^none(?:\b|$)/i.test(raw)) return ["none"];
  const head = raw.split(/\s*[—–(;]|\s+-\s+/)[0].trim();
  return head
    .split(/[,\s]+/)
    .map((id) => id.trim())
    .filter((id) => /^[a-z0-9][a-z0-9._:/-]*$/i.test(id))
    .slice(0, 5);
}

function extractStepsFromTranscript(entries) {
  let latest = null;
  for (const entry of entries) {
    const calls = entry?.toolCalls || entry?.tool_calls || (entry?.toolCall ? [entry.toolCall] : []);
    for (const tc of Array.isArray(calls) ? calls : []) {
      if (tc?.name === "update_steps" && Array.isArray(tc?.args?.steps)) {
        latest = tc.args.steps;
      }
    }
  }
  return latest;
}

function extractLoadedSkills(entries) {
  const skills = new Set();
  for (const entry of entries) {
    const calls = entry?.toolCalls || entry?.tool_calls || (entry?.toolCall ? [entry.toolCall] : []);
    for (const tc of Array.isArray(calls) ? calls : []) {
      if (tc?.name !== "read_file") continue;
      const raw = String(tc?.args?.Path || tc?.args?.path || "").trim();
      const p = raw.replace(/^["']|["']$/g, "").replace(/\\\\/g, "\\");
      const m = p.match(/[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i);
      if (m && m[1]) skills.add(m[1]);
    }
  }
  return [...skills];
}

function summarizeTranscriptTools(entries) {
  const lines = [];
  for (const entry of entries.slice(-60)) {
    const calls = entry?.toolCalls || entry?.tool_calls || (entry?.toolCall ? [entry.toolCall] : []);
    for (const tc of Array.isArray(calls) ? calls : []) {
      if (!tc?.name || tc.name === "update_steps") continue;
      lines.push(`- ${tc.name} ${clip(tc.args ?? {}, 180)}`);
    }
  }
  return lines.slice(-40).join("\n");
}

function activeStep(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  return (
    steps.find((s) => s.status === "in_progress") ||
    steps.find((s) => s.status === "pending") ||
    null
  );
}

async function run() {
  const event = payload.hookEventName;
  const state = loadJson(stateFile, { steps: [], audited: {}, cooldownUntil: 0 });

  if (event === "PostToolUse") {
    const steps = payload.toolCall?.args?.steps;
    if (Array.isArray(steps)) {
      state.steps = steps.map((s) => ({ title: String(s.title || ""), status: String(s.status || "pending") }));
      saveJson(stateFile, state);
      trace("work-state", `cid=${cid.slice(0, 8)} post-steps count=${state.steps.length}`);
    }
    process.stdout.write("{}");
    return;
  }

  // PreInvocation: refresh steps from transcript if available, audit active item periodically
  const entries = readTranscript(payload.transcriptPath, 1000);
  const fromTranscript = extractStepsFromTranscript(entries);
  if (fromTranscript) {
    state.steps = fromTranscript.map((s) => ({ title: String(s.title || ""), status: String(s.status || "pending") }));
  }

  const cur = activeStep(state.steps);
  const loadedFromTranscript = extractLoadedSkills(entries);
  const mergedLoaded = [...new Set([...(Array.isArray(state.loadedSkills) ? state.loadedSkills : []), ...loadedFromTranscript])];
  state.loadedSkills = mergedLoaded;

  if (!cur) {
    saveJson(stateFile, state);
    process.stdout.write("{}");
    return;
  }

  const index = state.steps.indexOf(cur) + 1;
  const tagged = parseSkills(cur.title).filter((id) => id !== "none");
  const bound = [...new Set([...tagged, ...mergedLoaded])];
  const authored = bound.flatMap((id) => authoredGate(id));

  // Periodic audit of authored gate lines (every >= 30s if not on cooldown)
  const key = cur.title;
  const cached = state.audited[key] || { at: 0, unmet: [] };
  const now = Date.now();
  if (authored.length > 0 && now - cached.at >= 30_000 && now >= (state.cooldownUntil || 0)) {
    const digest = [
      `ACTIVE STEP: ${cur.title}`,
      `SKILLS: ${bound.join(", ")}`,
      `RECENT TOOL CALLS:`,
      summarizeTranscriptTools(entries) || "- none",
    ].join("\n");
    const questions = Object.fromEntries(
      authored.map((text, idx) => [
        `c${idx}`,
        {
          type: "noul",
          instructions: `The tool log shows this skill criterion is satisfied: ${text}`,
          criteria: {
            true_description: "Tool calls in the log observed, wrote, or verified the named criterion.",
            false_description: "No tool evidence yet for this criterion.",
          },
        },
      ]),
    );
    const res = await askDecisions(digest, questions, 6000);
    if (!res.ok) {
      if (res.reason === "http-429" || res.reason.startsWith("http-5")) {
        state.cooldownUntil = now + 30_000;
      }
      trace("work-state", `cid=${cid.slice(0, 8)} audit-skip reason=${res.reason}`);
    } else {
      const unmet = [];
      authored.forEach((text, idx) => {
        const score = Number(res.answers?.[`c${idx}`]?.noul ?? 0.5);
        if (score <= 0.3) unmet.push(text);
      });
      state.audited[key] = { at: now, unmet };
      cached.unmet = unmet;
      trace("work-state", `cid=${cid.slice(0, 8)} audit authored=${authored.length} unmet=${unmet.length}`);
    }
  }

  saveJson(stateFile, state);

  // Only inject on concrete unmet authored gate lines; never spam on unaudited items
  if (cached.unmet && cached.unmet.length > 0) {
    const msg = `<work-state>Step ${index}/${state.steps.length} · unmet gate: ${clip(cached.unmet[0], 220)}. Verify with tool calls (do not restate this).</work-state>`;
    process.stdout.write(
      JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: msg } }],
      }),
    );
    return;
  }

  process.stdout.write("{}");
}

run().catch(() => {
  process.stdout.write("{}");
});
