import { openAsBlob } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Progress } from "../shared/progress.ts";
import type { DesktopBrandOptions } from "./brand.ts";
import { loadUpdaterConfig } from "./config.ts";
import { downloadDesktopPackage, getDesktopPackage, type architectures, type platforms } from "./download.ts";
import {
    prepareDesktopPackage,
    readInstallationManifest,
    syncPath,
    verifyInstallation,
    writeInstallationManifest
} from "./install.ts";
import { activeMacInstallationPath, publishMacActive, verifyMacActive } from "./platform/darwin.ts";
import {
    acquireInstallationLease,
    acquireUpdateLock,
    listActiveInstallationIds,
    UpdateBusyError
} from "./process-lease.ts";
import { stageDesktopCandidate } from "./stage.ts";
import { assertUpdaterTarget } from "./support.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    loadState,
    managedRoot,
    saveState,
    type UpdateIdentity,
    type UpdateRecord,
    type UpdateState
} from "./update-state.ts";
import { compareHostVersions } from "./version.ts";

export const currentPatcherVersion = "1.0.0";

type Platform = keyof typeof platforms;
type Architecture = keyof typeof architectures;

export interface UpdaterOptions {
    root?: string;
    platform: Platform;
    arch: Architecture;
    patchOptions?: { experiments: boolean };
    patcherVersion?: string;
    brandAssets?: DesktopBrandOptions["assets"];
    checkOnly?: boolean;
    manifestTimeoutMs?: number;
    downloadTimeoutMs?: number;
    getPackage?: typeof getDesktopPackage;
    downloadPackage?: typeof downloadDesktopPackage;
    stage?: (context: { tar: Blob; directory: string; identity: UpdateIdentity; version: string }) => Promise<string>;
    onProgress?: (progress: Progress) => void;
    onWarning?: (message: string) => void;
    onError?: (error: Error) => void;
}

export interface UpdateResult {
    state: UpdateState;
    status: "current" | "updated" | "pending" | "rejected" | "fallback" | "available";
    error?: Error;
}

function installationDirectory(root: string, record: UpdateRecord) {
    return join(root, "versions", record.id);
}

function errorFrom(cause: unknown) {
    return cause instanceof Error ? cause : new Error(String(cause));
}

async function activatePending(root: string, state: UpdateState) {
    if (!state.pending) {
        return state;
    }
    const active = await listActiveInstallationIds(root);
    if (active.length) {
        return state;
    }
    try {
        await verifyInstallation(installationDirectory(root, state.pending));
        if (state.platform === "osx") {
            await publishMacActive(root, state.pending);
        }
    } catch {
        return saveState(root, { ...state, pending: null });
    }
    const current = state.pending;
    const previous = state.current && state.current.id !== current.id ? state.current : state.previous;
    return saveState(root, { ...state, current, previous, pending: null });
}

async function cleanInstallations(root: string, state: UpdateState) {
    const keep = new Set(
        [state.current?.id, state.previous?.id, state.pending?.id].filter((id): id is string => Boolean(id))
    );
    for (const id of await listActiveInstallationIds(root)) {
        keep.add(id);
    }
    const directory = join(root, "versions");
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    await Promise.all(
        entries
            .filter(entry => !keep.has(entry.name))
            .map(entry => rm(join(directory, entry.name), { recursive: true, force: true }))
    );
}

