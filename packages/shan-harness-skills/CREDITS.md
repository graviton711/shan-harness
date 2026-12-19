# Credits and provenance ? shan-harness-skills

`shan-harness-skills` is the opt-in companion bundle to the `shan-harness` OpenCode guardrail. It contains the 110-skill catalogue, the legacy Antigravity bundle, `AGENTS.md`, and the installer. The guardrail plugins themselves live in the root `shan-harness` package; this bundle installs them alongside the skills.

The bundle's own glue (installer, hooks, scripts, and text authored for this repository) is MIT licensed under the root `LICENSE`. **The skills are a curated collection:** many were written by other people and carry their own author and license metadata. Each skill keeps its original files, and any `LICENSE`, `COPYING`, or `NOTICE` file inside a skill directory is preserved verbatim.

## Skills with their own bundled license files

These are the clearest third-party attributions: the upstream license text ships inside the skill directory.

| Skill | License file | Copyright / license |
|---|---|---|
| `anti-defensive-writing` | `LICENSE` | MIT License ? Copyright (c) 2026 Kiterlin |
| `deep-research` | `LICENSE` | MIT License ? Copyright (c) 2025 Bytedance Ltd. and/or its affiliates |
| `docs-writing` | `LICENSE` | Apache License ? "Licensor" shall mean the copyright owner or entity authorized by |
| `dream-loop` | `LICENSE` | MIT License ? Copyright (c) 2026 Anshu Chimala |
| `emil-design-eng` | `LICENSE` | MIT License ? Copyright (c) 2026 Emil Kowalski |
| `humanizer` | `LICENSE` | MIT License ? Copyright (c) 2025 Siqi Chen |
| `png2svg` | `LICENSE` | MIT License ? Copyright (c) 2026 Ian Nuttall |
| `ui-test` | `LICENSE.txt` | MIT License ? Copyright (c) 2026 Browserbase, Inc. |

## Skills that declare a third-party author

Declared in the skill's YAML frontmatter (top-level `author` or `metadata.author`).

| Skill | Declared author | Declared license |
|---|---|---|
| `adversarial-ux-test` | Omni @ Comelse (skill author field) | MIT |
| `angry-user-simulator` | Pramod (skill author field) | MIT |
| `archviz` | https://github.com/arjun988 (metadata.author) | MIT |
| `blender-director` | https://github.com/arjun988 (metadata.author) | MIT |
| `blender-modeler` | https://github.com/arjun988 (metadata.author) | MIT |
| `camera-cinematography` | https://github.com/arjun988 (metadata.author) | MIT |
| `create-business` | wondelai (metadata.author) | MIT |
| `grow-business` | wondelai (metadata.author) | MIT |
| `improve-business` | wondelai (metadata.author) | MIT |
| `lighting` | https://github.com/arjun988 (metadata.author) | MIT |
| `lookdev` | https://github.com/arjun988 (metadata.author) | MIT |
| `materials` | https://github.com/arjun988 (metadata.author) | MIT |
| `motion-design` | LottieFiles (metadata.author) | MIT |
| `png2svg` | iannuttall (metadata.author) | MIT |
| `rendering` | https://github.com/arjun988 (metadata.author) | MIT |
| `ui-test` | browserbase (metadata.author) | MIT |

## Full skill catalogue

`License` is what the skill's own frontmatter declares; `not declared` means the skill file carries no license field (the bundle's MIT `LICENSE` applies to the repository glue, not as a claim of authorship over third-party work). `Authored gate:` marks the five skills that declare a `gate:` checklist used by the work-state gate.

