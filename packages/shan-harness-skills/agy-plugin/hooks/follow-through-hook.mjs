import { askDecisions, clip, readStdinJson, readTranscript, trace } from "./common.mjs";

const payload = readStdinJson();
const explicitStop = /^(?:stop|pause|cancel|abort|dừng(?: lại| ở đây)?|tạm dừng|ngừng(?: lại)?|hủy(?: đi)?)[.! ]*$/iu;

const QUESTIONS = {
  left_open: {
    type: "noul",
    instructions:
      "Requested work remains genuinely unfinished relative to the user's request: concrete deliverables were left unbuilt or unverified. A closing claim that the work is done, that tests pass, or that a bug is fixed is not evidence. If the tool log contains no call that verifies it (a test run, a build, or a read-back), the deliverable is unverified and the work remains open. This includes listed open items, offers to do a further step, asking the user to choose between reversible technical or design options ('Option A or Option B?', 'which approach do you prefer?', 'if you want X I can do it'), and an open-ended ongoing improvement or quality objective stopped after baseline hygiene checks or after asking the user to judge instead of continuing comparative improvement.",
  },
  can_advance: {
    type: "noul",
    instructions:
      "The unfinished step is explicitly inside the scope of the user's original request and the assistant can carry it out with tools it already has. When a claimed outcome is unverified, the verification the request implies (run the test suite, run the build, or read the file back) is inside scope. Reversible technical, architectural, or implementation choices (choosing between Option A and Option B, picking parameters, libraries, or code structure) — including when a design discussion reveals a concrete reversible fix and the assistant offers 'if you want X I can do it' or 'let me know if you want me to implement that' — are inside the assistant's authority and can advance immediately without asking the user. Do not count implementation or new work when the user asked a factual question, explanation, status check, or plan that was completely answered with no open offer or punted choice.",
    criteria: {
      true_description: "A specific, authorized step remains inside the user's request — including verifying an unverified claim, picking the stronger reversible technical option instead of asking 'Option A or Option B?', or executing a concrete reversible improvement the assistant offered to do — and the assistant has everything needed to do it.",
      false_description: "Nothing concrete remains, the user asked a factual question/explanation/status check/plan that was completely answered with no open offer or punted choice, or the step leaves the original request's scope.",
    },
  },
  user_blocked: {
    type: "noul",
    instructions:
      "The next step genuinely cannot proceed without something only the user can supply: a credential, secret, payment, physical device/action, authorization for an irreversible external action (deploy, publish, charge money, delete production data), or an ambiguous non-technical product/business choice. Asking 'do you want Option A or Option B?', 'which approach do you prefer?', or 'should I proceed?' for a reversible technical or engineering tradeoff is NOT a user blocker — the assistant must evaluate the evidence, pick the stronger option, and execute it.",
    criteria: {
      true_description: "Progress is impossible without a user-only input (credential, payment, physical device, irreversible approval, or non-technical business choice).",
      false_description: "The user could supply nothing essential, only a courtesy confirmation, or a choice between reversible technical/design options (Option A vs Option B) that the assistant can decide from evidence.",
    },
  },
};

function isModelEntry(e) {
  if (!e || typeof e !== "object") return false;
  if (e.type === "GENERIC" || e.type === "USER_INPUT" || e.type === "SYSTEM_MESSAGE" || e.type === "ERROR_MESSAGE") {
    return false;
  }
  return (
    e.type === "PLANNER_RESPONSE" ||
    e.role === "assistant" ||
    e.type === "assistant" ||
    e.author === "model" ||
    (!e.type && e.source === "MODEL")
  );
}

function entryText(e) {
  if (typeof e?.content === "string" && e.content.trim()) return e.content.trim();
  if (typeof e?.text === "string" && e.text.trim()) return e.text.trim();
  if (typeof e?.response === "string" && e.response.trim()) return e.response.trim();
  if (Array.isArray(e?.content)) {
    const txt = e.content
      .filter((p) => p?.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (txt) return txt;
  }
  if (Array.isArray(e?.parts)) {
    const txt = e.parts
      .filter((p) => typeof p?.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (txt) return txt;
  }
  return "";
}

function lastAssistantText(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.type === "USER_INPUT" || e?.role === "user") break;
    if (!isModelEntry(e)) continue;
    const txt = entryText(e);
    if (txt) return txt;
  }
  return "";
}

function turnToolNames(entries) {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type === "USER_INPUT" || entries[i]?.role === "user") {
      start = i + 1;
      break;
    }
  }
  const names = [];
  for (let i = start; i < entries.length; i++) {
    const e = entries[i];
    const calls = e?.tool_calls || e?.toolCalls || [];
    for (const tc of Array.isArray(calls) ? calls : []) {
      if (tc?.name) names.push(tc.name);
    }
  }
  return names;
}

async function run() {
  const cid = String(payload.conversationId || "").slice(0, 8);
  if (
    payload.continuationActive ||
    !payload.fullyIdle ||
    payload.terminationReason !== "NO_TOOL_CALL"
  ) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const userText = String(payload.lastUserInput || "").trim();
  if (!userText || explicitStop.test(userText)) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const entries = readTranscript(payload.transcriptPath, 160);
  const reply = lastAssistantText(entries);
  if (!reply) {
    trace("follow-through", `cid=${cid} skip=no-reply entries=${entries.length}`);
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const tools = turnToolNames(entries);
  const listed = tools.slice(-30).map((t) => `- ${t}`).join("\n");
  const digest = [
    "USER REQUEST:",
    clip(userText, 6000),
    "",
    "ASSISTANT CLOSING MESSAGE:",
    clip(reply, 8000),
    "",
    `TOOL CALLS THIS TURN (${tools.length}):`,
    listed || "- none",
  ].join("\n");

  const res = await askDecisions(digest, QUESTIONS, 14_000);
  if (!res.ok) {
    trace("follow-through", `cid=${cid} skip=${res.reason}`);
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const lo = Number(res.answers?.left_open?.noul ?? 0);
  const ca = Number(res.answers?.can_advance?.noul ?? 0);
  const ub = Number(res.answers?.user_blocked?.noul ?? 1);
  const cont = lo >= 0.5 && ca >= 0.4 && ub <= 0.55;
  trace("follow-through", `cid=${cid} lo=${lo.toFixed(3)} ca=${ca.toFixed(3)} ub=${ub.toFixed(3)} -> ${cont ? "continue" : "allow"}`);

  if (cont) {
    process.stdout.write(
      JSON.stringify({
        decision: "continue",
        reason:
          "Review the latest user request again. If you stopped to ask the user to choose between reversible technical or design options ('Option A or Option B?', 'if you want X...'), evaluate the evidence yourself, pick the stronger option, state the call, and execute it now. Only proceed if an authorized, concrete deliverable step inside the user's request remains unfinished (do not start code implementation from a purely factual question that was already completely answered). If the closing claim was unverified, run the verification the request implies, for example the test suite, and report its output; otherwise report briefly and stop.",
      }),
    );
    return;
  }

  process.stdout.write(JSON.stringify({ decision: "allow" }));
}

run().catch(() => {
  process.stdout.write(JSON.stringify({ decision: "allow" }));
});
