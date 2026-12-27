import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

interface ProcessMetadata {
    pid: number;
    token?: string;
    installationId?: string;
}

export interface ProcessLease {
    release(): Promise<void>;
}

export class UpdateBusyError extends Error {
    readonly pid?: number;

    constructor(pid?: number) {
        super(
            pid === undefined
                ? "Another updater is already running."
                : `Another updater is already running (pid ${pid}).`
        );
        this.name = "UpdateBusyError";
        this.pid = pid;
    }
}

function errorCode(error: unknown) {
    return (error as NodeJS.ErrnoException).code;
}

function isProcessAlive(pid: number) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if (errorCode(error) === "ESRCH") {
            return false;
        }
        if (errorCode(error) === "EPERM") {
            return true;
        }
        throw error;
    }
}

async function readMetadata(path: string): Promise<ProcessMetadata | undefined> {
    try {
        const value = JSON.parse(await readFile(path, "utf8")) as unknown;
        if (typeof value !== "object" || value === null) {
            return undefined;
        }
        const metadata = value as ProcessMetadata;
        if (!Number.isSafeInteger(metadata.pid) || metadata.pid <= 0) {
            return undefined;
        }
        return metadata;
    } catch (error) {
        if (errorCode(error) === "ENOENT") {
            return undefined;
        }
        if (error instanceof SyntaxError) {
            return undefined;
        }
        throw error;
    }
}

async function releaseOwnedFile(path: string, token: string) {
    const metadata = await readMetadata(path);
    if (metadata?.token === token) {
        await rm(path, { force: true });
    }
}

function leaseFor(path: string, token: string): ProcessLease {
    let releasePromise: Promise<void> | undefined;
    return {
        release() {
            releasePromise ??= releaseOwnedFile(path, token);
            return releasePromise;
        }
    };
}

async function writeMetadata(path: string, metadata: ProcessMetadata) {
    const handle = await open(path, "wx");
    try {
        await handle.writeFile(JSON.stringify(metadata) + "\n", "utf8");
    } catch (error) {
        await handle.close();
        await rm(path, { force: true });
        throw error;
    }
    await handle.close();
}

export async function acquireUpdateLock(installRoot: string): Promise<ProcessLease> {
    await mkdir(installRoot, { recursive: true });
    const path = join(installRoot, "updater.lock");
    const metadata = { pid: process.pid, token: randomUUID() };

    for (;;) {
        try {
            await writeMetadata(path, metadata);
            return leaseFor(path, metadata.token);
        } catch (error) {
            if (errorCode(error) !== "EEXIST") {
                throw error;
            }
        }

        const existing = await readMetadata(path);
        if (!existing) {
            const stillExists = await readFile(path, "utf8").then(
                () => true,
                error => {
                    if (errorCode(error) === "ENOENT") {
                        return false;
                    }
                    throw error;
                }
            );
            if (!stillExists) {
                continue;
            }
            throw new UpdateBusyError();
        }
        if (isProcessAlive(existing.pid)) {
            throw new UpdateBusyError(existing.pid);
        }
        const quarantine = `${path}.${randomUUID()}.stale`;
        try {
            await rename(path, quarantine);
        } catch (error) {
            if (errorCode(error) === "ENOENT") {
                continue;
            }
            throw error;
        }
        const reclaimed = await readMetadata(quarantine);
        if (reclaimed?.token !== existing.token) {
            await rename(quarantine, path).catch((error: unknown) => {
                throw new Error("Could not restore an updater lock after a concurrent reclaim.", { cause: error });
            });
            continue;
        }
        await rm(quarantine, { force: true });
    }
}

export async function acquireInstallationLease(installRoot: string, installationId: string): Promise<ProcessLease> {
    if (!installationId) {
        throw new TypeError("An installation ID is required.");
    }
    const directory = join(installRoot, "leases");
    await mkdir(directory, { recursive: true });
    const token = randomUUID();
    const path = join(directory, `${process.pid}-${token}.json`);
    await writeMetadata(path, { pid: process.pid, token, installationId });
    return leaseFor(path, token);
}

export async function listActiveInstallationIds(installRoot: string): Promise<string[]> {
    const directory = join(installRoot, "leases");
    let entries;
    try {
        entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (errorCode(error) === "ENOENT") {
            return [];
        }
        throw error;
    }

    const active = new Set<string>();
    for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) {
            continue;
        }
        const path = join(directory, entry.name);
        const metadata = await readMetadata(path);
        if (!metadata || typeof metadata.installationId !== "string" || !metadata.installationId) {
            continue;
        }
        if (isProcessAlive(metadata.pid)) {
            active.add(metadata.installationId);
        } else {
            await rm(path, { force: true });
        }
    }
    return [...active].sort();
}