export async function runUpdate(options: UpdaterOptions): Promise<UpdateResult> {
    assertUpdaterTarget(options.platform, options.arch);
    const root = options.root ?? managedRoot(options.platform);
    const initial = await loadState(root);
    if (!initial?.current) {
        throw new Error("No managed Discord Phoenix installation found. Import or build an installation first.");
    }
    if (initial.platform !== options.platform || initial.arch !== options.arch) {
        throw new Error("The managed installation platform or architecture does not match this launcher.");
    }
    if (initial.pending && (await listActiveInstallationIds(root)).length) {
        return { state: initial, status: "pending" };
    }

    const lock = await acquireUpdateLock(root).catch((error: unknown) => {
        if (error instanceof UpdateBusyError) {
            return null;
        }
        throw error;
    });
    if (!lock) {
        return { state: initial, status: "pending" };
    }
    let staging: string | undefined;
    let state = initial;
    try {
        state = (await loadState(root)) ?? state;
        if (!options.checkOnly) {
            state = await activatePending(root, state);
        }
        if (initial.pending && !state.pending && state.current?.id === initial.pending.id) {
            return { state, status: "updated" };
        }
        const current = state.current;
        if (!current) {
            throw new Error("No managed Discord Phoenix installation found.");
        }
        const candidatePackage = await (options.getPackage ?? getDesktopPackage)(
            options.platform,
            options.arch,
            AbortSignal.timeout(options.manifestTimeoutMs ?? 10_000)
        );
        const identity = createUpdateIdentity({
            channel: "development",
            platform: options.platform,
            arch: options.arch,
            hostVersion: candidatePackage.hostVersion,
            packageSha256: candidatePackage.sha256,
            patcherVersion: options.patcherVersion ?? currentPatcherVersion,
            patchOptions: options.patchOptions ?? state.patchOptions
        });
        const id = createInstallationId(identity);
        if (state.rejectedIdentityIds.includes(id)) {
            return { state, status: "rejected" };
        }
        if (options.checkOnly) {
            return { state, status: id === current.id ? "current" : "available" };
        }
        if (compareHostVersions(identity.hostVersion, current.hostVersion) < 0) {
            return { state, status: "current" };
        }
        if (id === current.id) {
            try {
                await verifyInstallation(installationDirectory(root, current));
                return { state, status: "current" };
            } catch {
                // Reinstall the same verified identity if local files were modified.
            }
        }

        const versions = join(root, "versions");
        await mkdir(versions, { recursive: true });
        staging = await mkdtemp(join(versions, ".staging-"));
        const download = await (options.downloadPackage ?? downloadDesktopPackage)(
            candidatePackage,
            AbortSignal.timeout(options.downloadTimeoutMs ?? 30 * 60_000)
        );
        const prepared = await prepareDesktopPackage(
            download,
            join(staging, "download"),
            options.onProgress,
            "Downloading and verifying the update"
        );
        const tar = await openAsBlob(prepared.tarPath);
        const application = join(staging, "app");
        const config = await loadUpdaterConfig(root);
        const entryPoint = options.stage
            ? await options.stage({ tar, directory: application, identity, version: candidatePackage.version })
            : await stageDesktopCandidate(tar, application, options.platform, options.arch, {
                  version: candidatePackage.version,
                  experiments: identity.patchOptions.experiments,
                  assets: options.brandAssets,
                  config,
                  onProgress: options.onProgress,
                  onWarning: options.onWarning
              });
        const record: UpdateRecord = {
            id,
            ...identity,
            version: candidatePackage.version,
            entryPoint
        };
        await writeInstallationManifest(application, record);
        await verifyInstallation(application);

        const destination = installationDirectory(root, record);
        const destinationExists = await stat(destination).then(
            () => true,
            () => false
        );
        const existing = await readInstallationManifest(destination).catch(() => null);
        const reusable =
            existing?.id === record.id
                ? await verifyInstallation(destination, existing).then(
                      () => true,
                      () => false
                  )
                : false;
        if (!reusable) {
            if (destinationExists) {
                if ((await listActiveInstallationIds(root)).includes(record.id)) {
                    throw new Error("Cannot repair an installation while it is running.");
                }
                await rm(destination, { recursive: true, force: true });
            }
            await rename(application, destination);
            await syncPath(versions);
        }

        state.pending = record;
        state = await saveState(root, state);
        const before = await activatePending(root, state);
        const updated = before.current?.id === id;
        await cleanInstallations(root, before);
        return { state: before, status: updated ? "updated" : "pending" };
    } catch (cause) {
        const error = errorFrom(cause);
        options.onError?.(error);
        state = (await loadState(root).catch(() => null)) ?? state;
        return { state, status: "fallback", error };
    } finally {
        if (staging) {
            await rm(staging, { recursive: true, force: true });
        }
        await lock.release();
    }
}

