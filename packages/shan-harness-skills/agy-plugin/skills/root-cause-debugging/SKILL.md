---
name: root-cause-debugging
description: Isolate and prove the real cause of a bug before patching. Use when investigating any defect, flaky failure, environment-specific bug, unexpected probe output, or whenever a prior fix failed and the user reports the problem still happens.
license: MIT
gate:
  - the failure was reproduced via a concrete test, command, or runtime probe, or every materially different route tried and the exact missing physical dependency were recorded
  - the measuring instrument and test environment were checked against the real failing environment before concluding a root cause
  - a behavioral verification exercising the failing path passed after the fix edit, and tested vs untested environments were stated explicitly
metadata:
  local-adaptation: agent-autonomy-v1
---

# Root-cause debugging

Reproduce the failure, prove the mechanism, and verify behaviorally. Treat "works on my machine" as a test-setup gap until alternate routes are exhausted.

## 1. Reproduce first

Run a concrete check that goes **red** on the reported symptom before changing production code.

- Match the failing conditions: target runtime, browser/device, OS, live vs. local build, data state, scroll/viewport/network state, and exact user inputs.
- When the first attempt does not reproduce, change the route materially — switch tool, browser, viewport/state, live URL vs. local mock, input hardness, or inspect primary platform docs and issue trackers for the exact API involved.
- Reserve "cannot reproduce" strictly for a concrete physical or access boundary (e.g., an unconnected physical device or private account) after alternate routes have been exhausted, and never label an unreproduced bug "fixed."

## 2. Audit the measuring instrument first

Whenever a probe shows an unexpected stall, empty output, or passes when the user still sees failure, suspect the probe before the product:

- Confirm the script runs in the same execution context (main world vs. isolated world, active vs. backgrounded/throttled tab, real build vs. stale bundle or wrong copy on disk).
- Cross-check with a second independent observation method (e.g., visual frames vs. DOM state, direct request vs. UI click, installed runtime path vs. repository source).

## 3. Competing hypotheses, then falsify

List at least **two** distinct hypotheses for the mechanism (e.g., timing vs. coordinate space, local code vs. platform/runtime behavior, data vs. caching).

- Design one small experiment or primary-source check that can **disprove** your leading hypothesis.
- Patch only after evidence isolates the mechanism; a compile check (`build`, `tsc`, `lint`) proves syntax, never that the bug is fixed.

## 4. Reset on contradiction

When a user reports "still broken," "same error," or "nothing changed" after a prior fix:

1. Discard the previous root-cause model instead of tweaking parameters around it.
2. Diff your test setup against the user's actual environment, version, and inputs.
3. Obtain a fresh reproduction or ask for the single missing user-only detail (device/browser/recording) before writing another patch.

## 5. Lock and report honestly

- Keep a behavioral regression test or repeatable probe covering the failing path.
- Report three facts clearly: **what reproduced**, **what verified the fix**, and **which real-world environments remain untested**.
