---
name: git-commit-push
description: Decide when to commit and when to push in this repository. Use after a coherent change is verified, when a task ends with uncommitted work, or when the user mentions committing, pushing, PRs, or releasing.
license: MIT
metadata:
  local-adaptation: agent-autonomy-v1
---

# Git: when to commit, when to push

## Commit readily, not constantly

A commit is local and reversible; make it without asking. A push is externally visible; push only when the user asked for it or the task itself is "push", "deploy", or "publish".

- Commit when: one coherent change is finished and verified (tests, build, or a check you actually ran), the diff has a single purpose, and leaving it uncommitted would mix it with the next change.
- One commit per coherent unit, never one per file, one per edit, or one per tool call. Two commits touching the same subsystem inside one task are one commit: amend the unpushed commit instead of stacking another.
- No checkpoint commits. Do not commit unfinished work to "save progress"; the working tree already does that. No `wip`, no "backup", no fifty "fix typo" commits.
- Split only when the concerns are genuinely independent and need a different prefix (`docs:` vs `ui:`), and when the repository's history shows that pattern. This repository's log mixes docs and code in one commit when they belong to one change.
- If a session produces more than a handful of commits, the unit was never defined. Squash before reporting while they are unpushed; do not rewrite history that was already published.
- Before wrapping up, read `git log --oneline -5` and ask whether the shape matches the work: one idea per commit, no noise.
- Do not commit: half-finished work, a change that fails its own check, unrelated files, secrets (`.env`, keys, tokens), or generated artifacts the repo ignores.
- Do not push: to fix your own mistake mid-task (amend while unpushed), to keep a branch "up to date", or because review might be slow. Never `git push --force` on a shared branch.
- Verify before wrapping up: `git status` lists only intended files, `git diff` has no debug leftovers, and the check you claim in the message actually ran.
- Stage by path, never `git add -A` or `git add .`; blind staging is how unrelated files and secrets enter a commit.
- Never `--no-verify`. If a hook rejects the commit, fix the cause; do not bend the gate.
- No AI attribution trailers. Match the repository's existing message shape.
- `--force-with-lease` is the only force, and only on a branch you rewrote and have not published; never rewrite a branch others pulled.
- Leave files you did not change uncommitted. A deletion or edit you did not make belongs to the user; report it, do not sweep it into your commit.

## Message shape

Match the recent `git log` of the repository. This one uses a short prefix plus a concrete claim (`ui: ...`, `docs: ...`, `fix: ...`) and sentence-style subjects that state the behavior change.

- Subject line at most 72 characters, imperative or behavior-stating, no trailing period.
- Say what changed for the user or the system, not which files were touched.
- Use a body only when the why is not obvious from the subject.

## In this repository

- Single branch `main`, remote `origin` = `github.com/graviton711/RemoteCoding`.
- GSpace pushes user code to GitHub from the UI (`/api/git`); that is product behavior, unrelated to committing this repo.
- Documentation-first: when a change alters behavior, the doc update belongs in the same commit.