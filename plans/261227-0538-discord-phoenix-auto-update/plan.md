---
title: "Discord Phoenix automatic updates"
description: "Add a self-contained desktop launcher that checks Discord's official Phoenix manifest, safely patches updates, and preserves rollback."
status: in-progress
priority: P1
effort: 10d
branch: main
tags: [feature, backend, infra]
blockedBy: []
blocks: []
created: 2026-12-27
---

# Discord Phoenix automatic updates

## Overview

Add a desktop launcher that checks Discord's official Phoenix Development manifest, downloads newer packages, verifies Discord's original signature, applies all required patches, signs the result with the user's certificate, and activates it automatically. Offline use or any failure leaves the last working version available.

## Scope Challenge

- Existing code: reuse manifest validation, package download, SHA-256 checks, Brotli/TAR extraction, binary patches, and staged output in `src/desktop/` and `scripts/patchDesktop.ts`.
- Requested scope: automatic check and update for Discord Phoenix on macOS, Windows, and Linux, using only official Phoenix packages.
- Complexity: four phases separate the shared patch pipeline, transactional updater, native launcher, and cross-platform release gates.
- Selected mode: HOLD SCOPE. Android, launcher self-update, delta packages, background replacement of running apps, a compatibility feed, and third-party update servers are excluded.

## Architecture

`Launcher → recover/validate state → official Phoenix manifest → compare update identity → download + verify Discord → patch + brand + re-sign → durable staging → activate when unused → verify + launch`

The launcher is a Node Single Executable Application (SEA), so users do not install Node. Update identity includes the channel, platform, architecture, upstream version and hash, patcher version, and normalized patch options. Directory names use a collision-free hash of that identity. Windows/Linux use immutable version directories; macOS publishes a complete bundle to a stable outer `.app` path after all app processes exit.

A canonical hash manifest covers every installed file. Reliable stock-updater disablement and full-tree verification are release gates. State uses a pending transaction, redundant last-known-good copy, per-installation manifests, and durable flush/rename ordering. Separate update locks and active-installation leases prevent concurrent publication or deletion.

## Phases

| #   | Phase                                                                            | Status  |
| --- | -------------------------------------------------------------------------------- | ------- |
| 1   | [Shared patch and install pipeline](./phase-01-start.md)                         | Pending |
| 2   | [Transactional updater core](./phase-02-updater-core.md)                         | Pending |
| 3   | [Launcher and platform integration](./phase-03-launcher-platform-integration.md) | Pending |
| 4   | [Verification and documentation](./phase-04-verification-and-documentation.md)   | Pending |

## Load-Bearing Assumptions

- Discord retains compatible Phoenix manifest fields and package layouts; mismatches fail closed.
- Automatic activation is allowed for a previously unseen Phoenix package only after origin, publisher signature where available, exact hashes, required patch results, and post-patch signing all pass.
- Discord's stock updater can be disabled or fully isolated on each updater-enabled target. Otherwise that target remains manual-only.
- The managed install root is user-writable. Existing unmanaged installations require an explicit import; no silent elevation or migration.
- SEA launchers must pass native startup/update/rollback tests for every enabled target. macOS x64 and Windows ARM64 require particular attention and remain manual-only if those gates fail.

## Success Criteria

- [ ] A managed installation checks only Discord's official Phoenix Development channel and launches without downloading when the same verified identity is current.
- [ ] A newer package is publisher-verified where supported, hash-verified, strictly patched, consistently branded, signed with the configured project certificate, and activated automatically.
- [ ] Offline use, timeouts, bad signatures/hashes, unsupported patches, resource-limit violations, corrupt state, full disks, permission errors, and concurrent launches preserve a usable known-good version.
- [ ] Rollback pins the rejected update identity so it is not reinstalled automatically; one previous working version is retained.
- [ ] Launchers run without system Node and pass native tests on every updater-enabled platform/architecture.

## Implementation Status — 2026-12-27

- Phases 1–3 are implemented and checked. Phase 4 retains native-release verification work.
- Verification: 74 tests, Astro typecheck, formatting, and production build all pass.
- Native evidence: macOS ARM64 SEA built with official Node, `--help` startup, code-signature verification, real app import into a temporary managed root, live manifest check, and portable launcher-root discovery all pass.
- Remaining gates: run the new workflow on Windows/Linux/macOS targets, keep Windows ARM64 manual-only until its self-hosted gate passes, and test a real future Discord update when published.
- Node runtime downloads are checked against Node's HTTPS-published `SHASUMS256.txt`; they are not GPG-signature verified. This is a residual supply-chain limitation, not a claim of signed-metadata verification.

