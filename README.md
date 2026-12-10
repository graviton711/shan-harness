# shan-harness

[![GitHub stars](https://img.shields.io/github/stars/graviton711/shan-harness?style=flat&color=yellow)](https://github.com/graviton711/shan-harness/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/graviton711/shan-harness?style=flat)](https://github.com/graviton711/shan-harness/network/members)
[![License: MIT](https://img.shields.io/github/license/graviton711/shan-harness)](LICENSE)
[![npm version](https://img.shields.io/npm/v/shan-harness)](https://www.npmjs.com/package/shan-harness)
[![npm downloads](https://img.shields.io/npm/dm/shan-harness)](https://www.npmjs.com/package/shan-harness)
![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)

**One-command agent harness for [OpenCode](https://opencode.ai) and Antigravity (`agy` CLI)** — 107 agent skills, `AGENTS.md`, and lifecycle guardrail plugins/hooks, installed and kept in sync on both runtimes. Your agents keep their plan, skills, and evidence frontier after compaction, and cannot close a todo or stop a turn without them.

```bash
npx --yes --allow-git=all github:graviton711/shan-harness install --target both
```

Requires Node ≥ 20. `install` syncs the OpenCode config and installs the Antigravity plugin, backs up overwritten or pruned files by default, ensures the `@opencode/browse` MCP server is installed and wired, and never touches `.secrets/`.

Prefer npm? The same bundle is published as [`shan-harness` on npm](https://www.npmjs.com/package/shan-harness): `npx --yes shan-harness install --target both`.

## Table of Contents

- [Why shan-harness](#why-shan-harness)
- [What's inside](#whats-inside)
- [Install](#install)
- [Commands](#commands)
- [OpenCode vs Antigravity (`agy`) plugin mapping](#opencode-vs-antigravity-agy-plugin-mapping)
- [Secrets](#secrets)
- [Development](#development)

## Why shan-harness

A todo written into the system prompt sits at the start of a long context and loses to the last tool result when the next action is chosen; after compaction it may be gone entirely. Agents also stop early — after baseline checks pass on an open-ended goal, or with an offer to do the next step instead of doing it — and mark work complete on a chat claim alone.

shan-harness packages the guardrails that fix those three failure modes, for OpenCode and Antigravity alike:

- **`work-state`** keeps the current todo item and its skill gate in the hot part of every request and in tool-result footers. Each item binds its skills with `[skills: id, …]` (or `[skills: none]`); a skill's authored `gate:` frontmatter becomes observable completion criteria, and every completion claim is audited against the tool log by `gemini-decision-1` before it is accepted. Unproven claims stay `in_progress`. See [`opencode/docs/work-state.md`](opencode/docs/work-state.md).
- **`follow-through`** blocks premature stops: when a turn ends with work left open inside the user's request — including open-ended improvement goals stopped at baseline hygiene checks — it injects one concrete, authorized next step instead of ending the turn. It fails open when the decision API is unavailable.
- **`temporal-context` + `skill-router`** inject the current date and a standing skill-loading rule into every request, and re-name the skills used before a compaction so they can be reloaded.

One bundle, written once: skills live in a single shared `agy-plugin/skills/` directory (flattened by skill id) and are installed to both runtimes; `AGENTS.md` is byte-identical in `opencode/AGENTS.md` and `agy-plugin/rules/AGENTS.md`.

## What's inside

| Component | Count | What it is |
|---|---:|---|
| Agent skills (`SKILL.md`) | 107 | Shared flat skills used by both OpenCode and `agy`, loaded on demand |
| OpenCode plugins | 4 | `work-state`, `follow-through`, `temporal-context`, `skill-router` |
| Antigravity hooks | 3 (+ shared `common.mjs`) | `SessionStart`, `PostToolUse`/`PreInvocation`, and `Stop` lifecycle hooks |
| Commands | 1 | `/impeccable` |
| References | 7 | Checklists: accessibility, definition of done, observability, orchestration, performance, security, testing |
| Docs | 2 | `work-state.md`, `tokenharbor.md` |

Layout:

- `bin/shan-harness.mjs` — zero-dependency Node CLI (`pack`, `install`, `doctor`).
- `opencode/` — OpenCode bundle (`AGENTS.md`, `plugins/`, `commands/`, `references/`, `docs/`, `opencode.template.json`).
- `agy-plugin/` — native Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `rules/AGENTS.md`, shared `skills/<name>/SKILL.md`, `hooks.json`, `hooks/*.mjs`).

## Install

### Both OpenCode and Antigravity (default)

```bash
npx --yes --allow-git=all github:graviton711/shan-harness install --target both
```

`--target` defaults to `both`, so plain `install` is enough.

### From a local clone

```bash
git clone https://github.com/graviton711/shan-harness.git
cd shan-harness
node bin/shan-harness.mjs install --target opencode
node bin/shan-harness.mjs install --target agy
node bin/shan-harness.mjs install --target both --project /path/to/repo
```

### Antigravity only, via the native plugin path

```bash
agy plugin validate ./agy-plugin
agy plugin install ./agy-plugin
```

When `agy` holds a directory lock on Windows (it does while running), `install --target agy` falls back to syncing files in place; with no `agy` CLI on `PATH` it copies the bundle to `~/.gemini/config/plugins/shan-harness`.

### Options

| Flag | Effect |
|---|---|
| `--target opencode\|agy\|both` | Which runtime(s) to install to (default `both`) |
| `--dest <opencode-dir>` | OpenCode config directory (default `~/.config/opencode`) |
| `--project <dir>` | Also install `AGENTS.md` into a project directory |
| `--dry-run` | Report what would change without writing |
| `--no-backup` | Do not back up overwritten/removed files to `.harness-backup/` |
| `--skip-mcp` | Do not install or wire the `@opencode/browse` MCP server |

`install` prunes stale managed files in `plugins/` and `skills/` (backed up first, unless `--no-backup`), creates `opencode.json` from `opencode.template.json` only when none exists (resolving the `{{HOME}}` and `{{BROWSE_BIN}}` markers for your machine), and preserves `.secrets/` untouched.

## Commands

- **`pack [--source <opencode-dir>] [--agents <path>]`** — snapshots `~/.config/opencode` (excluding `.secrets/`, archives, and machine-specific paths) and `AGENTS.md` (prioritizing `<source>/AGENTS.md`) into `opencode/`, sanitizes the browse MCP binary path and home directory in `opencode.json` into a portable template, then rebuilds `agy-plugin/rules/AGENTS.md` and flattens nested skills into `agy-plugin/skills/`. Duplicate skill ids are an error, not a silent overwrite.
- **`install`** — see [Install](#install) above.
- **`doctor`** — checks installed files, plugin JS syntax, secret key presence across OpenCode and Antigravity `.secrets/` paths (without printing values), and runs `agy plugin validate` if `agy` is installed.
- **`npm test`** — runs the zero-dependency regression suite (`test/harness.test.mjs`) covering OpenCode plugins, Antigravity hooks, and the CLI.

## OpenCode vs Antigravity (`agy`) plugin mapping

| Capability | OpenCode (`opencode/plugins/`) | Antigravity (`agy-plugin/hooks/`) |
|---|---|---|
| `AGENTS.md` | `~/.config/opencode/AGENTS.md` (or `--project`) | `agy-plugin/rules/AGENTS.md` |
| Skills (107, incl. 24 nested) | Nested `skills/**/SKILL.md` preserved | Flattened to `agy-plugin/skills/<name>/SKILL.md` |
| Date + skill-router guidance | `temporal-context.js` + `skill-router/index.js` | `hooks/session-start.mjs` (`SessionStart`) |
| Premature-stop & open-ended ratchet guard | `follow-through.js` (`experimental.idle`) | `hooks/follow-through-hook.mjs` (`Stop`) |
| Todo / gate & live-comparable tracking | `work-state.js` (`context`, `execute.before/after`, `idle`) | `hooks/work-state-hook.mjs` (`PostToolUse` on `update_steps` + `PreInvocation`) |

## Secrets

Secrets are never packed into this repository or installed over. For `follow-through` and `work-state` decision audits on a new machine, set `GEMINI_DECISION_API_KEY` (also `GEMINI_API_KEY` / `GOOGLE_API_KEY`), or create `~/.config/opencode/.secrets/gemini-decision-key` or `~/.gemini/config/.secrets/gemini-decision-key`. Both plugins fail open if the key is absent or the decision API is unavailable. Set `SHAN_TIMEZONE` to override the system timezone used for the injected `## Date` header.

## Development

```bash
npm test              # regression suite: plugins, agy hooks, CLI (24 tests)
npm run doctor        # syntax, secret-leak, and parity checks
node bin/shan-harness.mjs pack   # re-snapshot your ~/.config/opencode into this repo
```

The bundle in `opencode/` and `agy-plugin/` is the installed state; substantive behavior changes belong in the plugins/hooks under version control here, with `npm test` green, before re-packing.
