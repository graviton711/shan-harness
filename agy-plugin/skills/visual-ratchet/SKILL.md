---
name: visual-ratchet
description: Benchmark visual surfaces against live role-matched external exemplars and improve them iteratively via a native comparative ratchet. Use when designing, redesigning, or continuously improving any UI or visual surface, when asked to take a reference or beat references, or when replacing a legacy interface without reskinning it.
license: MIT
gate:
  - live external exemplars matching each modified surface role were opened and captured first-hand in this session
  - native-resolution screenshots (plus contact-sheet motion captures when the surface animates) of exemplars, incumbent, and candidate are saved on disk
  - the exemplar, incumbent, and candidate images were read directly in parallel and evaluated with a pairwise KEEP or REVERT verdict
  - only a candidate judged strictly stronger than the incumbent with build, test, layout, and accessibility floor checks passing stands; non-improving candidates were reverted
metadata:
  local-adaptation: agent-autonomy-v1
---

# Visual ratchet

Replace single-pass reskinning and hygiene-only sign-off with a monotonic comparative loop anchored to live external exemplars. Validity checks (build, tests, contrast, zero overflow, lints) are the **floor**, never proof of visual craft.

## 1. Scope and legacy freeze

- Enumerate every surface, route, and state (`populated`, `empty`, `loading`, `error`, responsive viewports, themes) before editing.
- **When replacing an existing surface:** treat legacy code as inventory input for routes, data, and behaviors only. Build the replacement beside the old surface (new route, flag, or directory), record a parity matrix (`keep`, `replace`, `merge`, `drop`) with one-line reasons, switch traffic once parity holds, and remove the old surface in the switching change.

## 2. Role-matched live exemplars (proactive)

- Derive the domain, surface role, and aesthetic register from the target product itself.
- Proactively search and open live external exemplars matching **each distinct surface role** under change (never rely on memory, and never extrapolate one surface role to another — a landing page is not a reference for documentation, settings, or data tables). Treat any user-named site as a starting seed to expand across leading peers in the target domain, unless the user explicitly locks a single approved comp.
- On each exemplar route, walk the live page viewport by viewport so entrance motion runs; capture native-resolution screenshots across shipped widths, live computed styles/tokens (type, color, spacing, radii, borders), and live animation timings (`document.getAnimations()`).
- **When the surface under change includes motion, hero choreography, transitions, or canvas/WebGL loops:** load `contact-sheet` and capture multi-frame contact sheets (`scripts/capture.py` + `scripts/build_sheet.py --no-crop`) for both the animated external exemplars and your candidate — never infer or score reference animations from a single frozen still frame.

## 3. Baseline and structural round

1. Capture the **incumbent** rendered surface across the same viewports and states on disk (`incumbent-<surface>-<state>.png`).
2. Snapshot the files this round will touch into `.visual-ratchet/round-<n>/backup/` (works in both git and non-git workspaces without touching unrelated user edits).
3. Target the highest-impact structural gap identified against the exemplar (layout composition, visual hierarchy, density, typographic contrast, focal visual, empty-state craft, motion). Rebuild structure wholesale when the incumbent composition is the bottleneck rather than nudging tokens or borders in place.
4. Run the **validity floor** (`build`, `test`, zero horizontal overflow, accessibility/contrast floor). Fix floor failures before judging craft.
5. Capture the **candidate** rendered surface across the same viewports and states on disk (`candidate-<surface>-<state>.png`).

## 4. Native comparative verdict

Read `[exemplar, incumbent, candidate]` directly in one parallel image-read turn in the current session — do **not** spawn a background subagent and do **not** write shell/bitmap/crop scripts to inspect pixels.

Evaluate the rendered images directly against two pairwise questions:
1. **Dominance (`candidate` vs `incumbent`):** Does `candidate` clearly improve visual craft over `incumbent` without regressing hierarchy, clarity, or cohesion? Output `VERDICT: KEEP` or `VERDICT: REVERT` grounded in what is visible in the images.
2. **Gap (`candidate` vs `exemplar`):** Name the concrete structural ways `candidate` still loses to `exemplar`, or state `PARITY REACHED` when `candidate` matches or surpasses `exemplar`.

## 5. Monotonic ratchet and escalation

Record every round in `.visual-ratchet/log.md` (surface, exemplar URLs, artifact paths, floor results, critic verdict, action taken):

- **On `KEEP`:** promote `candidate` to the new `incumbent` (commit if in a git repository), then immediately start the next round on the highest remaining gap.
- **On `REVERT`:** restore exact bytes from `.visual-ratchet/round-<n>/backup/`, record the falsified hypothesis so it is never retried, and **escalate structural scale** on the next round (from style/token edits → component re-composition → page layout/IA replacement, or fetch a stronger external exemplar).
- **On `PARITY REACHED`:** advance to the next weakest surface or state, or acquire a higher-bar external exemplar in the domain (or motion verification via `contact-sheet`) and continue.

On open-ended quality goals, keep ratcheting without declaring "good enough" or asking the user to judge; stop only when the user stops the work or a genuine user-only blocker (`AGENTS.md` §1) occurs.
