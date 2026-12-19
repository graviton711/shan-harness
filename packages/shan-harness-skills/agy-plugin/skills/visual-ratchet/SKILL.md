---
name: visual-ratchet
description: Benchmark visual surfaces against live role-matched external exemplars and improve them iteratively via a comparative ratchet with fresh-context visual critique and anti-micro-tweak escalation. Use when designing, redesigning, or continuously improving any UI or visual surface, when asked to take a reference or beat references, or when replacing a legacy interface without reskinning it.
license: MIT
gate:
  - live external exemplars matching each modified surface role were opened across desktop and mobile viewports with computed tokens saved
  - native-resolution screenshots (plus contact-sheet motion captures when the surface animates) of exemplars, incumbent, and candidate are saved on disk
  - the role-matched exemplar, incumbent, and candidate images were read directly in parallel in a prior turn before writing a KEEP or REVERT verdict
  - a fresh-context reviewer subagent critiqued the candidate against the exemplar and craft-floor anti-patterns on structural rounds, after consecutive micro-rounds, or before claiming parity
  - the round improved visible visual craft (not zero-pixel bugfixes, proxy height/contrast scores, or chained spacing trims) and escalated structurally on diminishing returns
  - only a candidate judged strictly stronger than the incumbent with build, test, layout, and accessibility floor checks passing stands; non-improving candidates were reverted
metadata:
  local-adaptation: agent-autonomy-v1
---

# Visual ratchet

Replace single-pass reskinning, endless padding trims, and hygiene-only sign-off with a comparative visual loop anchored to live external exemplars and audited by a fresh-context critic. Validity checks (build, tests, contrast, zero overflow, lints) are the **floor**, never proof of visual craft.

## 1. Scope, Redesign vs. Refinement, and Legacy Freeze

- Enumerate every surface, route, and state (`populated`, `empty`, `loading`, `error`, responsive viewports, themes) before editing.
- **Classify Redesign vs. Refinement honestly:** when the incumbent visibly loses to its role-matched exemplar in layout composition, visual hierarchy, typography voice, or surface clutter (nested bordered cards, uniform card grids, clashing visual weights, heavy CSS/DOM patch debt), declare the surface a **Redesign** target. Replace the layout and component paradigm wholesale instead of polishing the discarded grid. Reserve **Refinement** for surfaces whose composition already matches the exemplar's bar.
- **Do not spec-lock draft layouts:** defer writing pixel-level spacing, grid, or border details into `SPEC.md` or module `README.md` until a candidate wins `KEEP`. Update durable UI docs to match the winning design; never treat an unresolved draft's layout as a permanent spec constraint.
- **When replacing an existing surface (or resetting accumulated CSS/DOM debt):** treat legacy code as inventory input for routes, data, and behaviors only. Build the replacement beside the old surface (new route, flag, or directory), record a parity matrix (`keep`, `replace`, `merge`, `drop`) with one-line reasons, switch traffic once parity holds, and remove the old surface in the switching change.

## 2. Role-matched live exemplars (proactive)

- Derive the domain, surface role, and aesthetic register from the target product itself.
- Proactively search and open live external exemplars matching **each distinct surface role** under change (never rely on memory, and never extrapolate one surface role to another — a marketing homepage is not a reference for pricing, documentation, settings, tables, or an authenticated console/dashboard). Treat any user-named site as a starting seed to cover every matching role across leading peers in the target domain, unless the user explicitly locks a single approved comp.
- **Full-depth exemplar inspection per role:** capture **both desktop (`1440x900`) and mobile (`390x844`)** views across key sections/states of the exemplar, inspect its extracted computed CSS design system (`tokens.json` from `contact-sheet/scripts/capture.py`), and record live animation timings (`document.getAnimations()`).
- **Composition first, tokens second:** use `tokens.json` strictly as diagnostic reference, never as a score target. Analyze what makes the exemplar look cohesive — column/rail architecture, focal hierarchy, border and shadow restraint, negative space, typographic scale and weight contrast, and absence of redundant chrome.
- **Authenticated / gated exemplar surfaces (dashboards, consoles, settings):** headless captures run with an empty profile and hit login walls. Use the user's authenticated browser session (`browse`) when available to inspect logged-in surfaces; if credentials/2FA/CAPTCHA block access, inspect public product documentation, interactive demos, or official UI tours for that role and record the auth gate explicitly in `.visual-ratchet/log.md` — never silently skip a role.
- **Animated surfaces:** load `contact-sheet` and capture multi-frame contact sheets (`scripts/capture.py` + `scripts/build_sheet.py --no-crop`) for both animated external exemplars and your candidate — never score motion from a single frozen still frame.

## 3. Baseline, visual-first rounds, and anti-proxy rules

