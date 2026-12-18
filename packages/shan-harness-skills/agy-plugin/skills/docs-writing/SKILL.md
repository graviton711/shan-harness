---
name: docs-writing
description: Write, review, or rewrite technical documentation and module READMEs for immediate comprehension. Use for architecture docs, repository documentation, and prose that sounds mechanical or AI-generated. Select details for the reader, lead with observable behavior, and review whole paragraphs for clarity.
license: Apache-2.0
gate:
  - the target document file was written or edited in this work log
  - the edited file was read after the last edit
  - the source or code the document describes was read in this work log before the edit
metadata:
  upstream: docker/docs
  upstream-commit: 16e452c8eaea26cec842cbf1065037fb2015001f
  local-adaptation: opencode-docs-writing-v1
---

# Documentation writing

Read repository instructions and the target document before editing. Preserve its language, useful terminology, paths, factual scope, and existing documentation layout, including module READMEs. Use [the Docker style guide](references/docker-style.md) for prose principles, especially Explain technical behavior, Scope preservation, and Conciseness. Repository conventions take precedence over Docker-specific product terminology, dates, US English, formatting, site metadata, and tooling.

## Workflow

1. Identify the reader's question or decision, document type, and requested scope. Read surrounding sections and the code or other evidence needed to verify behavior.
2. Select the information the reader needs. Establish the module's main role and observable behavior before internal details. Include identifiers, validation cases, and limits when they help the reader use, review, or change it.
3. Draft or rewrite the paragraph around that main point. Correcting isolated words does not finish an edit when the paragraph remains difficult to follow. Keep precise technical terms and clarify the surrounding prose.
4. Read the complete edited passage as an experienced colleague encountering it for the first time. Fix sentences that require a second reading; each paragraph should develop one main point in a logical order.
5. Compare with the source and evidence. Preserve necessary conditions, uncertainty, warnings, permissions, and failure behavior. Keep proposed behavior visibly distinct from what is implemented. Verify paths, examples, and claims; report only checks actually performed.

## Prose review

- Lead with the outcome or behavior relevant to the reader, then add implementation details needed to explain it.
- Prefer named actors, concrete actions, and direct verbs. Replace invented labels and piles of nouns with the relationship they describe.
- State what the module does. Mention what it does not do only when that boundary prevents a likely mistake or changes a reader's decision. Load the `anti-defensive-writing` skill when revising unnecessary caveats, negative framing, or disclaimer-heavy prose.
- Keep caveats and exceptions near the action or claim they qualify. Avoid front-loading an overview with unrelated edge cases.
- Avoid narrating every function in execution order when a short description of behavior serves the reader better. Use a compact reference table only when exact interfaces are what the reader needs.
- Remove repeated background, empty transitions, and summaries that merely restate the preceding text. Explain why when it changes understanding or prevents misuse.
- Keep detail proportional to the page's purpose. A focused README need not become an exhaustive API reference. Preserve useful existing sections; omit empty template sections.
- Review the rewritten text again. A local correction can recreate the same awkward pattern elsewhere. Judge meaning and flow as well as individual word choices.

Use `humanizer` when repository instructions require it. Apply its wording guidance to prose while this skill governs reader needs, structure, and technical-document review. In all passes, keep facts and uncertainty accurate. Return the final prose or file changes without an unsolicited editing report.

## OpenCode integration

This adaptation contains no hooks or automatic Git actions. Use the repository's existing verification tools when appropriate. Creating branches, committing, publishing, adding frontmatter, and Docker lint scripts are not part of this portable workflow. Follow the user's authorized task and the target repository's rules.

The unmodified upstream skill is retained in `.upstream/SKILL.md`. This skill is based on Docker Docs writing guidance, adapted for OpenCode and repository documentation in the requested language.
