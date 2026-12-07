---
name: acquire-codebase-knowledge
description: Map and maintain evidence-backed project documentation for human reviewers and coding agents. Use when asked to document current architecture, refresh module READMEs, onboard into a codebase, or identify architectural weaknesses. Keep docs beside their owning modules and connect them with a concise system overview.
license: MIT
compatibility: OpenCode; Python 3.8+ and git for the optional discovery scanner.
metadata:
  upstream: github/awesome-copilot
  upstream-commit: 96543145e9cb97711020b57b9d88f968062c4fc7
  upstream-version: '1.3'
  local-adaptation: 'module-readme-v1'
---

# Acquire Codebase Knowledge: module documentation

Document the architecture that actually exists so humans and agents can review what works, what is missing, and which problems merit investigation. Follow repository instructions and preserve its language and useful editorial choices.

## Output locations and ownership

- Discover existing documentation before creating files. Each fact has one owning document; link to it from other pages.
- Put module documentation at the existing module README, normally `src/<module>/README.md` (including nested package paths such as `src/zaic/ingest/README.md`). Choose meaningful responsibility boundaries, not every directory.
- Maintain the existing system architecture document, normally `docs/architecture.md`, as a short entry point: module map, main end-to-end data flow, cross-module interfaces, and links to module READMEs.
- Maintain `docs/concerns.md`, or the existing equivalent, for prioritized cross-module weaknesses. Keep module-specific limitations in the owning README and link to them; avoid duplicate issue inventories.
- Fold stack, conventions, integrations, and testing information into their existing owning pages. Create separate pages only when the material warrants them.
- The seven upstream templates are investigation checklists, not a requirement to create seven files. Do not create `docs/codebase/` merely because upstream examples name it.
- An existing documentation target takes precedence. Update it in place; do not replace useful content with a generic template.

## Workflow

1. Define scope and review existing root instructions, module READMEs, architecture pages, and plans. Identify current claims separately from intended design.
2. Survey code, configuration, tests, imports/callers, and entry points. When useful, run `python <absolute-skill-path>/scripts/scan.py --output <temporary-scan-path>` from the project root. Keep raw scan output temporary unless requested.
3. Use [inquiry-checkpoints](references/inquiry-checkpoints.md) to guide questions. Use [stack-detection](references/stack-detection.md) only for ambiguous stacks. Treat scanner results as leads to verify, not architectural conclusions.
4. Trace representative end-to-end paths, including boundaries, state/artifacts, error handling, and fallbacks. Inspect implementations and callers before claiming behavior. Widen the investigation when an important path is unresolved.
5. Update the relevant module README and connect it to the system architecture overview. Address only the requested scope; do not create placeholder pages for uninvestigated modules.
6. Record material weaknesses with evidence and practical impact. Rank by impact on the project's stated goals. Label hypotheses and proposed solutions explicitly.
7. Verify claims, links, diagrams, and commands; report what was inspected or executed and what remains uncertain.

## Module README content

Use the sections that help understand this module, adapting existing headings:

- Responsibility and boundaries: what it owns and important exclusions.
- Inputs/outputs and interfaces: public entry points, consumers, key schemas/artifacts, ownership/lifecycle when relevant.
- Current workflow: how data/control moves through the implementation; a small Mermaid diagram only if it improves understanding.
- Dependencies and integration: why another module is needed and the contract between them.
- Current capabilities and limitations: distinguish implemented behavior, validated behavior, unverified behavior, and planned work. A symbol or configuration entry alone does not prove an operational feature.
- Important design decisions and constraints: explain the why only when supported by repository evidence; otherwise mark it unknown.
- Verification: relevant test/CLI paths and what they cover. Say which commands were actually run. Do not invent results or thresholds.

Keep it brief enough for review. Omit empty sections, exhaustive symbol lists, copied code, and prose that merely restates obvious signatures. Move detailed material beside the module and link it from the README when needed.

## Evidence and uncertainty rules

- Support non-trivial current-state claims with concrete file/symbol/config/test references. Use stable relative links and symbol names; line numbers are optional and must be checked when used.
- Link a nearby evidence reference or use a concise evidence list. Do not add a citation to every obvious sentence.
- Separate confirmed behavior from plausible inferences. Mark unknowns explicitly; ask the user only when intent materially blocks the requested work and cannot be established from available evidence.
- Compare intent documents with actual code. Describe divergences without silently turning desired design into implemented behavior.
- Keep proposals and historical decisions distinct from current architecture. Documentation-only work does not authorize implementation changes.
- For a confirmed weakness: describe the observed condition, evidence, practical impact, existing mitigation, and next verification or action. For a suspected weakness: state the hypothesis and cheapest useful test.
- Churn, file size, TODO comments, and missing tests are signals to investigate; none alone proves fragility, poor performance, a bug, or a security defect.
- Missing a tool or configuration is not automatically a weakness. Evaluate the consequence against the project's goals and constraints.
- Source inspection does not demonstrate runtime correctness. Do not report a test as passed merely because its source exists.

## Maintenance

When implementation is authorized, update affected documentation before code as required by the project's docs-first workflow, clearly marking planned behavior. After implementation, reconcile docs with the actual result. Do not describe a planned change as already present.

For refreshes, use diffs to find affected owners, then inspect the current code and cross-module consumers. Remove or correct stale claims; preserve accurate content. Revalidate links after renames.

## Completion criteria

- Relevant module README(s) describe current behavior and known limitations with evidence.
- Architecture overview links to the owning module docs and agrees with their interfaces.
- Material concerns distinguish confirmed findings from hypotheses and explain impact.
- No invented behavior, test results, empty boilerplate, or conflicting duplicate descriptions.
- Verification scope and remaining unknowns are stated precisely.

Upstream resources remain in `assets/`, `references/`, and `scripts/`. `.upstream/SKILL.md` preserves the original instructions for update review; the workflow above replaces its fixed seven-file output contract.
