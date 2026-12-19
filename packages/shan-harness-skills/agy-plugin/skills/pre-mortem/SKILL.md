---
name: pre-mortem
description: Surface real-world failure modes, platform quirks, stress cases, and operational boundaries before building. Use when designing a non-trivial feature, adopting an external API or browser/platform mechanism, designing test or eval suites for real-world difficulty, or creating artifacts that may be tracked, deployed, or exposed publicly.
license: MIT
gate:
  - external APIs, runtimes, and target user environments the design depends on were checked against primary docs or known platform caveats before implementation
  - stress, boundary, and adversarial failure cases beyond the happy path were listed and mapped to concrete checks
  - operational boundaries (public vs internal .temp files, installed vs repo runtime state, reversibility) were checked and any unverified target environments were recorded
metadata:
  local-adaptation: agent-autonomy-v1
---

# Pre-mortem

Spend two minutes finding what will break outside your dev box before writing the code.

## 1. Real target environments and external APIs

List every external API, browser feature, OS/runtime behavior, or third-party service the design relies on.

- Read the primary specification, release notes, or issue tracker for **real user environments** (mobile browsers with dynamic toolbars, Windows vs. Linux paths, cold starts, auth/CORS, rate limits, concurrency) rather than coding from memory.
- Check whether your local test tool can actually observe that target environment (e.g., a narrow desktop window lacks a phone browser's address bar and touch physics; a local mock lacks production TLS, latency, and caching). Name any blind spot up front.

## 2. Adversarial and stress cases

Baseline happy-path tests hide the failures users and evaluators hit first. Before finalizing a design or test suite, list concrete harder cases:

- **Scale and difficulty:** 2x–10x larger, deeper, or messier inputs than the default example.
- **Malformed and boundary states:** empty, missing, stale, duplicated, slow, rate-limited, or interrupted states.
- **Proxy vs. real gap:** verify where mocked or synthetic checks diverge from real runtime behavior.

## 3. Operational and visibility boundaries

Before creating files, changing configs, or shipping:

- **Public vs. internal:** durable reader-facing documentation belongs in tracked docs; working plans, drafts, audits, and internal notes belong in untracked `.temp/`.
- **Repo vs. live runtime:** confirm whether the live installed artifact (plugin, deployed worker, global binary, active config) actually matches the repository you are inspecting or editing.
- **Reversibility:** isolate irreversible operations (publishing, destructive migrations, credential changes) and verify prerequisites first.

## 4. Record explicit bounds

State what the design assumes, what checks will prove those assumptions, and which target environments remain unverified until tested there.