| Skill | Declared author | Declared license | Authored gate |
|---|---|---|---|
| `acquire-codebase-knowledge` | not declared | MIT |  |
| `adversarial-ux-test` | Omni @ Comelse (skill author field) | MIT |  |
| `angry-user-simulator` | Pramod (skill author field) | MIT |  |
| `anti-defensive-writing` | not declared | not declared |  |
| `archviz` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `audience-research` | not declared | not declared |  |
| `blender-director` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `blender-modeler` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `brand-context` | not declared | not declared |  |
| `brand-guidelines` | not declared | not declared |  |
| `brand-identity` | not declared | not declared |  |
| `brand-naming` | not declared | not declared |  |
| `brand-positioning` | not declared | not declared |  |
| `brand-story` | not declared | not declared |  |
| `brand-strategy` | not declared | not declared |  |
| `brand-voice` | not declared | not declared |  |
| `bug-report` | not declared | not declared |  |
| `business-model` | not declared | not declared |  |
| `camera-cinematography` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `charter-exploration` | not declared | not declared |  |
| `code-review-and-quality` | not declared | not declared | yes |
| `code-simplification` | not declared | not declared |  |
| `competitive-battlecard` | not declared | not declared |  |
| `contact-sheet` | not declared | not declared | yes |
| `create-business` | wondelai (metadata.author) | MIT |  |
| `deep-research` | not declared | not declared |  |
| `direct-response-copy` | not declared | not declared |  |
| `doc-cleanup` | not declared | not declared |  |
| `docs-writing` | not declared | Apache-2.0 | yes |
| `doubt-driven-development` | not declared | not declared | yes |
| `dream-loop` | not declared | MIT |  |
| `emil-design-eng` | not declared | not declared |  |
| `empirical-limits` | not declared | MIT | yes |
| `evaluating-startup-ideas` | not declared | not declared |  |
| `explore-software` | not declared | not declared |  |
| `first-screen-check` | not declared | not declared |  |
| `founder-competitors` | not declared | not declared |  |
| `founder-pricing` | not declared | not declared |  |
| `git-commit-push` | not declared | MIT |  |
| `grow-business` | wondelai (metadata.author) | MIT |  |
| `gtm-strategy` | not declared | not declared |  |
| `humanizer` | not declared | MIT |  |
| `ideal-customer-profile` | not declared | not declared |  |
| `impeccable` | not declared | Apache 2.0 |  |
| `improve-business` | wondelai (metadata.author) | MIT |  |
| `incremental-implementation` | not declared | not declared |  |
| `landing-page` | not declared | not declared |  |
| `lighting` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `live-verification` | not declared | MIT | yes |
| `llm-application-dev-embedding-strategies` | not declared | not declared |  |
| `llm-application-dev-hybrid-search-implementation` | not declared | not declared |  |
| `llm-application-dev-langchain-architecture` | not declared | not declared |  |
| `llm-application-dev-llm-evaluation` | not declared | not declared |  |
| `llm-application-dev-prompt-engineering-patterns` | not declared | not declared |  |
| `llm-application-dev-rag-implementation` | not declared | not declared |  |
| `llm-application-dev-similarity-search-patterns` | not declared | not declared |  |
| `llm-application-dev-vector-index-tuning` | not declared | not declared |  |
| `logo-design` | not declared | not declared |  |
| `lookdev` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `market-sizing` | not declared | not declared |  |
| `materials` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `monetization-strategy` | not declared | not declared |  |
| `motion-design` | LottieFiles (metadata.author) | MIT |  |
| `north-star-metric` | not declared | not declared |  |
| `obsidian-vault` | not declared | MIT |  |
| `orient-to-software` | not declared | not declared |  |
| `paas-product-grammar` | not declared | MIT | yes |
| `planning-and-task-breakdown` | not declared | not declared |  |
| `png2svg` | iannuttall (metadata.author) | MIT | yes |
| `positioning-angles` | not declared | not declared |  |
| `pre-mortem` | shan-harness (local) | MIT | yes |
| `pricing-strategy` | not declared | not declared |  |
| `rendering` | https://github.com/arjun988 (metadata.author) | MIT |  |
| `root-cause-debugging` | shan-harness (local) | MIT | yes |
| `self-goal` | not declared | MIT |  |
| `seo-content` | not declared | not declared |  |
| `site-audit` | not declared | not declared |  |
| `spec-driven-development` | not declared | not declared | yes |
| `subagent-orchestration` | shan-harness (local) | MIT | yes |
| `test-driven-development` | not declared | not declared | yes |
| `testing` | not declared | not declared | yes |
| `threejs-atmosphere-aerial-perspective` | not declared | not declared |  |
| `threejs-bloom` | not declared | not declared |  |
| `threejs-camera-direction` | not declared | not declared |  |
| `threejs-exposure-color-grading` | not declared | not declared |  |
| `threejs-image-pipeline` | not declared | not declared |  |
| `threejs-parallax-occlusion-mapping` | not declared | not declared |  |
| `threejs-precipitation-surfaces` | not declared | not declared |  |
| `threejs-procedural-animation` | not declared | not declared |  |
| `threejs-procedural-architecture` | not declared | not declared |  |
| `threejs-procedural-fields` | not declared | not declared |  |
| `threejs-procedural-geometry` | not declared | not declared |  |
| `threejs-procedural-materials` | not declared | not declared |  |
| `threejs-procedural-planets` | not declared | not declared |  |
| `threejs-procedural-vegetation` | not declared | not declared |  |
| `threejs-procedural-vfx` | not declared | not declared |  |
| `threejs-raymarched-space-effects` | not declared | not declared |  |
| `threejs-screen-space-ambient-occlusion` | not declared | not declared |  |
| `threejs-shadow-systems` | not declared | not declared |  |
| `threejs-skill-router` | not declared | not declared |  |
| `threejs-spectral-ocean` | not declared | not declared |  |
| `threejs-temporal-surfaces` | not declared | not declared |  |
| `threejs-visual-validation` | not declared | not declared |  |
| `threejs-volumetric-clouds` | not declared | not declared |  |
| `threejs-water-optics` | not declared | not declared |  |
| `ui-animation` | not declared | not declared |  |
| `ui-test` | browserbase (metadata.author) | MIT |  |
| `using-agent-skills` | not declared | not declared |  |
| `visual-ratchet` | not declared | MIT | yes |
| `writing-for-agents` | not declared | not declared |  |

## Corrections

If you own a skill in this catalogue and want its attribution, license notice, or content corrected or removed, open an issue at https://github.com/graviton711/shan-harness/issues.
