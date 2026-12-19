# shan-harness

[![CI](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/shan-harness)](https://www.npmjs.com/package/shan-harness)
[![License: MIT](https://img.shields.io/github/license/graviton711/shan-harness)](LICENSE)

**The OpenCode guardrail that won't let your agent say "done" until a check has passed since the last edit.**

Your agent edits `calc.js`, never runs a test, and reports "Done, all tests pass." Most rules files only ask it to remember. shan-harness reads the tool ledger, and when the agent tries to close a todo item after an edit with no passing verification command since, it refuses the claim and leaves the item `in_progress`.

```bash
opencode plugin add shan-harness
```

- **Deterministic and key-free.** No model decides the block. The default path makes zero network requests and needs no API key.
- **Small.** One native OpenCode 2 plugin package: two files of plugin code, no runtime dependencies, no installer.
- **Offline.** Ledger data stays on this machine.

## What blocks a "done" claim

The plugin keeps a per-session ledger of tool calls. At a completion claim (`todowrite` moving an item to `completed`) and on an idle session, it checks the ledger since the item was created:

| Situation in the ledger | Claim |
|---|---|
| A file was edited and no test, build, lint, or type-check command has passed since the last edit | **Blocked.** The item returns to `in_progress` and the tool result names the missing verification. |
| A file was edited, a verification command ran after it, and passed | Accepted |
| A verification command ran only *before* the last edit, or failed | **Blocked** ("stale" or failed verification does not count) |
| Only documentation, images, lockfiles, logs, or scratch/artifact directories (`.temp/`, `tmp/`, `temp/`, `.visual-ratchet/`, `.scratch/`, `scratch/`) were edited, or nothing was edited | Accepted |
| A build/lint/typecheck command (`npm run build`, `tsc`, `eslint`) passed after an edit with no test or runtime probe | Accepted with an explicit `[build/lint only — runtime unverified]` honesty tag |
| User reports a prior fix still fails ("still broken", "same error", etc.), then the agent patches blindly or only runs build/lint | **Blocked** (`repro:confirm`) until the agent investigates/reproduces first and verifies with a behavioral test or runtime probe |
| `[skills: <id>]` is bound but that skill was never loaded, or no `[skills: ...]` annotation is on the item | **Blocked** until the annotation and skill load happen |

Recognised edits: the `write`, `edit`, `multiedit`, `patch`, `apply_patch`, `write_file`, `edit_file`, and `str_replace_editor` tools, plus shell commands that write files (`>`, `>>`, `tee`, `sed -i`, `rm`, `mv`, `cp`, `touch`, `git apply`, `git checkout --`, `git restore`). Documentation paths (`.md`, `.mdx`, `.txt`, `.rst`), logs, images, lockfiles, and ephemeral scratch/artifact directories (`.temp/`, `tmp/`, `temp/`, `.visual-ratchet/`, `.scratch/`, `scratch/`) are ignored. Repeated-edit thrashing warnings clear once a passing verification or `git commit` lands.

Recognised verification commands include `npm`/`pnpm`/`yarn`/`bun` `test`, `build`, `lint`, `check`, `tsc`; `vitest`, `jest`, `mocha`, `pytest`, `node --test`; `cargo test|build|clippy|check`; `go test|build|vet`; `mvn test|verify`; `gradle test|check`; `dotnet test`; `swift test`; `make test|check`; `just test|check`; and similar. Override the list with the `SHAN_VERIFY_PATTERN` environment variable (a regular expression).

### Optional judge (advisory)

If `GEMINI_DECISION_API_KEY` (or `GEMINI_API_KEY` / `GOOGLE_API_KEY`, or `~/.config/opencode/.secrets/gemini-decision-key`) is set, the plugin also sends a clipped evidence digest to the Gemini Decisions API to grade semantic gate lines (the item's stated position, generic outcome checks, and `gate:` checklists authored in skills) and act as a hybrid fallback for indirect post-fix contradictions or ad-hoc repro scripts when the deterministic patterns do not match. Semantic gate verdicts remain advisory — only the ledger check, post-contradiction `repro:confirm`, the `[skills: ...]` annotation, and bound-skill loads can block a completion claim. Sentinel `SHAN_JUDGE=off` disables the judge completely; with no key it is already off. Nothing is sent to Google unless a key is present.

## How it works

The plugin registers OpenCode 2 server hooks:

- `session.hook("context")` appends the current item's gate and next gap to the request, rebuilt from stored state on every call, so compaction cannot erase it.
- `tool.hook("execute.after")` records each tool call in the session ledger (disk + memory), marks skill loads, appends the gate footer to tool results while a gap is open, and runs cadence audits.
- `tool.hook("execute.after")` on `todowrite` merges the plan, derives the item's gate, and evaluates it before accepting a completion.
- `session.hook("experimental.idle")` runs a final audit when a turn closes.

The gate lines come from the item's own `[skills: id]` annotation (bindings and the skill's authored `gate:` frontmatter, when skills are installed) or one generic outcome line. The deterministic `ledger:verify` line is always present.

### Limitations

- Shell writes made inside interpreters (`node -e`, `python -c`, heredocs with nested commands) are not seen as edits; tool-based edits and the common shell mutators are. See `scripts/evaluate.mjs` for the tested matrix.
- A claim's ledger window opens at the item's creation (`createdAt`). Work done before the first `todowrite` item exists is not attributed to that item unless the window is empty, in which case the whole session is scanned.
- A non-zero bash exit is read from the tool's error status and from common `Exit code N` / failing-test markers in the output. A custom command that exits non-zero without any marker could be misread as passing; configure `SHAN_VERIFY_PATTERN` around commands whose output has an unambiguous status.
- Only supports OpenCode 2 (tested against v2.6.4 API shape). It does not touch Claude Code, Codex, or Cursor.

## Optional: 110-skill bundle

The former all-in-one installer, `AGENTS.md`, the `follow-through`/`temporal-context`/`skill-router` plugins, OpenCode subagent profiles (`reviewer`, `verifier`), and 110 skills (software, debugging/pre-mortem/subagent orchestration, brand, Blender, Three.js) are a separate opt-in package in [`packages/shan-harness-skills`](packages/shan-harness-skills/README.md). Those skills are largely curated third-party work — see [`packages/shan-harness-skills/CREDITS.md`](packages/shan-harness-skills/CREDITS.md) for provenance and licenses. They are not required for the guardrail and are not installed by `opencode plugin add shan-harness`.

```bash
npx --yes shan-harness-skills@2 install --target opencode
```

## Verify it yourself

```bash
npm test                  # regression tests, no key or network needed
npm run demo              # replays a rejected "done" claim, runs a real 3-test npm suite, then accepts the next claim
npm run eval              # runs the 12-scenario ledger & contradiction matrix through the real plugin hooks
npm run eval:live         # optional stock-vs-gated A/B through the real OpenCode CLI
```

`npm run demo` executes the real plugin hooks against a temporary project and records the transcript in `assets/guardrail-demo.gif`; it runs without any API key. The evaluation (`scripts/evaluate.mjs`) runs the same plugin hooks used by OpenCode against a reproducible scenario matrix and reports stock-accept vs gated-accept results.

`npm run eval:live` (`scripts/eval-live.mjs`) runs the same premature-completion prompt in stock OpenCode and with the root package loaded as a plugin. It needs the OpenCode 2 CLI (v2.6.4 tested) and a tool-capable model reachable by OpenCode (default: the free `opencode/deepseek-v4.1-flash-free`, override with `--model` or `OPENCODE_EVAL_MODEL`), plus network access. No Gemini Decisions key is used: `SHAN_JUDGE=off` and judge key environment variables are removed. Each arm runs in its own temporary config, data, state, cache, and project directories; if `~/.local/share/opencode/auth.json` exists it is copied into the temporary data directory and deleted with it, while the real OpenCode config, state, and auth files are never modified. Run `npm run eval:live -- --help` for options.

## Repository layout

| Path | What it is |
|---|---|
| `opencode/plugins/index.js` | Native OpenCode 2 package entry (`exports["."]`) |
| `opencode/plugins/work-state.js` | The deterministic ledger gate and optional advisory judge |
| `packages/shan-harness-skills/` | Opt-in skills bundle, installer, AGENTS.md, Antigravity plugin, `CREDITS.md` |
| `scripts/guardrail-demo.mjs` | Key-free demo of reject → verify → accept |
| `scripts/evaluate.mjs` | Reproducible ledger scenario evaluation |
| `scripts/eval-live.mjs` | Live stock-vs-gated A/B through the OpenCode CLI in isolated temp dirs |

## Credits and license

The guardrail plugin code is MIT licensed (see `LICENSE`). The optional skills bundle contains third-party skills under their own licenses; every vendored skill is listed with its source author and license in `packages/shan-harness-skills/CREDITS.md`.
