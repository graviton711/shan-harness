# shan-harness

Portable, single-command harness packaging your OpenCode and Antigravity (`agy` CLI) customizations: `AGENTS.md`, skills, agents, commands, references, OpenCode V2 plugins, and native `agy` plugin hooks.

## Quick install

```bash
# Install for both OpenCode and Antigravity (agy CLI)
npx --yes --allow-git=all github:graviton711/shan-harness install --target both

# Or from a local clone
node bin/shan-harness.mjs install --target opencode
node bin/shan-harness.mjs install --target agy
node bin/shan-harness.mjs install --target both --project /path/to/repo
```

Native `agy` CLI plugin install also works directly against `agy-plugin/`:

```bash
agy plugin validate ./agy-plugin
agy plugin install ./agy-plugin
```

## Layout

- `bin/shan-harness.mjs` — zero-dependency Node CLI (`pack`, `install`, `doctor`).
- `opencode/` — OpenCode bundle (`AGENTS.md`, `plugins/`, `commands/`, `references/`, `docs/`, `opencode.template.json`).
- `agy-plugin/` — native Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `rules/AGENTS.md`, shared flat `skills/<name>/SKILL.md` used by both OpenCode and `agy`, `hooks.json`, `hooks/*.mjs`).

## Commands

- `pack [--agents <path>]` — snapshots `~/.config/opencode` (excluding `.secrets/`, archives, and machine-specific paths) and `AGENTS.md` into `opencode/`, then rebuilds `agy-plugin/rules/AGENTS.md` and flattens nested skills into `agy-plugin/skills/`.
- `install [--target opencode|agy|both] [--project <dir>] [--dry-run] [--no-backup] [--skip-mcp]` — installs into `~/.config/opencode` and/or `agy` (`agy plugin install`, falling back to `~/.gemini/config/plugins/shan-harness`), and ensures `@opencode/browse` MCP is installed and wired into `opencode.json` + `agy-plugin/mcp_config.json`. Backs up overwritten files by default and never touches `.secrets/`.
- `doctor` — checks installed files, plugin JS syntax, secret key presence (without printing values), and runs `agy plugin validate` if `agy` is installed.

## OpenCode vs Antigravity (`agy`) plugin mapping

| Capability | OpenCode (`opencode/plugins/`) | Antigravity (`agy-plugin/hooks/`) |
|---|---|---|
| `AGENTS.md` | `~/.config/opencode/AGENTS.md` (or `--project`) | `agy-plugin/rules/AGENTS.md` |
| Skills (106, incl. 24 nested) | Nested `skills/**/SKILL.md` preserved | Flattened to `agy-plugin/skills/<name>/SKILL.md` |
| Date + skill-router guidance | `temporal-context.js` + `skill-router/index.js` | `hooks/session-start.mjs` (`SessionStart`) |
| Premature-stop guard | `follow-through.js` (`experimental.idle`) | `hooks/follow-through-hook.mjs` (`Stop`) |
| Todo / gate tracking | `work-state.js` (`context`, `execute.before/after`, `idle`) | `hooks/work-state-hook.mjs` (`PostToolUse` on `update_steps` + `PreInvocation`) |

## Secrets

Secrets are never packed into the repo. On a new machine, set `GEMINI_DECISION_API_KEY` (or create `~/.config/opencode/.secrets/gemini-decision-key`) for `follow-through` and `work-state` audits; both fail open if the key is absent.
