---
name: live-verification
description: Verify a deployed change against the live system, not a local build. Use after any deploy, when a user reports a production symptom (broken font, blank page, 500, wrong content), or before claiming a change is live.
license: MIT
gate:
  - the live deployed revision or URL was resolved and probed directly against the deployed target, not localhost alone
  - the exact reported path or changed surface was exercised live and console, network, or rendered output was verified
metadata:
  local-adaptation: agent-autonomy-v1
---

# Live verification

A local build proves the code compiles. It does not prove what production serves. The failure this skill exists for: a font error that only appears on the deployed console, verified "clean" on localhost.

## Before any claim

Name three revisions and keep them apart:

- `HEAD` — the commit you are working on.
- `live` — the commit the deployment actually serves. Get it from the deployment record, a build-id header, or the provider API.
- `checked` — the revision the check ran against.

If `HEAD != live`, the change is not live. Say how far behind the deployment is; never call it done.

## Checks, in order

1. **Resolve the live revision** from the provider, not from local git.
2. **Read the deployment record.** A deployment can report `Error` while its alias still serves the old build. Both facts matter.
3. **Open the live URL in a real browser** (browse tool or Playwright), not `curl` alone.
4. **Capture what a browser sees:** console errors and warnings, failed requests, font loads (`document.fonts.ready` plus `[...document.fonts]`), status codes, and the first painted text.
5. **Exercise the exact path the user reported.** If they said "the font", check the font on the page where they saw it, not the homepage.
6. **Enumerate surfaces.** A site has more than its landing page: auth, console, editor, docs. A clean result covers only the surfaces you loaded.
7. **Record the evidence**: live revision, URL, viewport, the failing request or console line, and the timestamp.

## Output

| Surface | Live revision | Check | Result |
|---|---|---|---|

One row per surface actually loaded. Surfaces not loaded are `unknown`, never `pass`.

## Rules

- Localhost, a local build, and unit tests are local evidence; label them.
- A provider saying `Ready` is not a check of the page; load it.
- `curl` proves bytes, not rendering; fonts, JS, and CSS failures need a browser.
- A stale alias is the most common cause of "the fix didn't work"; compare the live revision before changing code again.
- If a third-party CDN serves an asset (fonts, editor, icons), test the page with that CDN blocked or slow. That is where "it works for me" dies.
- Encoding corruption emits no console error, no failed request, and passes every test. After loading the page, compare the served text against the source strings: `Â`, `â€`, `Ã` sequences are double-encoded UTF-8 — a writing/encoding bug in the pipeline that produced the file. Grep the served HTML for those signatures before calling a page clean.
