# shan-harness

[![CI](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/graviton711/shan-harness/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/graviton711/shan-harness)](https://github.com/graviton711/shan-harness/releases/latest)
[![License: MIT](https://img.shields.io/github/license/graviton711/shan-harness)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/graviton711/shan-harness?style=flat&color=yellow)](https://github.com/graviton711/shan-harness/stargazers)
![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)

**Your coding agent forgets the plan after compaction and calls work done before the evidence exists.**

shan-harness is an agent harness for [OpenCode](https://opencode.ai) and Antigravity (`agy` CLI) that keeps the current todo, its skill gates, and the proof behind each completion claim in front of the model.

```bash
npx --yes shan-harness install --target both
```

Requires Node ≥ 20. The installer syncs 107 skills, `AGENTS.md`, four OpenCode plugins, and three Antigravity hooks; backs up every file it overwrites or prunes; wires the `@opencode/browse` MCP server; and leaves `.secrets/` untouched.

## Table of Contents

- [Why shan-harness](#why-shan-harness)
- [What it looks like](#what-it-looks-like)
- [What's inside](#whats-inside)
- [Install](#install)
- [Commands](#commands)
- [OpenCode vs Antigravity (`agy`) plugin mapping](#opencode-vs-antigravity-agy-plugin-mapping)
- [Secrets](#secrets)
- [FAQ](#faq)
- [Development](#development)
- [License](#license)

## Why shan-harness

A todo written into the system prompt sits at the start of a long context. When the model picks its next action, the last tool result usually wins, and after compaction the todo may be gone. Agents also stop early, after baseline checks pass on an open-ended goal or with an offer to do the next step instead of doing it. Completion claims are accepted from chat text even when no tool call supports them.

shan-harness adds three guardrails to both runtimes:

- `work-state` keeps the current todo item and its skill gate in the hot part of every request and in tool-result footers. Each item binds its skills with `[skills: id, …]` (or `[skills: none]`); a skill's authored `gate:` frontmatter becomes observable completion criteria, and every completion claim is audited against the tool log by `gemini-decision-1` before it is accepted. Unproven claims stay `in_progress`.
- `follow-through` blocks premature stops. When a turn ends with work left open inside the user's request, including open-ended improvement goals stopped at baseline hygiene checks, it injects one concrete, authorized next step instead of ending the turn. It keeps judging turns whose original user message was removed by a mid-turn compaction, using the latest compaction summary as the request anchor. It fails open when the decision API is unavailable.
- `temporal-context` and `skill-router` inject the current date and a standing skill-loading rule into every request, and re-name the skills used before a compaction so they can be reloaded.

Skills live in one shared directory, `agy-plugin/skills/`, flattened by skill id and installed to both runtimes. `AGENTS.md` is byte-identical in `opencode/AGENTS.md` and `agy-plugin/rules/AGENTS.md`.

## What it looks like

The footer rides on tool results, so the current gate stays visible after the planning message has scrolled away:

```text
⟨work 2/7 · gate 1/3 · audited 21s ago · next: run the failing test first⟩
```

The same state is injected as a `<work-state>` message in the request. A completion claim is audited against the gate, and an unmet line keeps the item `in_progress`.

## What's inside

| Component | Count | What it is |
|---|---:|---|
| Agent skills (`SKILL.md`) | 107 | Shared skills used by both OpenCode and `agy`, loaded on demand |
| OpenCode plugins | 4 | `work-state`, `follow-through`, `temporal-context`, `skill-router` |
| Antigravity hooks | 3 (+ shared `common.mjs`) | `SessionStart`, `PostToolUse`/`PreInvocation`, and `Stop` lifecycle hooks |
| Commands | 1 | `/impeccable` |

Layout:

- `bin/shan-harness.mjs`: zero-dependency Node CLI (`pack`, `install`, `doctor`).
- `opencode/`: OpenCode bundle (`AGENTS.md`, `plugins/`, `commands/`, `opencode.template.json`).
- `agy-plugin/`: native Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `rules/AGENTS.md`, shared `skills/<name>/SKILL.md`, `hooks.json`, `hooks/*.mjs`).

## Install

### Both OpenCode and Antigravity (default)

```bash
npx --yes shan-harness install --target both
```

`--target` defaults to `both`, so plain `install` is enough.

> **Use npm `1.0.2+`.** npm `1.0.1` predates the bundle cleanup, copies old config files, and is deprecated. To pin the version, see below.

### Pinned to the latest release

```bash
npx --yes shan-harness@1.0.2 install --target both
```

Or install straight from the tagged source:

```bash
npx --yes --allow-git=all github:graviton711/shan-harness#v1.0.2 install --target both
```

The `v1.0.2` tag and the npm `1.0.2` tarball install the same managed files.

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

When `agy` holds a directory lock on Windows (it does while running), `install --target agy` falls back to syncing files in place. With no `agy` CLI on `PATH`, it copies the bundle to `~/.gemini/config/plugins/shan-harness`.

### Options

| Flag | Effect |
|---|---|
| `--target opencode\|agy\|both` | Which runtime(s) to install to (default `both`) |
| `--dest <opencode-dir>` | OpenCode config directory (default `~/.config/opencode`) |
| `--project <dir>` | Also install `AGENTS.md` into a project directory |
| `--dry-run` | Report what would change without writing |
| `--no-backup` | Do not back up overwritten/removed files to `.harness-backup/` |
| `--skip-mcp` | Do not install or wire the `@opencode/browse` MCP server |

`install` prunes stale managed files in `plugins/`, `agents/`, `commands/`, and `skills/` (backed up first, unless `--no-backup`). It creates `opencode.json` from `opencode.template.json` only when none exists, resolving the `{{HOME}}` and `{{BROWSE_BIN}}` markers for your machine, and it preserves `.secrets/` untouched.

## Commands

- `pack [--source <opencode-dir>] [--agents <path>]`: snapshots `~/.config/opencode` (excluding `.secrets/`, archives, and machine-specific paths) and `AGENTS.md` (prioritizing `<source>/AGENTS.md`) into `opencode/`, sanitizes the browse MCP binary path and home directory in `opencode.json` into a portable template, then rebuilds `agy-plugin/rules/AGENTS.md` and flattens nested skills into `agy-plugin/skills/`. Duplicate skill ids are an error, not a silent overwrite.
- `install`: see [Install](#install) above.
- `doctor`: checks installed files, plugin JS syntax, secret key presence across OpenCode and Antigravity `.secrets/` paths (without printing values), and runs `agy plugin validate` if `agy` is installed.
- `npm test`: runs the zero-dependency regression suite (`test/harness.test.mjs`) covering OpenCode plugins, Antigravity hooks, and the CLI.

## OpenCode vs Antigravity (`agy`) plugin mapping

| Capability | OpenCode (`opencode/plugins/`) | Antigravity (`agy-plugin/hooks/`) |
|---|---|---|
| `AGENTS.md` | `~/.config/opencode/AGENTS.md` (or `--project`) | `agy-plugin/rules/AGENTS.md` |
| Skills (107) | `~/.config/opencode/skills/<id>/SKILL.md` | `agy-plugin/skills/<id>/SKILL.md` (same files) |
| Date + skill-router guidance | `temporal-context.js` + `skill-router/index.js` | `hooks/session-start.mjs` (`SessionStart`) |
| Premature-stop & open-ended ratchet guard | `follow-through.js` (`experimental.idle`) | `hooks/follow-through-hook.mjs` (`Stop`) |
| Todo / gate & live-comparable tracking | `work-state.js` (`context`, `execute.before/after`, `idle`) | `hooks/work-state-hook.mjs` (`PostToolUse` on `update_steps` + `PreInvocation`) |

## Secrets

Secrets are never packed into this repository or installed over. For `follow-through` and `work-state` decision audits on a new machine, set `GEMINI_DECISION_API_KEY` (also `GEMINI_API_KEY` / `GOOGLE_API_KEY`), or create `~/.config/opencode/.secrets/gemini-decision-key` or `~/.gemini/config/.secrets/gemini-decision-key`. The audit sends the current todo text and recent tool-log excerpts to the configured Gemini decision endpoint. Both plugins fail open if the key is absent or the API is unavailable. Set `SHAN_TIMEZONE` to override the system timezone used for the injected `## Date` header.

## FAQ

**Does it work with Claude Code, Codex, or Cursor?** No. The bundle targets OpenCode and Antigravity (`agy`), and installs only to those runtimes.

**Will it overwrite my config?** It replaces managed files in `plugins/`, `agents/`, `commands/`, and `skills/`, and prunes files no longer in the bundle. Changed files are copied to `<dest>/.harness-backup/<timestamp>/` first. It creates `opencode.json` only when none exists, so your providers, models, and MCP servers stay yours.

**Does it send my code anywhere?** Only the completion audits send data, and only when a decision key is configured. The request contains the current todo and excerpts of recent tool results, which can include code the agent read. Without a key, both audit plugins fail open.

**Can I install from npm?** Yes, on `1.0.2+`: `npx --yes shan-harness install`. Do not use `1.0.1`; it predates the bundle cleanup, copies the old `docs/`, `references/`, and config template, and is deprecated.

**How do I update?** Re-run the install command. The sync is idempotent and prunes stale managed files.

**How do I remove it?** There is no uninstall command. Delete the managed files (`plugins/`, `agents/`, `commands/`, `skills/`, and `AGENTS.md`) and restore any file you want from `.harness-backup/`. `opencode.json` belongs to you; the installer never overwrites it.

**Where do I ask questions?** Open a [Discussion](https://github.com/graviton711/shan-harness/discussions) for setup help or ideas, and an [issue](https://github.com/graviton711/shan-harness/issues) for a reproducible bug.

## Development

```bash
npm test              # regression suite: plugins, agy hooks, CLI (24 tests)
npm run doctor        # syntax, secret-leak, and parity checks
node bin/shan-harness.mjs pack   # re-snapshot your ~/.config/opencode into this repo
```

Edit the plugins and hooks in this repo, run `npm test`, then re-pack a snapshot of your config into the bundle here.

## License

MIT. See [LICENSE](LICENSE).

If shan-harness saves you a premature stop, [star the repo](https://github.com/graviton711/shan-harness/stargazers). It helps other OpenCode users find it before their next long session.
