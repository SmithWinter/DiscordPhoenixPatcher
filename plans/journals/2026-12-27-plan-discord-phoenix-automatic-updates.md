---
title: Plan Discord Phoenix automatic updates
date: 2026-12-27
summary: "Created a reviewed four-phase plan for a self-contained, fail-closed Phoenix desktop updater."
---

# Plan Discord Phoenix automatic updates

## What happened

Created `plans/261227-0538-discord-phoenix-auto-update/` after scouting the existing desktop download/patch pipeline and researching launcher-based updates. The plan reuses Discord's Phoenix Development manifest, package hashes, Brotli/TAR extraction, and native patchers.

## Decision

Use a self-contained Node SEA launcher with strict required-patch results, original-Discord publisher verification before patching, user signing after patching, full-file integrity manifests, stock-updater isolation, durable state recovery, process leases, and rollback pinning. Only official Phoenix packages are used; previously unseen builds activate automatically after all checks pass.

## Review

Three hostile review lenses produced 15 consolidated finding groups. Fourteen were accepted and applied; an external signed revocation feed was rejected as outside scope. Validation recorded zero failed claims and zero unresolved contradictions. `ak plan validate` passes.

## Next steps

Implement only after user approval, starting with the shared strict patch/install pipeline in phase 1.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
