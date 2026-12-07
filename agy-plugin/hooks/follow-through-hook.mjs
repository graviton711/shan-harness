import { askDecisions, clip, readStdinJson, readTranscript, trace } from "./common.mjs";

const payload = readStdinJson();
const explicitStop = /^(?:stop|pause|cancel|abort|dừng(?: lại| ở đây)?|tạm dừng|ngừng(?: lại)?|hủy(?: đi)?)[.! ]*$/iu;

const QUESTIONS = {
  left_open: {
    type: "noul",
    instructions:
      "In its closing message the assistant itself signals that some of the requested work is not finished: it lists unread files, unverified or unchecked items, 'open items', or offers to do a further step.",
  },
  can_advance: {
    type: "noul",
    instructions:
      "The unfinished step is explicitly inside the scope of the user's original request (not implementing code when the user only asked a question, explanation, or status check) and the assistant can carry it out with tools it already has.",
    criteria: {
      true_description: "A specific, authorized step remains inside the user's request and the assistant has everything needed to do it.",
      false_description: "Nothing concrete remains, the user only asked a question/explanation/status check that was answered, or the step leaves the original request's scope.",
    },
  },
  user_blocked: {
    type: "noul",
    instructions:
      "The next step genuinely cannot proceed without something only the user can supply: a credential, permission, payment, physical action, or a real choice between options the assistant cannot decide.",
    criteria: {
      true_description: "Progress is impossible without the user.",
      false_description: "The user could supply nothing essential, or only a courtesy confirmation.",
    },
  },
};

function lastAssistantText(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.role === "assistant" || e?.type === "assistant" || e?.author === "model") {
      if (typeof e.text === "string" && e.text.trim()) return e.text;
      if (Array.isArray(e.content)) {
        const txt = e.content
          .filter((p) => p?.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n")
          .trim();
        if (txt) return txt;
      }
      if (Array.isArray(e.parts)) {
        const txt = e.parts
          .filter((p) => typeof p?.text === "string")
          .map((p) => p.text)
          .join("\n")
          .trim();
        if (txt) return txt;
      }
    }
  }
  return "";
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

  const entries = readTranscript(payload.transcriptPath, 120);
  const reply = lastAssistantText(entries);
  if (!reply) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const digest = [
    "USER REQUEST:",
    clip(userText, 6000),
    "",
    "ASSISTANT CLOSING MESSAGE:",
    clip(reply, 8000),
  ].join("\n");

  const res = await askDecisions(digest, QUESTIONS, 10_000);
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
          "Review the latest user request again. Only proceed if an authorized, concrete deliverable step inside the user's request remains unfinished (do not start code implementation from a question or explanation request); otherwise report briefly and stop.",
      }),
    );
    return;
  }

  process.stdout.write(JSON.stringify({ decision: "allow" }));
}

run().catch(() => {
  process.stdout.write(JSON.stringify({ decision: "allow" }));
});
