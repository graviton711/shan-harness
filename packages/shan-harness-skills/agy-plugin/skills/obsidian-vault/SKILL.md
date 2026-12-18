---
name: obsidian-vault
description: Capture daily notes and source references into the user's Obsidian vault for long-term memory. Use when the user shares a link, document, or idea worth keeping; when research finds something reusable; at the end of a working session; or when the user says "save this", "note this", or "remember this".
license: MIT
metadata:
  local-adaptation: agent-autonomy-v1
---

# Obsidian vault as long-term memory

The vault is the user's durable memory. Write notes that are still useful in six months: a clear title, one paragraph that explains what the thing is, and why it mattered now.

## Where

- Vault: `C:\Users\HP\Documents\Obsidian Vault` (confirm from `%APPDATA%\obsidian\obsidian.json` if it moved).
- Daily notes: `Daily/YYYY-MM-DD.md`.
- Source notes: `Sources/<Title>.md`, one note per source, title in Title Case, no colon in the filename.
- Link with `[[Sources/Title]]` or `[[Sources/Title|label]]`.

## Daily note

Create it if missing, append if it exists. Keep sections in this order and skip empty ones:

- `## Log` — what was done, one line each, concrete (files, commands, outcomes).
- `## Sources captured` — one line per source with a short reason it was kept.
- `## Decisions` — the call and the reason, including the ones that overrode a rule or a doc.
- `## Open loops` — what is blocked or unfinished.

Frontmatter: `type: daily`, `date: YYYY-MM-DD`, `tags: [daily]`.

## Source note

Frontmatter: `type: source`, `url`, `captured: YYYY-MM-DD`, `tags`.

Body:
- One paragraph: what it is, who made it, licence, stars or version when relevant, and the date checked.
- `## Vì sao đáng giữ` — the reason this earned a note at all.
- `## Điểm chính` — three to six points, concrete, no marketing language.
- `## Liên quan` — link back to the daily note and any related note.

## Rules

- Read the note first. Append, never overwrite a note you did not create.
- Search `Sources/` for an existing note before creating one; update instead of duplicating.
- Capture only what was actually read or run. A link you did not open is not a source.
- Date the capture. Facts that change (stars, versions, prices) carry the date checked.
- No secrets, tokens, or private keys in the vault.
- A note that contradicts an earlier note is a signal: link both and state which is newer.
- Keep titles meaningful to a future reader, not a slug of the URL.
