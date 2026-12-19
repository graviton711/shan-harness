---
name: empirical-limits
description: Treat every documented, third-party, or assumed cap as a hypothesis and measure it with a bounded experiment before designing around it. Use when a plan depends on a number (concurrency, quota, timeout, size, rate), when a figure comes from documentation or a blog you cannot verify, or when the system may behave better, or worse, than its description says.
license: MIT
gate:
  - a bounded probe experiment was executed against the real target resource to measure the assumed limit
  - the observed limit, degradation behavior, and experimental conditions were recorded and throwaway probe resources were cleaned up
metadata:
  local-adaptation: agent-autonomy-v1
---

# Empirical limits

A limit you did not measure is a guess wearing a citation. Most caps come from vendor documentation (often stale), one third-party measurement (often one account, one week), or folklore. Designing around a wrong cap is expensive in both directions: it hides capacity you already own, or it crashes into a wall in production.

## Belief ledger

Before a design depends on a number, write down: the number, who claims it, where you read it, when it was measured, and how sure you are.

- **Published**: the vendor states it, with a date.
- **Measured**: someone ran an experiment, with a method you can inspect.
- **Assumed**: nobody said it; it was inferred from behavior.

Only the first is safe to hard-code. The other two get probed when the design depends on them.

## Probe design

- One variable per probe. One probe answers one question.
- Use a throwaway resource, never shared or production state. A probe that damages a tenant's kernel, dataset, or account is not a probe.
- Send the smallest request that could hit the boundary, then read the error text. Vendors usually name the real cap ("Maximum ... session count of N reached"); a refusal is the cheapest possible answer.
- Expect three outcomes: refused (the cap is real, maybe lower), accepted (the cap is higher or absent), accepted-then-degraded (the real cost is latency, throttling, or a silent drop). The third is the dangerous one: measure success *and* what it cost.
- Stop at the first hard refusal. That is the answer; do not hammer.
- Clean up: stop what you started, delete what you created, leave the system as you found it.

## Measured is not durable

A probe tells you what happened once, on one account, one day, on one version. Record the date, account, region, and version with the result. Re-probe when the design depends on the number and the vendor has shipped since. A measured limit is evidence with a shelf life, not a law.

## Numbers this project depends on

- Kaggle session and concurrency caps: third-party measurements; the API surfaces a refusal that names the cap, so one extra push is the test.
- Dataset quota, mount timing, tunnel concurrency: partly documented, partly inferred, all probeable.
- The agent's own runtime limits (context, tool timeouts, rate limits): observable by trying and reading the error.

## Prior art, and the gap

Adjacent skills already exist; know them before reinventing:

- **Attest** (aibot88): adversarial probing of *specs* with probe IDs and minimum counts. Targets spec gaps and acceptance criteria, not a live system's real cap.
- **Red Team Thinking** (tjboudreaux): hypothetical attack scenarios. Its own FAQ says it does not perform real testing.
- **falsify-the-problem**: challenges the problem formulation, then stops before execution.
- **popper-probe**: turns a vague hypothesis into a falsifiable claim on paper.
- **assumption-mapping** (qai.io): ranks assumptions by importance and evidence, with no probe.

None of them requires running the smallest real request against the live system and reading the refusal. That execution step is the whole point here. Take from them: one probe ID per hypothesis (Attest), a stated falsifier before you run (popper-probe), evidence ranking per assumption (assumption-mapping).

Before probing, write the falsifier: the observation that would change the decision. If no observation could change it, the probe is theatre.

## Anti-patterns

- Designing a product around a number from a blog post.
- Probing on production because it is faster.
- Concluding "no limit" from one success.
- Probing in a way that evades a control protecting other people's systems; test claimed capability limits, not someone else's authorization.