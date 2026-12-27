---
phase: 1
title: "Shared patch and install pipeline"
status: pending
priority: P1
effort: "2d"
dependencies: []
---

# Phase 1: Shared patch and install pipeline

## Goal

Make initial builds and future updates share strict patch, branding, validation, and installation code while preserving existing CLI options.

## Files to Create / Modify

- Modify: `src/native/host.ts`
- Modify: `src/desktop/download.ts`
- Modify: `src/desktop/archive.ts`
- Create: `src/desktop/brand.ts`
- Create: `src/desktop/install.ts`
- Create: `src/desktop/version.ts`
- Modify: `scripts/patchDesktop.ts`
- Create: `tests/desktop/download.test.ts`
- Create: `tests/desktop/version.test.ts`
- Create: `tests/desktop/archive.test.ts`
- Create: `tests/desktop/install.test.ts`
- Modify: `package.json`

## Tasks & Steps

1. Return structured `version` and numeric host-version data from `getDesktopPackage()` while retaining existing browser/CLI fields. Compare numeric components, reject malformed versions, and never silently downgrade.
2. Make `patchPhoenixHost()` return a structured report of every detected experiment and patched evaluator. Ignore only the exact absent-experiment case; missing tables, ambiguous references, or partially patched access-gate paths are fatal for updater-managed builds.
3. Add a strict update patch profile in `src/desktop/archive.ts`: access gate and expiry are required; Experiments follows the persisted user preference and may warn only as an explicitly optional feature. Verify the intended post-patch bytes, executable format, and architecture.
4. Export selected executable metadata and compute a canonical manifest of every output file's normalized path, type, size, and SHA-256. Revalidate the final on-disk executable against the post-patch result before publication.
5. Harden extraction with platform-aware case folding, Unicode normalization, Windows reserved-name rejection, exactly one canonical selected executable, safe-integer sizes, and hard limits for decompressed bytes, per-file bytes, total extracted bytes, path length, and file count.
6. Move Brotli decompression, compressed-stream hashing, extraction, permission restoration, and staged output into `src/desktop/install.ts`. Keep `scripts/patchDesktop.ts` argument and progress behavior, including `--input`, `--sha256`, `--output`, `--force`, and `--no-experiments`.
7. Implement `src/desktop/brand.ts` as the single Phoenix customization pipeline for macOS bundle metadata/resources, Windows executable resources, and Linux launch metadata. Keep bundle/user-data identity stable and use the recovered files under `assets/`; initial builds and updates must produce identical branding invariants.
8. Define a versioned state schema with current/previous/pending records, channel/platform/architecture, upstream numeric version and package hash, patcher/patch-format version, normalized patch options, installation ID, file-manifest reference, and rejected-identity records. Store an independently validated `install.json` inside every installation.

## Todo

- [x] Expose structured version metadata and strict patch reports.
- [x] Extract the shared verified, resource-bounded install pipeline.
- [x] Add canonical full-file manifests and safe archive-path handling.
- [x] Implement shared Phoenix branding and stable application identity.
- [x] Add offline unit tests and preserve existing CLI behavior.

## Verification

- `pnpm test`
- `node scripts/patchDesktop.ts --help` retains documented options.
- Tests cover version ordering, malformed state, case/Unicode collisions, reserved names, decompression/extraction limits, missing host tables, partial gate patching, expiry failure, final executable hash mismatch, and branding invariants.

## Done When

The existing patcher and updater use the same strict pipeline, and no incomplete, colliding, unpatched, or incorrectly branded output can pass publication validation.
