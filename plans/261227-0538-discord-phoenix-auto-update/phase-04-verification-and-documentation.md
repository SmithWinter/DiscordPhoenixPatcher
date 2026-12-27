---
phase: 4
title: "Verification and documentation"
status: pending
priority: P1
effort: "2d"
dependencies: [1, 2, 3]
---

# Phase 4: Verification and documentation

## Goal

Prove update and recovery safety on every supported desktop target and document normal, offline, signing, and recovery workflows.

## Files to Create / Modify

- Create: `.github/workflows/updater.yml`
- Create: `tests/desktop/updater.integration.test.ts`
- Create: `tests/desktop/fixtures/README.md`
- Modify: `README.md`
- Modify: `src/web/components/DesktopDownload.svelte`
- Modify: `package.json`

## Tasks & Steps

1. Add a local manifest/package test server and small synthetic fixtures. Keep Discord packages, signing private keys, and account data out of the repository and CI cache.
2. Run end-to-end tests for first import, no-op check, automatic update, same-version hash/options change, process/helper exit, rollback pin, offline launch, corrupt package/state, incompatible gate/expiry patch, stock-updater modification, resource-only modification, archive collisions, extraction limits, disk exhaustion, and concurrent launches.
3. Inject process death before and after every download, flush, rename, pending transition, pointer backup, activation, and cleanup. Prove deterministic recovery without launching partial or mixed installations.
4. Publish an explicit platform/architecture support matrix covering macOS x64/arm64, Windows x64/arm64, and Linux x64/arm64. Every updater-enabled combination requires native startup, update, launch, rollback, and relaunch tests. Missing hosted runners require a self-hosted/manual release gate; otherwise that combination remains manual-only.
5. Run real OS checks for macOS quarantine/Gatekeeper, signing, notarization where distributed, Keychain/TCC continuity, and stable bundle identity; Windows process trees, Authenticode, SmartScreen, long paths, and antivirus interference; Linux permissions, filesystems, `noexec` homes, and `SIGKILL` cleanup.
6. Add an opt-in live Phoenix Development manifest test for metadata and original-signature validation. Full package downloads remain manual/release tests because of size.
7. Document automatic update policy, official-only channel, original-Discord versus user signing, managed locations, offline behavior, `--check`, `--rollback`, rejected-identity pinning, `--no-updater`, retention/log limits, disk requirements, and explicit import of existing installations.
8. Label browser app-only ZIP downloads as lacking automatic updates. Run existing Astro/type/format checks and confirm Android behavior remains unchanged.

## Todo

- [x] Add synthetic end-to-end fixtures, crash injection, and recovery tests.
- [x] Add native release gates for every updater-enabled target.
- [ ] Verify real OS signing, trust, permissions, and process behavior on the full target matrix.
- [x] Document update/rollback workflows and manual-only distribution paths.

## Verification

- `pnpm test`
- `pnpm build`
- `ak plan validate plans/261227-0538-discord-phoenix-auto-update`
- Every enabled target passes update → launch → rollback → launch, including interrupted and concurrent cases.
- A reviewer can follow `README.md` to import/build, update, and recover without internal knowledge.

## Done When

Automated and native tests demonstrate automatic updates for compatible official Phoenix releases while every simulated failure preserves or recovers the last working app.
