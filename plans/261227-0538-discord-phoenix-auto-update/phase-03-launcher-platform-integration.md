---
phase: 3
title: "Launcher and platform integration"
status: pending
priority: P1
effort: "3d"
dependencies: [1, 2]
---

# Phase 3: Launcher and platform integration

## Goal

Ship the updater as a branded, self-contained launcher with verified build inputs and explicit platform-specific publication and signing behavior.

## Files to Create / Modify

- Create: `scripts/buildUpdater.ts`
- Create: `vite.updater.config.ts`
- Create: `src/desktop/platform/darwin.ts`
- Create: `src/desktop/platform/windows.ts`
- Create: `src/desktop/platform/linux.ts`
- Modify: `scripts/patchDesktop.ts`
- Modify: `src/desktop/install.ts`
- Modify: `package.json`
- Use: `assets/discord-phoenix-icon.icns`
- Use: `assets/discord-phoenix-icon.ico`
- Use: `assets/discord-phoenix-icon.png`

## Tasks & Steps

1. Bundle `src/updater/main.ts` and shared modules into one ESM file with Vite, externalizing only Node built-ins. Do not load project modules from the user's filesystem at runtime.
2. Pin an exact Node version for every target. Download official target binaries only from Node's release site and verify each against authenticated signed release metadata/digests. Record binary digest and build-tool versions in build provenance and fail on mismatch.
3. Build with `node --build-sea`, `mainFormat: "module"`, `execArgvExtension: "none"`, and `useCodeCache`/`useSnapshot` disabled. Blob generation and target binary must use the exact same Node version.
4. Add launcher packaging to CLI directory builds and CLI ZIP builds when a verified target launcher is available. Provide `--no-updater` for legacy output and a clear unsupported-target error otherwise. Browser-generated app-only ZIPs remain manual-only and must be labelled accordingly; they must not claim automatic updates.
5. Resolve real entry points without shell interpolation. Spawn with forwarded arguments and correct working directories. Implement native process-tree/helper tracking and active leases; never replace a running installation.
6. On macOS, verify the original complete bundle signature and expected Discord Team ID before patching. Publish a complete newly patched bundle to a stable outer `.app` path only after all leases exit, retaining the previous bundle for recovery. Sign modified contents inside-out with `PHOENIX_CODESIGN_IDENTITY`, then sign the bundle and launcher; use ad-hoc only for explicitly local, non-quarantined builds.
7. On Windows, verify the original Authenticode publisher before modification, document that patched binaries no longer carry Discord's signature, and optionally sign final binaries with the explicitly configured project certificate. Use per-user paths and tested file replacement semantics; expect SmartScreen reputation requirements.
8. On Linux, preserve modes and use same-filesystem immutable directory publication. Document that HTTPS, Discord's manifest hash, and extraction validation are the available upstream trust mechanisms when no signed package metadata exists.
9. Apply `src/desktop/brand.ts` to initial builds and every update, including launcher icons where supported. Never embed or distribute signing private keys. Logs exclude account data, tokens, Keychain contents, and certificate secrets.
10. Provide explicit import instructions for existing unmanaged installations. Do not silently move `/Applications`, `Program Files`, or `/opt` installations.

## Todo

- [x] Bundle the SEA launcher with pinned, authenticated Node inputs.
- [x] Integrate launcher/state output with CLI directory and ZIP builds.
- [x] Implement native publication, process, branding, and signing behavior.
- [x] Keep unsupported targets and browser app-only ZIPs on a documented manual path.

## Verification

- `pnpm test`
- `node scripts/buildUpdater.ts --help` documents host/cross-target inputs and provenance.
- Matching native runners execute every updater-enabled launcher without system Node and verify architecture, SEA startup, argument forwarding, process/helper lifetime, and rollback.
- macOS tests run `codesign --verify --deep --strict`, real launch, Gatekeeper assessment for distributed builds, and Keychain/TCC/Dock continuity across updates.
- Windows tests inspect `Get-AuthenticodeSignature`, file replacement, long paths, and SmartScreen behavior. Linux tests cover executable modes and filesystem failure cases.

## Done When

A user can install a managed build, open its launcher, and automatically receive compatible Phoenix updates without Node or manual patching; any target that cannot prove this remains manual-only.
