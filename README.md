# shan-harness

[![CI](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/graviton711/shan-harness)](https://github.com/graviton711/shan-harness/releases/latest)
[![License: MIT](https://img.shields.io/github/license/graviton711/shan-harness)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)

**Your coding agent forgets the plan after compaction and calls work done before the evidence exists.**

shan-harness is an agent harness for [OpenCode](https://opencode.ai) and Antigravity (`agy`). It keeps the current todo, its skill gates, and the evidence behind each completion claim in the model's context, so a long session does not end on a claim the tool log cannot support.

```bash
npx --yes --allow-git=root github:graviton711/shan-harness install
```

Node 20 or newer. The command includes `--allow-git=root` because npm 12 blocks git dependencies by default; npm 11.9 and newer accept the flag, and npm 11.8 and older do not need it. It defaults to `--target both` and installs the OpenCode bundle and the Antigravity plugin. If `npx shan-harness` resolves to an older published release, use the GitHub command above; it installs the current default branch.

![The work-state gate rejects a completion claim, then accepts it after npm test runs](assets/guardrail-demo.gif)

The animation is rendered from [`scripts/guardrail-demo.mjs`](scripts/guardrail-demo.mjs), which runs the real `work-state` hook against the live Decisions API. It plans a fix for `subtract(a, b)`, edits `calc.js`, and claims the item complete. The log has an edit but no test run, so the gate rejects the claim and keeps the item open. The verification step then runs a real three-test Node suite in a temporary directory, and the second claim is accepted after those 3 tests pass. Re-run the script to get fresh gate responses; the audit scores vary between runs.

## Why long sessions fail

A todo written into the system prompt sits near the start of a long context. When the model picks its next action, the most recent tool result carries more weight, and after compaction the todo may be gone.

Agents stop early in two other ways. They treat a baseline check as the end of an open-ended improvement goal, and they offer the next step instead of doing it. A message such as "Done, all tests pass" is accepted from chat text even when no test command appears in the log.

The guardrails change what the model sees when it reads a request, and what happens when it tries to close a turn.

## What the guardrails do

- `work-state` keeps the active todo and its skill gate in the request and in tool-result footers. An item binds skills with `[skills: id, ...]` or `[skills: none]`. A skill's `gate:` frontmatter becomes the completion checklist. When the model claims an item is complete, the gate compares the claim with the tool log and leaves unmet items `in_progress`.
- `follow-through` runs when a turn ends. If work inside the user's request remains and the assistant can continue with its current tools, it injects one concrete next step instead of ending the turn. A closing claim without the verification the request implies is treated as unfinished. It also keeps judging a turn whose original user message was removed by a mid-turn compaction.
- `temporal-context` and `skill-router` inject the current date and the standing skill-loading rule into every request, then re-name the skills used before a compaction so they can be reloaded.

Both audit plugins fail open. Without a decision key or with the API unreachable, the turn proceeds unchanged.

A footer carries the current state after the planning message has scrolled away:

```text
⟨work 2/7 · gate 1/2 · audited 28s ago · next: state the position in the item⟩
```

## Install

The default install targets both runtimes. To install one:

```bash
npx --yes --allow-git=root github:graviton711/shan-harness install --target opencode
npx --yes --allow-git=root github:graviton711/shan-harness install --target agy
```

The OpenCode installer writes 107 skills, `AGENTS.md`, four plugins, and one command to `~/.config/opencode`. It creates `opencode.json` from the bundled template only when the file does not exist, and it never touches `.secrets/`. Each file synced into the OpenCode config directory is recorded with its SHA256 in `<dest>/.harness-manifest.json`, along with the install scope.

Files that are overwritten or pruned are copied to `<dest>/.harness-backup/<timestamp>/` first. On later installs, a stale managed file is pruned only while its current hash matches the manifest. A stale file you edited after install is kept and dropped from the manifest, so a prune cannot remove your changes. A modified managed file that is still in the bundle is overwritten, and the old copy is saved in the backup directory.

For Antigravity, the installer runs `agy plugin install ./agy-plugin`. When `agy` holds a directory lock on Windows, it syncs the plugin files in place. With no `agy` on `PATH`, it copies the bundle to `~/.gemini/config/plugins/shan-harness`.

### Install options

| Flag | Effect |
|---|---|
| `--target opencode\|agy\|both` | Which runtime to install to (default `both`) |
| `--dest <opencode-dir>` | OpenCode config directory (default `~/.config/opencode`) |
| `--project <dir>` | Also write `AGENTS.md` into a project directory; cannot be combined with `--plugins-only` |
| `--plugins-only` | OpenCode-side install of only the four guardrail plugins |
| `--dry-run` | Report what would change without writing |
| `--no-backup` | Skip `.harness-backup/` copies |
| `--skip-mcp` | Do not install or wire the `@opencode/browse` MCP server |

`--plugins-only` skips skills, commands, agents, `AGENTS.md`, `opencode.json`, and MCP setup. Other files under the OpenCode directory stay untouched, and an existing `opencode.json` is not changed. With `--target both`, the Antigravity bundle still installs.

## Commands

`pack` copies `plugins/`, `agents/`, and `commands/` from `~/.config/opencode` (excluding `.secrets/`, `node_modules/`, and `.git/`) and writes `AGENTS.md` into this repository. It writes a minimal `opencode.template.json` with placeholders for the browse binary and home directory, rebuilds `agy-plugin/rules/AGENTS.md`, and flattens nested skills into `agy-plugin/skills/`. Duplicate skill ids stop the pack with an error.

`uninstall` reads the manifest and works in this order:

- Backups under the OpenCode destination are restored oldest first, which returns the files that existed before the first harness install. A backup is restored only when the current file is missing or still matches the manifest hash.
- Managed files without a backup are removed when their current hash matches the manifest.
- A managed file you edited is kept and reported as modified.
- The manifest and empty backup directories are removed.
- `opencode.json` is not in the manifest, so it stays. Antigravity uses `agy plugin uninstall shan-harness`, or removes `~/.gemini/config/plugins/shan-harness` when `agy` is not installed.

Use `uninstall --dry-run` to see the plan before anything is removed:

```bash
npx --yes --allow-git=root github:graviton711/shan-harness uninstall --dry-run
npx --yes --allow-git=root github:graviton711/shan-harness uninstall
```

`doctor` checks installed skills, plugin and hook syntax, decision-key presence in both runtimes (without printing values), and runs `agy plugin validate` when `agy` is installed.

## Audit cost, latency, and model

Two guardrails send decision requests: `follow-through` when a turn goes idle, and `work-state` when an item is claimed complete. Each request goes to the Gemini Decisions API and asks a small set of typed yes/no questions. `follow-through` sends the user request, the closing message, and the names of tool calls. `work-state` sends the todo item, its gate criteria, and the indexed tool log with sampled inputs and outputs. Both plugins clip long text before sending it.

| Measurement | Value |
|---|---|
| Model | `gemini-decision-1` |
| Trial | one `node scripts/guardrail-demo.mjs --json` run, 2026-12-14 |
| Latency | 537 to 691 ms per call |
| Input tokens | 678 to 769 per call |
| Output tokens | 0 |
| Published price | $0.10 per 1M input tokens (Gemini API pricing, checked 2026-12-14) |
| Cost at the measured size | under $0.00008 per call |

The model returns calibrated probabilities and generates no output tokens. Decision requests time out after 25 s in `follow-through` and 8 s in `work-state`. A missing key or an unavailable API leaves the turn unchanged.

The model id is a source constant, not a setting. `DECISION_MODEL` is defined in `opencode/plugins/follow-through.js`, `opencode/plugins/work-state.js`, and `agy-plugin/hooks/common.mjs`. There is no environment variable for it. To use another model, change the constant in a clone and install from that clone; editing an installed copy is overwritten by the next install.

The key is read from `GEMINI_DECISION_API_KEY`, then `GEMINI_API_KEY`, then `GOOGLE_API_KEY`. OpenCode also reads `~/.config/opencode/.secrets/gemini-decision-key`; Antigravity checks that file and `~/.gemini/config/.secrets/gemini-decision-key`. The audit endpoint is `https://generativelanguage.googleapis.com/v1beta/decisions`.

## Bundled agent skills

The same 107 skills install to both runtimes, one directory per skill id.

| Category | Count | What the skills cover |
|---|---:|---|
| Software delivery | 21 | Specs, planning, TDD, code review, debugging, verification, git |
| Product and business | 14 | Business models, market sizing, pricing, GTM, growth |
| Brand and marketing | 17 | Brand strategy, naming, voice, landing pages, SEO, logo design |
| Design and frontend | 11 | UI polish, motion, accessibility, adversarial UI testing, visual comparison |
| Writing and research | 4 | Deep research, humanizing prose, doc cleanup, Obsidian notes |
| LLM applications | 8 | RAG, embeddings, hybrid search, LangChain, evaluation, prompt patterns |
| Blender and 3D | 8 | Modeling, materials, lighting, cameras, look development, rendering |
| Three.js and real-time graphics | 24 | Procedural geometry, materials, atmosphere, oceans, shadows, clouds, VFX |

<details>
<summary>All 107 skill ids</summary>

Software delivery: `acquire-codebase-knowledge`, `bug-report`, `charter-exploration`, `code-review-and-quality`, `code-simplification`, `doc-cleanup`, `docs-writing`, `doubt-driven-development`, `empirical-limits`, `explore-software`, `git-commit-push`, `incremental-implementation`, `live-verification`, `orient-to-software`, `planning-and-task-breakdown`, `self-goal`, `spec-driven-development`, `test-driven-development`, `testing`, `using-agent-skills`, `writing-for-agents`.

Product and business: `business-model`, `create-business`, `evaluating-startup-ideas`, `founder-competitors`, `founder-pricing`, `grow-business`, `gtm-strategy`, `ideal-customer-profile`, `improve-business`, `market-sizing`, `monetization-strategy`, `north-star-metric`, `positioning-angles`, `pricing-strategy`.

Brand and marketing: `audience-research`, `brand-context`, `brand-guidelines`, `brand-identity`, `brand-naming`, `brand-positioning`, `brand-story`, `brand-strategy`, `brand-voice`, `competitive-battlecard`, `direct-response-copy`, `first-screen-check`, `landing-page`, `logo-design`, `png2svg`, `seo-content`, `site-audit`.

Design and frontend: `adversarial-ux-test`, `angry-user-simulator`, `contact-sheet`, `dream-loop`, `emil-design-eng`, `impeccable`, `motion-design`, `paas-product-grammar`, `ui-animation`, `ui-test`, `visual-ratchet`.

Writing and research: `anti-defensive-writing`, `deep-research`, `humanizer`, `obsidian-vault`.

LLM applications: `llm-application-dev-embedding-strategies`, `llm-application-dev-hybrid-search-implementation`, `llm-application-dev-langchain-architecture`, `llm-application-dev-llm-evaluation`, `llm-application-dev-prompt-engineering-patterns`, `llm-application-dev-rag-implementation`, `llm-application-dev-similarity-search-patterns`, `llm-application-dev-vector-index-tuning`.

Blender and 3D: `archviz`, `blender-director`, `blender-modeler`, `camera-cinematography`, `lighting`, `lookdev`, `materials`, `rendering`.

Three.js and real-time graphics: `threejs-atmosphere-aerial-perspective`, `threejs-bloom`, `threejs-camera-direction`, `threejs-exposure-color-grading`, `threejs-image-pipeline`, `threejs-parallax-occlusion-mapping`, `threejs-precipitation-surfaces`, `threejs-procedural-animation`, `threejs-procedural-architecture`, `threejs-procedural-fields`, `threejs-procedural-geometry`, `threejs-procedural-materials`, `threejs-procedural-planets`, `threejs-procedural-vegetation`, `threejs-procedural-vfx`, `threejs-raymarched-space-effects`, `threejs-screen-space-ambient-occlusion`, `threejs-shadow-systems`, `threejs-skill-router`, `threejs-spectral-ocean`, `threejs-temporal-surfaces`, `threejs-visual-validation`, `threejs-volumetric-clouds`, `threejs-water-optics`.

</details>

## OpenCode and Antigravity

| Capability | OpenCode (`opencode/plugins/`) | Antigravity (`agy-plugin/hooks/`) |
|---|---|---|
| Instructions | `~/.config/opencode/AGENTS.md` or `--project` | `agy-plugin/rules/AGENTS.md` |
| Skills | `~/.config/opencode/skills/<id>/SKILL.md` | `agy-plugin/skills/<id>/SKILL.md` |
| Date and skill router | `temporal-context.js`, `skill-router/index.js` | `session-start.mjs` on `SessionStart` |
| Premature-stop guard | `follow-through.js` on `experimental.idle` | `follow-through-hook.mjs` on `Stop` |
| Todo and completion gate | `work-state.js` on context and tool hooks | `work-state-hook.mjs` on `PostToolUse` and `PreInvocation` |

Repository layout: `bin/shan-harness.mjs` is the zero-dependency CLI. `opencode/` holds the OpenCode bundle. `agy-plugin/` holds the Antigravity plugin, the shared skills, and the hooks. `assets/` holds the demo animation, and `scripts/` holds the scripts that capture and render it.

## FAQ

**Does it work with Claude Code, Codex, or Cursor?** No. The bundle targets OpenCode and Antigravity and installs only to those runtimes.

**Does it send my code anywhere?** The guardrails send data only in completion audits, and only when a decision key is configured. Audit requests contain the user request, the closing message, the todo, gate criteria, and excerpts of recent tool calls, depending on the plugin; those excerpts can include code the agent read. Without a key, no audit request is sent.

**Will it overwrite my config?** It replaces managed files listed in the manifest, and it prunes only stale files whose hash still matches. A stale file you edited after install is kept. A managed file that is still in the bundle is overwritten, with the old copy saved in the backup directory. `opencode.json` is created only when missing, so providers, models, and MCP servers in an existing file stay yours. Use `--plugins-only` to leave your OpenCode skills, commands, agents, and config alone.

**How do I update?** Re-run the install command. The sync is idempotent; stale managed files are pruned after a backup.

**How do I remove it?** Run `uninstall`. It restores backups where it can, removes the files it still owns, and reports files you modified. Details are in [Commands](#commands).

**Where do I ask questions?** Open a [Discussion](https://github.com/graviton711/shan-harness/discussions) for setup help or ideas, and an [issue](https://github.com/graviton711/shan-harness/issues) for a reproducible bug.

## Development

```bash
npm test                             # regression suite: plugins, agy hooks, CLI (30 tests)
npm run doctor                       # syntax, secret-leak, and runtime parity checks
node bin/shan-harness.mjs pack       # re-snapshot your ~/.config/opencode into this repo
node scripts/guardrail-demo.mjs      # live gate demo; needs a decision key and network
python scripts/render-demo-gif.py    # re-render assets/guardrail-demo.gif; needs Pillow
```

The demo script uses a fake session context and the real `work-state` hook. The verification step runs a real three-test Node suite in a temporary directory. `--json` prints the captured events, token usage per Decisions call, and the audit lines. The renderer runs the demo again, so a regenerated GIF contains that run's scores.

Edit plugins and hooks in this repo, run `npm test`, then run `pack` to refresh the bundled snapshot. `npm test` runs `test/harness.test.mjs` with the Node test runner and needs no dependencies.

## License

MIT. See [LICENSE](LICENSE).
