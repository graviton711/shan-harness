---
name: redesign-from-reference
description: Study a named reference's routes, sections, tokens and motion into a written brief, then replace an existing surface (site, console, app) with one designed from it, without inheriting the old layout. Use when the user says "take X as reference", "look at these sites", "redesign this", "match this level", or when the current UI is legacy and the new one must not be a reskin.
license: MIT
gate:
  - every reference route is listed and marked captured or skipped with a reason
  - the brief names a desktop and a mobile screenshot for every captured route
  - the brief records each band's scroll position and the motion that ran there
  - type, color, spacing, radius and border values are computed from the live page
  - every moving element has a recorded duration and easing
  - the brief maps each reference section to our surface and says what it does for the business
metadata:
  local-adaptation: agent-autonomy-v1
  sources: Martin Fowler, Strangler Fig Application (2004, updated 2024); Azure Architecture Center, Strangler Fig pattern; Thoughtworks, legacy modernization; MSR 2026, Behavioral Analysis of AI Code Generation Agents (edit vs rewrite signatures)
---

# Redesign from reference

Three failures this skill exists to prevent: the old UI survives because editing is cheaper than replacing; the reference is skimmed and then implemented from a vague impression; the goal is treated as one page instead of a system.

## 1. Scale statement before any work

Write the size of the job before touching code: how many surfaces (routes/pages), how many components, how many states per surface, how many services or data types. Then state the unit of work and how many turns it needs at one unit per turn. If the goal arrives as one sentence, the first deliverable is this decomposition, not a page.

## 2. Freeze the old surface

The old code is **inventory input, not design input**. While designing the new surface:
- Do not read old components for style or structure. Read them only to enumerate routes, data, and behaviors that must survive.
- Do not diff the new design against the old one. The comparison is against the reference brief.
- Build the new surface **beside** the old one (a new route, a flag, a new directory). Never edit the old surface into the new shape — that is how the old layout survives.

## 3. Reference brief is an artifact, not a glance

Create `docs/references/<site>.md` before implementation:

- Route inventory: every public route from the reference's nav, footer and sitemap — not just the landing page. Mark each `captured` or `skipped: <reason>`.
- Section-by-section inventory of the reference: every block, in order, with what it contains.
- Tokens: type scale, spacing rhythm, colors, radii, borders — computed values from the live page, not sampled from a screenshot.
- Motion: what moves, when, duration/easing — from `document.getAnimations()` and frame bursts; no motion claim without timings.
- Evidence: screenshots at more than one width (desktop and mobile), at least one per route and section. A single fetch or a landing-page glance is not a reference study.
- The **why**: what each section is doing for the business (proof, pricing, trust, conversion).
- Coverage matrix: reference surface × our surface → `same`, `adapted`, `missing`, `not applicable`.

A one-line summary is not a brief, and a landing-page-only capture is not a reference. If the brief is missing, implementation is blocked. Capture in this order:

1. Enumerate routes from the nav, footer and sitemap. A route behind a login is opened, not assumed: use the user's browser and, when the session is absent, hand off the login. A skip needs a reason the user gave or a URL that does not exist; "it looked gated" is not a capture.
2. On each route, start at the top and scroll one viewport at a time, pausing at each band long enough for its entrance motion to finish.
3. Record the band's scroll position, its computed styles and the animations that ran there.
4. Screenshot desktop and mobile before moving on.

A jump to the bottom and back is not a walk: it skips the motion that only runs while a band enters.

## 4. Parity matrix

List every surface and route the old product had. For each: `keep`, `replace`, `merge`, `drop`. Justify each in one line against the new product, not the old code. Nothing is dropped silently; nothing is kept just because it exists.

## 5. Build order

1. Shell and navigation (the new IA).
2. One surface end-to-end, to the reference's level.
3. Remaining surfaces, one per slice.
4. Switch traffic to the new surface; keep the old route until parity.
5. Delete the old surface in the same change that switches.

## 6. Done

- The scale statement exists and the surface count matches it.
- The reference brief exists with a coverage matrix; every `missing` is either built or explicitly deferred with a reason.
- The reference route inventory exists and every route is captured or named as skipped with a reason.
- No old component was edited into the new design.
- The rendered new surface was inspected live (see `live-verification`).
