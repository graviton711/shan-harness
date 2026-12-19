---
name: subagent-orchestration
description: Keep the main session lean and parallelize work using isolated subagents. Use when exploring many files or logs, running 2 or more independent tasks or bug hypotheses in parallel, executing a multi-step plan with fresh worker contexts, or getting an unbiased fresh-context review or independent verification.
license: MIT
gate:
  - heavy exploration, parallel independent workstreams, or fresh-context review were delegated to subagents with scoped briefs returning compact digests
  - the parent session reconciled subagent outputs, checked for overlapping edits, and ran final verification after integrating
metadata:
  local-adaptation: agent-autonomy-v1
---

# Subagent orchestration

Keep the parent session as a thin controller so its context stays sharp and avoids compaction spirals. Delegate noise, parallelism, and fresh-context critique to child sessions.

## 1. When to delegate vs. stay direct

| Situation | Action | Role (OpenCode / Antigravity) |
|---|---|---|
| Reading >5 files, mining logs/DBs, mapping unfamiliar modules | Delegate — return compact digest with file:line | `explore` / `research` |
| 2+ independent modules, bugs, or competing hypotheses | Dispatch all in **one turn** in parallel | `general` or `explore` / `self` or `research` |
| Multi-slice plan where each slice has clear boundaries | Fresh worker per slice, then review | `general` + `reviewer` / `self` |
| High-stakes diff, design pre-mortem, or failed-fix re-diagnosis | Fresh-context adversarial critic | `reviewer` / `research` |
| Noisy test suite, reproduction probe, or stress run | Isolated verifier returning observed pass/fail | `verifier` / `self` |
| Quick 1–3 file edit, tightly coupled same-file work, or sequential step needing prior result | **Stay direct** in main session | main session |

Subagents save wall-clock time and parent context, not always raw total tokens (each child pays a cold-start prompt). Skip delegation for trivial 1–2 tool lookups.

## 2. Brief contract (every subagent prompt)

Every delegated brief must contain four items so the child succeeds in one pass:

1. **Exact goal:** one concrete question, defect, or deliverable slice.
2. **Scope boundary:** exact files/directories owned (strictly disjoint when multiple writers run in parallel).
3. **Evidence bar:** exact command, check, or primary-source proof expected.
4. **Return format:** concise digest (file paths + line numbers, findings in severity order, or pass/fail output) — never raw log dumps.

## 3. Turn-1 fan-out and parallel writer isolation

- **Decompose before reading:** when a request spans >1 module, >5 files, or multiple independent questions/checks, split it in turn 1 and launch all independent subagents in the **same assistant turn** (OpenCode `subagent` tool `{agent, description, prompt}`; Antigravity `invoke_subagent`). Sequential turns serialize execution and waste wall-clock time.
- **Disjoint files vs. worktree isolation:** read-only subagents (`explore`, `reviewer`, `verifier`) can run freely in parallel. For parallel writers in OpenCode (where `general` shares one working copy):
  - If write scopes are strictly disjoint files with no shared build step, assign each worker its exact file list.
  - If parallel writers may collide on shared files, lockfiles, or build/test outputs, isolate each writer in a temporary git worktree (`git worktree add .temp/wt-<slice> HEAD`), pass that absolute path as its working directory in the brief, merge or apply results back, run integrated verification, and clean up (`git worktree remove`). On Antigravity, set `Workspace: "share"` or `"branch"` instead.
- Never nest subagents inside subagents; only the parent coordinates.

## 4. Integration and verification (parent owns the final check)

When subagents return:

1. Reconcile findings and check `git diff` / `git status` for conflicting edits or missed edge cases.
2. Run the final build/test/behavioral verification in the integrated workspace — never trust a child's isolated claim without checking the merged state.
3. For visual/UI comparative judgment of screenshots, read images directly in the parent session rather than delegating subjective visual taste.
