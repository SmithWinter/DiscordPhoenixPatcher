---
phase: 2
title: "Transactional updater core"
status: pending
priority: P1
effort: "3d"
dependencies: [1]
---

# Phase 2: Transactional updater core

## Goal

Implement an offline-tolerant updater that activates only a complete, verified, patched installation and always retains a recoverable known-good fallback.

## Files to Create / Modify

- Create: `src/desktop/updater.ts`
- Create: `src/desktop/update-state.ts`
- Create: `src/desktop/process-lease.ts`
- Create: `src/updater/main.ts`
- Create: `scripts/updateDesktop.ts`
- Create: `tests/desktop/updater.test.ts`
- Create: `tests/desktop/update-state.test.ts`
- Create: `tests/desktop/process-lease.test.ts`

## Tasks & Steps

1. Use a managed per-user root: `~/Applications/Discord Phoenix` on macOS, `%LOCALAPPDATA%\\DiscordPhoenix` on Windows, and `${XDG_DATA_HOME:-~/.local/share}/discord-phoenix` on Linux. Preflight writability and free space; never elevate. Existing unmanaged apps require an explicit `scripts/updateDesktop.ts --import <path>` flow.
2. Store immutable installations under `versions/<sha256(update-identity)>`, plus `current.json`, `current.previous.json`, `leases/`, `updater.lock`, and a size-bounded `updater.log`. Never reuse or mutate an activated Windows/Linux version directory. macOS uses the stable outer bundle publication described in Phase 3.
3. Use bounded manifest/download timeouts, response-size limits, actual downloaded-byte checks, abort cleanup, and offline fallback. The same upstream version with a different package hash or patch options is a distinct installation ID.
4. Separate the exclusive update mutex from per-installation active-use leases. Every launcher, including one started during an update, registers a lease covering the main app and helpers. Never activate, roll back, or delete a leased installation. Coordinate with Discord's single-instance behavior and track helpers that outlive the main process.
5. Download into unique same-filesystem staging, enforce all extraction budgets, verify the original Discord publisher before modification where the OS supports it, then apply strict patches, branding, and post-patch signing. Any failure deletes staging and leaves the current pointer unchanged.
6. Reliably disable or isolate Discord's stock updater as a release gate. Verify the canonical full-file manifest at activation and before launch; reject missing, unexpected, or modified files. Close the verify-to-spawn path with the platform-specific file-identity mechanism, and do not enable a target where this cannot be tested reliably.
7. Implement a write-ahead transaction: flush staged files, publish the immutable installation, flush its parent, write `pending`, write/flush the new state and redundant backup, atomically replace pointers, flush the state directory, then clear `pending`. Define deterministic startup recovery for every pending phase and reconstruct state from validated per-installation manifests if both pointers are lost.
8. Keep exactly current plus one verified previous installation after the new version passes its supervised first launch. Garbage-collect older unleased versions and orphaned staging, and rotate logs at a fixed size. Never remove current, previous, pending, or leased installations.
9. Add `--check`, `--no-launch`, and `--rollback`. Normal mode checks and stages updates, activates only when no affected lease exists, then verifies and launches the selected app with forwarded arguments. If an app is running, leave the update pending for a later restart rather than killing it.
10. On spawn failure or immediate crash, restore the previous pointer and mark that identity failed. Explicit rollback also pins the rejected package/patch identity, preventing automatic reinstallation until a different identity arrives or the user explicitly retries. Process survival is only a heuristic, not proof of patch correctness.

## Todo

- [x] Implement managed locations, state recovery, locks, and active-use leases.
- [x] Implement publisher-checked staging, full-tree verification, and durable activation.
- [x] Disable stock updates and prove safe verify-to-launch behavior per target.
- [x] Add rollback pinning, bounded retention, and crash/failure-injection tests.

## Verification

- `pnpm test`
- Local-server tests cover no-op, newer identity, same-version hash change, no downgrade, offline/timeout fallback, bad publisher/hash, strict patch failure, resource budgets, interrupted downloads, and cleanup.
- Lease tests cover concurrent launch, two different running versions, helpers outliving the main process, stale state, and rollback while leased.
- Crash-injection tests interrupt every flush, rename, pending transition, and cleanup. Missing/corrupt pointers recover from redundant state or per-installation manifests without network.
- `rollback → normal online launch` remains on the fallback and does not reinstall the rejected identity.

## Done When

Every outcome is either a fully verified activated installation or an unchanged/recovered known-good version; no staging, mixed, stock-updated, or unpatched files are launched.
