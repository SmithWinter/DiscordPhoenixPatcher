import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { architectures, isArchitecture, isPlatform, platforms } from "./download.ts";
import {
    type InstallationManifest,
    type InstallationMetadata,
    verifyInstallation,
    writeJsonAtomic
} from "./install.ts";
import { compareHostVersions } from "./version.ts";

const stateFileName = "current.json";
const previousStateFileName = "current.previous.json";
const rejectedStateFileName = "rejected.json";

export type DesktopPlatform = keyof typeof platforms;
export type DesktopArchitecture = keyof typeof architectures;
export type UpdateIdentity = Pick<
    InstallationMetadata,
    "channel" | "platform" | "arch" | "hostVersion" | "packageSha256" | "patcherVersion" | "patchOptions"
>;
export type UpdateRecord = InstallationMetadata;

export interface UpdateState {
    schemaVersion: 1;
    generation?: number;
    channel: "development";
    platform: DesktopPlatform;
    arch: DesktopArchitecture;
    current: UpdateRecord | null;
    previous: UpdateRecord | null;
    pending: UpdateRecord | null;
    patchOptions: { experiments: boolean };
    rejectedIdentityIds: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSha256(value: unknown): value is string {
    return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isHostVersion(value: unknown): value is number[] {
    return Array.isArray(value) && value.length > 0 && value.every(part => Number.isSafeInteger(part) && part >= 0);
}

function isPatchOptions(value: unknown): value is { experiments: boolean } {
    return isObject(value) && typeof value.experiments === "boolean";
}

function isEntryPoint(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        !value.includes("\0") &&
        !value.includes("\\") &&
        !value.startsWith("/") &&
        !/^[a-z]:/i.test(value) &&
        value.split("/").every(part => part.length > 0 && part !== "." && part !== "..")
    );
}

export function createUpdateIdentity(identity: UpdateIdentity): UpdateIdentity {
    const value: unknown = identity;
    if (
        !isObject(value) ||
        value.channel !== "development" ||
        typeof value.platform !== "string" ||
        !isPlatform(value.platform) ||
        typeof value.arch !== "string" ||
        !isArchitecture(value.arch) ||
        !isHostVersion(value.hostVersion) ||
        !isSha256(value.packageSha256) ||
        typeof value.patcherVersion !== "string" ||
        !value.patcherVersion.length ||
        !isPatchOptions(value.patchOptions)
    ) {
        throw new Error("Invalid update identity.");
    }
    return {
        channel: "development",
        platform: value.platform,
        arch: value.arch,
        hostVersion: [...value.hostVersion],
        packageSha256: value.packageSha256,
        patcherVersion: value.patcherVersion,
        patchOptions: { experiments: value.patchOptions.experiments }
    };
}

export function createInstallationId(identity: UpdateIdentity) {
    return createHash("sha256")
        .update(JSON.stringify(createUpdateIdentity(identity)))
        .digest("hex");
}

function validateRecord(
    value: unknown,
    expected: { channel: "development"; platform: DesktopPlatform; arch: DesktopArchitecture }
): UpdateRecord {
    if (!isObject(value)) {
        throw new Error("Invalid updater state record.");
    }
    const identity = createUpdateIdentity(value as unknown as UpdateIdentity);
    if (
        identity.channel !== expected.channel ||
        identity.platform !== expected.platform ||
        identity.arch !== expected.arch
    ) {
        throw new Error("Updater state record does not match the managed installation target.");
    }
    const id = createInstallationId(identity);
    const version = identity.hostVersion.join(".");
    if (value.id !== id || value.version !== version || !isEntryPoint(value.entryPoint)) {
        throw new Error("Invalid updater state record.");
    }
    return { id, ...identity, version, entryPoint: value.entryPoint };
}

export function validateUpdateState(value: unknown): UpdateState {
    if (
        !isObject(value) ||
        value.schemaVersion !== 1 ||
        value.channel !== "development" ||
        typeof value.platform !== "string" ||
        !isPlatform(value.platform) ||
        typeof value.arch !== "string" ||
        !isArchitecture(value.arch) ||
        !isPatchOptions(value.patchOptions) ||
        (value.generation !== undefined &&
            (!Number.isSafeInteger(value.generation) || (value.generation as number) < 0)) ||
        !Array.isArray(value.rejectedIdentityIds) ||
        !value.rejectedIdentityIds.every(isSha256) ||
        new Set(value.rejectedIdentityIds).size !== value.rejectedIdentityIds.length
    ) {
        throw new Error("Invalid updater state.");
    }
    const expected = {
        channel: "development" as const,
        platform: value.platform,
        arch: value.arch
    };
    return {
        schemaVersion: 1,
        generation: (value.generation as number | undefined) ?? 0,
        ...expected,
        current: value.current === null ? null : validateRecord(value.current, expected),
        previous: value.previous === null ? null : validateRecord(value.previous, expected),
        pending: value.pending === null ? null : validateRecord(value.pending, expected),
        patchOptions: { experiments: value.patchOptions.experiments },
        rejectedIdentityIds: [...value.rejectedIdentityIds]
    };
}

export function managedRoot(platform: DesktopPlatform) {
    if (!isPlatform(platform)) {
        throw new Error("Invalid desktop platform.");
    }
    if (platform === "osx") {
        return join(homedir(), "Applications", "Discord Phoenix");
    }
    if (platform === "win") {
        const localAppData = process.env.LOCALAPPDATA;
        if (!localAppData) {
            throw new Error("LOCALAPPDATA is required for the managed Windows installation.");
        }
        return join(localAppData, "DiscordPhoenix");
    }
    return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "discord-phoenix");
}

