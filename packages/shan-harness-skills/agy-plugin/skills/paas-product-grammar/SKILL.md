---
name: paas-product-grammar
description: The product grammar of a PaaS/SaaS hosting platform — surfaces, console IA, settings, plans, quotas, copy register, trust pages. Use when building or reviewing anything a hosting-platform customer sees: console, settings, pricing, onboarding, service catalog, status, docs.
license: MIT
gate:
  - every interactive control on the reviewed surface is listed, and each is captured in the states it can be in (default, hover, focus, open, disabled)
  - the browser's own surfaces on that page (caret, text selection, scrollbars, focus ring, native control popups such as select) are themed from the palette or explicitly left default
metadata:
  local-adaptation: agent-autonomy-v1
  sources: railway.com/guides/what-is-a-paas-developer-guide-2026; labhub PaaS Comparison 2026; devopsschool Cloud Product Manager blueprint; AWS Service Catalog quotas; Render/Heroku product surfaces
---

# PaaS product grammar

A generated console fails when it is built as "a dashboard with good visuals" instead of "a hosting platform". This skill is the grammar a PaaS is expected to have, independent of any one vendor. Apply it as a checklist, not as inspiration.

## What the product is (five axes)

Every hosting platform makes five decisions a customer feels: deploy model (git push, container, image), persistence (always-on with disk vs scale-to-zero), networking (public HTTP, private network, regions, custom domains/TLS), billing (flat instance, usage, seats, overage), operations (logs, metrics, deploys, rollback, status). A surface that hides one of these from the customer is incomplete. Source: Railway's 2026 PaaS guide; LabHub's PaaS comparison.

## Surface inventory

A console is expected to have, at minimum:

- Project/home: environments, recent deploys, resource health.
- Services: web, worker, cron, static, private service; each with runtime, region, instances, health.
- Data: managed Postgres/MySQL/Redis/object storage, each with connection info, backups, limits.
- Configuration: environment variables/secrets, build settings, domains and TLS, integrations.
- Observability: logs, metrics, deploy history with rollback.
- Account/org: members and roles, billing, usage/quotas, API keys, audit log.
- Public trust: status page, SLA/availability tier, security, changelog, docs, pricing.

Missing surfaces are product gaps, not UI gaps.

## Settings IA (the correction that shipped)

Settings is a **nav plus sectioned rows**, never a floating modal with prose. Sections: General, Members, Billing, Usage, Domains, Environment, Integrations, Security, Notifications, Danger zone. Every row is label + current value + one action. A settings page never explains the platform's build status, internal history, or what the previous console did — that is engineering commentary on a customer surface.

## Plans and quotas

Express plans in the platform's resource units (cores, GB RAM, hours, services, seats), with enforcement, overage behavior, upgrade path, and a spend cap. A limit the customer cannot see is a support ticket; a limit they can see is a plan. Quota surfaces belong in the console, not only in docs. Source: AWS Service Catalog quota model.

## Copy register

Customer surfaces carry product copy only. Banned on any customer-visible page: "current build", "old console", "not used here", "for now", "TODO", "dev only", "we will", internal ticket ids, changelog prose in settings. Status, error, empty and upgrade copy state what is true and what the customer can do next. Source: Cloud PM practice — launch notes and runbooks live in docs, not in the product UI.

## Cloud PM checklist (apply per surface)

1. Which of the five axes does this surface expose or hide?
2. Which inventory item does it belong to? If none, why does it exist?
3. Settings: nav + rows, no prose, no build commentary.
4. Limits: visible, enforced, with an upgrade path.
5. Trust: status/SLA/security/changelog reachable from the product.
6. Copy: reads like a product, not an engineering log.
7. States: empty, loading, error, success, over-quota — all designed.
8. Roles: owner, member, viewer — what each can see and do.
9. Billing: what this action costs or consumes.
10. Onboarding: does a new customer reach a running service without reading a doc?

## Non-goals

This skill does not choose your pricing numbers or your infrastructure vendor; it defines what a hosting product must expose so those choices are visible and coherent.