## Red Team Review

### Session — 2026-12-27

**Findings:** 15 consolidated groups (14 accepted, 1 rejected)

| #   | Finding                                                            | Severity | Disposition | Applied To                                                                 |
| --- | ------------------------------------------------------------------ | -------- | ----------- | -------------------------------------------------------------------------- |
| 1   | Access-gate and expiry patch results are not strict enough         | Critical | Accept      | Phases 1–2                                                                 |
| 2   | Stock-updater races and incomplete integrity checks                | Critical | Accept      | Phases 1–3                                                                 |
| 3   | Same-version identities collide in directory names                 | High     | Accept      | Phases 1–2                                                                 |
| 4   | Activation lacks crash durability and state recovery               | High     | Accept      | Phase 2                                                                    |
| 5   | Update locks do not cover every running installation               | High     | Accept      | Phase 2                                                                    |
| 6   | Manual rollback can immediately reinstall the rejected build       | High     | Accept      | Phase 2                                                                    |
| 7   | Install locations and web/ZIP delivery are undefined               | High     | Accept      | Phases 2–4                                                                 |
| 8   | Windows ARM64 and other targets lack explicit release gates        | High     | Accept      | Phases 3–4                                                                 |
| 9   | Structural macOS signing does not prove OS trust or continuity     | High     | Accept      | Phases 3–4                                                                 |
| 10  | The shared Phoenix branding pipeline does not exist                | High     | Accept      | Phases 1 and 3                                                             |
| 11  | Archive paths can collide on case-insensitive filesystems          | Medium   | Accept      | Phase 1                                                                    |
| 12  | Extraction, retained versions, and logs need hard resource bounds  | Medium   | Accept      | Phases 1–2                                                                 |
| 13  | Upstream publisher authenticity needs verification before patching | High     | Accept      | Phases 2–3                                                                 |
| 14  | SEA target binaries need exact version and digest pinning          | Medium   | Accept      | Phase 3                                                                    |
| 15  | Authenticated revocation/minimum-safe-version feed                 | Medium   | Reject      | Requires unrequested external feed; no silent downgrade remains the policy |

## Validation Log

### Session 1 — 2026-12-27

**Trigger:** Confirm update policy and red-team changes before implementation.

**Questions asked:** 4

1. **Scope:** How should previously unseen builds be handled? Options were automatic after valid patches, signed compatibility feed, or ask first. **Custom answer:** "Chỉ cài bản update phoenix".
2. **Assumption:** Can new Phoenix builds install after hash and required patch checks? **Custom answer:** "App đang được kí bởi chữ kí của tôi, nên là tôi chưa rõ so sánh chữ kí của cái gì". Resolved by explaining Discord signature verification before patch and user signing after patch.
3. **Architecture:** Which policy applies to new Phoenix builds? **Answer:** "Tự động sau kiểm tra (Recommended)".
4. **Risks:** How should the 14 accepted red-team groups be handled? **Answer:** "Áp dụng tất cả (Recommended)".

#### Confirmed Decisions

- Use only Discord's official Phoenix Development packages; do not switch channels.
- Automatically activate previously unseen builds only after all verification and required patches pass.
- Verify Discord's original publisher before modification, then re-sign with the user's configured certificate.
- Apply all 14 accepted red-team groups; no separate compatibility/revocation feed in this plan.

#### Impact on Phases

- Phase 1: strict patch reports, canonical file manifests, safe extraction, shared branding, and update identity.
- Phase 2: durable transactions, full-tree verification, process leases, recovery, and rollback pinning.
- Phase 3: publisher verification, user signing, stable macOS identity, managed install locations, and pinned SEA inputs.
- Phase 4: native release gates, failure/crash injection, and user documentation.

### Verification Results

- **Tier:** Standard
- **Claims checked:** 40
- **Verified:** 40 | **Failed:** 0 | **Unverified:** 0
- Evidence included the existing Discord manifest and package guards, private staging helpers, patch warning behavior, native patch error handling, browser/CLI consumers, supported platform values, packaging gaps, and the Node SEA documentation.

### Whole-Plan Consistency Sweep

- Files reread: `plan.md`, `phase-01-start.md`, `phase-02-updater-core.md`, `phase-03-launcher-platform-integration.md`, `phase-04-verification-and-documentation.md`.
- Decision deltas checked: 16 (14 accepted red-team groups plus official-Phoenix-only scope and automatic-after-verification policy).
- Reconciled stale references: version-only paths, executable-only hashes, single-copy state, unleased launches, optional expiry, unpinned SEA inputs, and unspecified manual-only targets.
- Unresolved contradictions: 0.
