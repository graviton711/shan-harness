import { readStdinJson, resolveTimeZone, trace } from "./common.mjs";

const input = readStdinJson();
const timeZone = resolveTimeZone();
const date = new Intl.DateTimeFormat("en-CA", {
  timeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

const message = [
  `## Date`,
  `Current date: ${date} (${timeZone}). Use it for time-sensitive claims; do not ask the user for today's date.`,
  ``,
  `## Skill router`,
  `At every stage of the task, check available skills and load any skill that improves the next step's result; re-check as work changes shape and reload after long execution stretches or before decision gates.`,
].join("\n");

trace("session-start", `cid=${String(input.conversationId || "").slice(0, 8)} date=${date}`);

process.stdout.write(
  JSON.stringify({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: message,
        },
      },
    ],
  }),
);