1. Capture the **incumbent** rendered surface across the same viewports and states on disk (`incumbent-<surface>-<state>.png`).
2. Snapshot the files this round will touch into `.visual-ratchet/round-<n>/backup/` (works in both git and non-git workspaces without touching unrelated user edits).
3. Target the highest-impact structural gap identified against the exemplar (layout architecture, focal hierarchy, card/border restraint, typographic craft, empty-state craft, motion). Load `impeccable/reference/craft-floor.md` when available and actively eliminate its Refuse anti-patterns (nested cards, uniform box grids, redundant hero-metric strips, monospace used as costume).
4. **Separate functional bugfixes from visual rounds:** keyboard, ARIA, form-validation, or state bugfixes that change zero visual composition belong in their own bugfix commit/track. Never log a zero-pixel functional fix as a visual-ratchet `KEEP` round or let binary-test bugfixes starve visual redesign.
5. **Eyes over proxy numbers:** never optimize measurable proxy numbers (shrinking document height `docH`, bumping contrast ratios alone, darkening borders, or adding drop shadows to every container) as a substitute for visual craft. Never use pixel-math or luminance scripts to argue away a user-reported visual defect (blurry type, hazy surfaces, cheap/cluttered look) — treat user visual perception as a real gap to solve structurally.
6. Run the **validity floor** (`build`, `test`, zero horizontal overflow, accessibility/contrast floor). Fix floor failures before judging craft.
7. Capture the **candidate** rendered surface across the same viewports and states on disk (`candidate-<surface>-<state>.png`).

## 4. Comparative verdict and fresh-context critic (two-turn invariant)

**Read first, judge next — never batch them.** In one turn, call `read` in parallel on `[exemplar, incumbent, candidate]` (always including the role-matched external exemplar, never just `incumbent` vs `candidate`) and wait for the images to return. Do **not** emit `VERDICT: KEEP`, `VERDICT: REVERT`, backup deletion, `log.md` verdict edits, or `git commit` in the same tool batch as reading the candidate image. Never use shell/bitmap/crop pixel-probing scripts to score aesthetics.

Evaluate the rendered images directly against two pairwise questions:
1. **Dominance (`candidate` vs `incumbent`):** Does `candidate` clearly improve visible visual craft over `incumbent` without regressing hierarchy, clarity, or cohesion? Output `VERDICT: KEEP` or `VERDICT: REVERT` grounded in what is visible in the images.
2. **Gap (`candidate` vs `exemplar`):** Name the concrete structural ways `candidate` still loses to `exemplar`, or state `PARITY REACHED` when `candidate` matches or surpasses `exemplar`.

**Fresh-context visual critic (anti-self-grading gate):** The actor has sunk-cost bias toward its own edits. Before promoting a structural round, after any Micro round on a surface with an open exemplar gap, or before declaring `PARITY REACHED` / "visual bar is solid", dispatch a fresh-context read-only `reviewer` subagent (passing only the `[exemplar, candidate]` screenshot paths, surface role, and `impeccable/reference/craft-floor.md` Refuse rules — never your justification or diff metrics). If the fresh critic flags cheap-template clutter, nested boxes, weak hierarchy, or a clear aesthetic gap to the exemplar, **reject `PARITY` and make the next round a structural redesign**.

## 5. Monotonic ratchet and anti-stall escalation

Record every round in `.visual-ratchet/log.md` with its **round class** (`Structural` or `Micro`), surface, exemplar URLs, artifact paths, floor results, actor + fresh-critic verdicts, and action taken:

- **Round classes:**
  - `Structural`: changes layout architecture/IA, column/rail structure, component paradigm (e.g., replacing boxed card grids with clean lists/rails), typography system/hierarchy, or focal visual composition.
  - `Micro`: changes padding, margins, spacing rhythm, border shades, shadows, or token polish on the existing layout.
- **Anti-micro-tweak escalation (escalation triggers on diminishing returns, not only on `REVERT`):**
  - **At most 1 consecutive `Micro` round per surface** while any composition gap to the exemplar remains. If the prior kept round on that surface was `Micro`, the next round **must** be `Structural` (or a legacy-freeze clean rebuild under §1). Never chain consecutive spacing/padding/token trims into a local minimum.
  - **On `KEEP`:** promote `candidate` to the new `incumbent` (commit if in a git repository), then immediately start the next round on the highest remaining structural gap.
  - **On `REVERT`:** restore exact bytes from `.visual-ratchet/round-<n>/backup/`, record the falsified hypothesis so it is never retried, and **escalate structural scale** on the next round (from style/token edits → component re-composition → page layout/IA replacement, or fetch a stronger external exemplar).
  - **On `PARITY REACHED` (confirmed by fresh-context critic):** advance to the next weakest surface or state, or acquire a higher-bar external exemplar in the domain (or motion verification via `contact-sheet`) and continue.

On open-ended quality goals, keep ratcheting without declaring "good enough" or asking the user to judge; stop only when the user stops the work or a genuine user-only blocker (`AGENTS.md` §1) occurs.