async function rollbackWithLock(root: string) {
    const state = await loadState(root);
    if (!state?.current || !state.previous) {
        throw new Error("No previous Discord Phoenix installation is available for rollback.");
    }
    if ((await listActiveInstallationIds(root)).length) {
        throw new Error("Close Discord Phoenix before rolling back.");
    }
    await verifyInstallation(installationDirectory(root, state.previous));
    if (state.platform === "osx") {
        await publishMacActive(root, state.previous);
    }
    const rejected = state.current.id;
    const next = await saveState(root, {
        ...state,
        current: state.previous,
        previous: state.current,
        pending: null,
        rejectedIdentityIds: [...new Set([...state.rejectedIdentityIds, rejected])]
    });
    await cleanInstallations(root, next);
    return next;
}

export async function rollbackUpdate(root: string) {
    const lock = await acquireUpdateLock(root);
    try {
        return await rollbackWithLock(root);
    } finally {
        await lock.release();
    }
}

async function verifyLaunchableTree(root: string, state: UpdateState) {
    if (!state.current) {
        throw new Error("No managed Discord Phoenix installation found.");
    }
    await verifyInstallation(installationDirectory(root, state.current));
    if (state.platform === "osx") {
        try {
            const active = await verifyMacActive(root);
            if (active.id !== state.current.id) {
                throw new Error("The active macOS bundle does not match the selected installation.");
            }
        } catch {
            await publishMacActive(root, state.current);
            await verifyMacActive(root);
        }
    }
}

export async function getLaunchableInstallation(root: string) {
    const state = (await loadState(root)) ?? undefined;
    if (!state?.current) {
        throw new Error("No managed Discord Phoenix installation found.");
    }
    try {
        await verifyLaunchableTree(root, state);
        return { state, record: state.current };
    } catch (cause) {
        if (!state.previous) {
            throw cause;
        }
        const next = await rollbackUpdate(root);
        if (!next.current) {
            throw cause;
        }
        return { state: next, record: next.current };
    }
}

export async function prepareLaunch(root: string) {
    const lock = await acquireUpdateLock(root).catch((error: unknown) => {
        if (error instanceof UpdateBusyError) {
            return null;
        }
        throw error;
    });
    if (lock) {
        try {
            let state = await loadState(root);
            if (!state?.current) {
                throw new Error("No managed Discord Phoenix installation found.");
            }
            try {
                await verifyLaunchableTree(root, state);
            } catch (cause) {
                if (!state.previous) {
                    throw cause;
                }
                state = await rollbackWithLock(root);
            }
            const record = state.current;
            if (!record) {
                throw new Error("No managed Discord Phoenix installation found.");
            }
            const lease = await acquireInstallationLease(root, record.id);
            return {
                state,
                record,
                lease,
                lock,
                verify: () => verifyLaunchableTree(root, state)
            };
        } catch (error) {
            await lock.release();
            throw error;
        }
    }

    // A busy updater must not block launch. Lease first, then re-read state so a
    // concurrent activation either happens before the lease or is blocked by it.
    for (let attempt = 0; attempt < 3; attempt++) {
        const state = await loadState(root);
        if (!state?.current) {
            throw new Error("No managed Discord Phoenix installation found.");
        }
        await verifyLaunchableTree(root, state);
        const record = state.current;
        const lease = await acquireInstallationLease(root, record.id);
        const latest = await loadState(root);
        if (latest?.current?.id === record.id) {
            await verifyLaunchableTree(root, latest);
            return {
                state: latest,
                record,
                lease,
                lock: null,
                verify: () => verifyLaunchableTree(root, latest)
            };
        }
        await lease.release();
        await delay(100);
    }
    throw new UpdateBusyError();
}

export function launchablePath(root: string, record: UpdateRecord) {
    return record.platform === "osx"
        ? activeMacInstallationPath(root, record)
        : join(installationDirectory(root, record), ...record.entryPoint.split("/"));
}