async function readState(path: string) {
    return validateUpdateState(JSON.parse(await readFile(path, "utf8")) as unknown);
}

function recordFromManifest(manifest: InstallationManifest): UpdateRecord {
    return validateRecord(
        {
            id: manifest.id,
            channel: manifest.channel,
            platform: manifest.platform,
            arch: manifest.arch,
            hostVersion: manifest.hostVersion,
            version: manifest.version,
            packageSha256: manifest.packageSha256,
            patcherVersion: manifest.patcherVersion,
            patchOptions: manifest.patchOptions,
            entryPoint: manifest.entryPoint
        },
        { channel: manifest.channel, platform: manifest.platform, arch: manifest.arch }
    );
}

function compareRecords(left: UpdateRecord, right: UpdateRecord) {
    return (
        compareHostVersions(right.hostVersion, left.hostVersion) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    );
}

async function readRejectedIdentities(root: string) {
    try {
        const value = JSON.parse(await readFile(join(root, rejectedStateFileName), "utf8")) as unknown;
        if (!Array.isArray(value) || !value.every(isSha256) || new Set(value).size !== value.length) {
            throw new Error("Invalid rejected update state.");
        }
        return value;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return [];
        }
        throw error;
    }
}

async function recoverState(root: string): Promise<UpdateState | null> {
    let entries;
    try {
        entries = await readdir(join(root, "versions"), { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
        }
        throw error;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    const records: UpdateRecord[] = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }
        const directory = join(root, "versions", entry.name);
        try {
            const manifest = await verifyInstallation(directory);
            const record = recordFromManifest(manifest);
            if (entry.name === record.id && manifest.files.some(file => file.path === record.entryPoint)) {
                records.push(record);
            }
        } catch {
            // An incomplete or modified installation is never a recovery candidate.
        }
    }
    if (!records.length) {
        return null;
    }

    const rejectedIdentityIds = await readRejectedIdentities(root);
    const allowed = records.filter(record => !rejectedIdentityIds.includes(record.id));
    if (!allowed.length) {
        return null;
    }
    allowed.sort(compareRecords);
    const current = allowed[0];
    const previous = allowed.filter(
        record =>
            record.channel === current.channel && record.platform === current.platform && record.arch === current.arch
    )[1];
    return validateUpdateState({
        schemaVersion: 1,
        channel: current.channel,
        platform: current.platform,
        arch: current.arch,
        current,
        previous: previous ?? null,
        pending: null,
        patchOptions: current.patchOptions,
        rejectedIdentityIds
    });
}

function isMissing(error: unknown) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export async function loadState(root: string): Promise<UpdateState | null> {
    const errors: unknown[] = [];
    const states: UpdateState[] = [];
    let missing = 0;
    for (const name of [stateFileName, previousStateFileName]) {
        try {
            states.push(await readState(join(root, name)));
        } catch (error) {
            errors.push(error);
            if (isMissing(error)) {
                missing++;
            }
        }
    }
    if (states.length) {
        states.sort((left, right) => (right.generation ?? 0) - (left.generation ?? 0));
        const selected = states[0];
        const rejectedIdentityIds = [
            ...new Set([...selected.rejectedIdentityIds, ...(await readRejectedIdentities(root))])
        ];
        let current = selected.current;
        let previous = selected.previous;
        let pending = selected.pending;
        if (current && rejectedIdentityIds.includes(current.id)) {
            current = previous && !rejectedIdentityIds.includes(previous.id) ? previous : null;
            previous = null;
            pending = null;
        }
        if (pending && rejectedIdentityIds.includes(pending.id)) {
            pending = null;
        }
        return validateUpdateState({ ...selected, current, previous, pending, rejectedIdentityIds });
    }

    const recovered = await recoverState(root);
    if (recovered) {
        return recovered;
    }
    if (missing === 2) {
        return null;
    }
    throw new Error("Could not recover updater state from state files or verified installations.", {
        cause: new AggregateError(errors)
    });
}

export async function saveState(root: string, state: UpdateState) {
    const validated = validateUpdateState({ ...state, generation: Math.max(0, state.generation ?? 0) + 1 });
    await mkdir(root, { recursive: true });
    await writeJsonAtomic(join(root, rejectedStateFileName), validated.rejectedIdentityIds);
    await writeJsonAtomic(join(root, previousStateFileName), validated);
    await writeJsonAtomic(join(root, stateFileName), validated);
    return validated;
}
