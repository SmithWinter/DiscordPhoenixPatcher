---
title: Implement Discord Phoenix automatic updates
date: 2026-12-27
summary: "Implemented the managed launcher, strict update pipeline, recovery, rollback, branding, SEA packaging, tests, and native CI gates."
---

# Implement Discord Phoenix automatic updates

## What happened

Implemented the accepted auto-update plan across the desktop patcher, shared install pipeline, updater state, process leases, native platform hooks, branding, managed output, and Node SEA launcher. Added publisher/signing configuration persistence and official Node runtime fallback for hosts without SEA support.

## Verification

74 tests pass; typecheck, formatting, production web build, and plan validation pass. Built and ran a real macOS ARM64 SEA launcher, verified its signature, imported the existing patched app into temporary managed roots, checked the live Phoenix manifest, verified full-tree integrity, and confirmed portable launcher-root discovery. Two independent review rounds led to fixes for archive normalization, launcher root discovery, cross-build execution, lock races, crash recovery, process-tree leases, and patch-safe import.

## Remaining work

Run the native workflow across the full OS/architecture matrix and test a real future Discord package when available. Windows ARM64 remains manual-only until its native gate passes. Official Node downloads use HTTPS SHASUMS256 metadata, not GPG signature verification. No commit or app installation in /Applications was performed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
