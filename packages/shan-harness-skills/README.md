# shan-harness-skills

The opt-in companion bundle for [`shan-harness`](../../README.md). It carries what was split out of the native OpenCode plugin package in v2:

- 110 curated agent skills (`agy-plugin/skills/`, with their original assets and license files),
- 2 lean OpenCode V2 subagent profiles (`opencode/agents/{reviewer,verifier}.md`),
- the legacy `AGENTS.md`, OpenCode commands, and OpenCode config template,
- the Antigravity plugin hooks and rules (`agy-plugin/`),
- the manifest-based installer, backup/restore, uninstall, and `doctor` commands (`bin/shan-harness.mjs`).

The native guardrail is just `opencode plugin add shan-harness` and does not need this package. Install this bundle only if you also want the skills catalogue and/or the Antigravity setup.

## Install

```bash
npx --yes shan-harness-skills@2 install --target opencode
```

Other forms:

```bash
npx --yes shan-harness-skills@2 install --target agy      # Antigravity plugin only
npx --yes shan-harness-skills@2 install --target both      # default
npx --yes shan-harness-skills@2 install --target opencode --plugins-only --dry-run
npx --yes shan-harness-skills@2 uninstall --target opencode
npx --yes shan-harness-skills@2 doctor
```

Options: `--dest <opencode-dir>`, `--project <dir>`, `--no-backup`, `--skip-mcp`, `--dry-run`, `--plugins-only`. `--plugins-only` installs the four local OpenCode plugins (`work-state.js` from the `shan-harness` dependency plus `follow-through.js`, `temporal-context.js`, `skill-router/index.js` from this bundle) and leaves `AGENTS.md`, `skills/`, `commands/`, `agents/`, and `opencode.json` untouched. The installer depends on the `shan-harness` package for `work-state.js` and does not copy the native `plugins/index.js` entry into the auto-discovered plugins directory (it is loaded through the package export instead).

The installer keeps a manifest (`.harness-manifest.json`) and backs up replaced files under `.harness-backup/`; `uninstall` restores unmodified managed files, preserves user-modified ones, and removes empty backup directories. Secrets under `.secrets/` and unmanaged files are never deleted.

## What is in the bundle

| Path | Contents |
|---|---|
| `bin/shan-harness.mjs` | Installer CLI for OpenCode and Antigravity |
| `opencode/plugins/` | Legacy `follow-through.js`, `temporal-context.js`, and `skill-router/index.js` guardrail plugins (`work-state.js` is installed from the `shan-harness` dependency) |
| `agy-plugin/skills/` | 110 skills; 15 declare `gate:` checklists used by the work-state plugin, 8 ship their own license files |
| `opencode/agents/` | Lean OpenCode V2 subagent profiles (`reviewer.md`, `verifier.md`, read-only on source, non-nesting) |
| `agy-plugin/hooks/`, `hooks.json`, `plugin.json` | Legacy Antigravity guardrail plugin (Gemini Decisions API judge; still requires a key and is not part of the key-free default OpenCode path) |
| `agy-plugin/rules/AGENTS.md`, `opencode/AGENTS.md` | Identical agent rulebooks |
| `opencode/commands/impeccable.md`, `opencode/opencode.template.json` | OpenCode command and config template |
| `CREDITS.md` | Per-skill provenance, declared authors and licenses |

## Provenance and limits

The skills are a curated collection, not original work: see [`CREDITS.md`](CREDITS.md) for the full table. Keep the bundled `LICENSE` files with their skill directories when redistributing.

The Antigravity hooks and the opt-in `follow-through.js` plugin still call the optional Gemini Decisions API if `GEMINI_DECISION_API_KEY` / `GEMINI_API_KEY` / `GOOGLE_API_KEY` or `~/.config/opencode/.secrets/gemini-decision-key` is present; without a key they do nothing. The deterministic `ledger:verify` gate lives in `shan-harness`'s `work-state.js` and works with no key on OpenCode 2. The legacy installer targets the OpenCode/Antigravity config layout and does not manage native package plugins installed with `opencode plugin add`.
