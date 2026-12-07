---
name: self-goal
description: Turn a very long objective into a self-driving loop the agent can resume without the user typing /goal. Use when a task spans many turns, hours, or sessions; when the user says "keep going until done"; or when the work needs a standing objective that survives context compaction.
license: MIT
metadata:
  local-adaptation: agent-autonomy-v1
---

# Self-goal for long-horizon work

OpenCode's `/goal` is a client command: it injects a synthetic objective and a reviewer that re-prompts the agent when a turn ends short. The API exposes no goal endpoint, so the agent cannot call `/goal` itself. It can reproduce the mechanism with two parts: a goal file on disk and an automation that re-prompts the session.

## 1. Write the goal file

Create `GOAL.md` in the project root. It is the memory that survives compaction, restarts, and model switches.

```md
# Goal: <one line>

## Objective
<what must be true when this is done>

## Acceptance
- [ ] observable check 1 (command, URL, test name, file)
- [ ] observable check 2

## Non-goals
<what is explicitly out of scope>

## Plan
1. <slice>
2. <slice>

## Progress
- YYYY-MM-DD HH:MM — <what landed, evidence>

## Blockers
<only what needs a human: payment, 2FA, a credential that exists nowhere>
```

Acceptance items must be observable from outside: a passing test, a rendered page, an HTTP response, a file. "Looks good" is not acceptance.

## 2. Work in slices

One slice per turn. After each slice: verify with evidence, append to Progress, commit if the repo uses git. Never mark a slice done without the command output or screenshot that proves it.

## 2b. Scope ledger

For platform- or business-sized goals, maintain `docs/SCOPE.md` as the only definition of done. Every item is `built` (implementation evidence: route + surface + live check) or `open` (deferred, with the turn number). There is no third state: "measured-closed with reasons" is not a completion. A turn budget ends the turn; it never closes an item — deferred items reopen at the next turn. The spec drives the build: never edit a status to match what was built; a status change is an explicit decision recorded in the ledger with a reason. Read the ledger at the start of every turn; update it at the end.

## 3. Arm the loop

Use the `automation` tool with a prompt action aimed at this session, every 20–30 minutes:

```
Continue the active goal in <absolute repo path>/GOAL.md.

1. Read GOAL.md and the last Progress entries.
2. Take the next unfinished slice. Do not repeat finished work.
3. Verify it with the acceptance check and show the evidence.
4. Update Progress. If every acceptance item passes, write "DONE" at the top of GOAL.md and stop.
5. If blocked on something only the user can provide, state the failing command and its output, then stop. Without a command and its output it is not a blocker: keep working.

Do not ask what to do next. Do not restate the whole plan.
```

Rules for the loop:
- Cap it: at most 8 runs or 4 hours unless the user raised the cap; pass the run count in the automation prompt so the agent can stop itself.
- The loop must be able to end. Every run checks whether acceptance is met or the budget is spent.
- If the session model cannot read images, visual verification must still happen through extracted evidence (`document.body.innerText`, computed styles, mojibake check on served text), and the report must say which surfaces were verified this way. If a vision-capable model is configured, switch to it for the screenshot step instead of skipping the look.
- The loop reports, it does not chat. No "continuing" messages to the user unless a real blocker appears.
- One automation per goal. Delete it when the goal completes or the user says stop.

## 4. Why not rely on the reviewer

The `/goal` reviewer only exists inside that client feature. Without it, the agent is the reviewer: each automation run must attack the last turn's claim before continuing. If a slice's evidence does not hold, the next run fixes it instead of moving on.

## Failure modes

- Goal file with no observable acceptance: the loop never ends, or ends on a false claim.
- Progress log that records intentions instead of evidence: the next run repeats work or trusts a lie.
- Unlimited runs: a stuck agent burns tokens for hours. Always cap.
- Arming the loop before the first slice works: the automation inherits an empty plan and spins.
