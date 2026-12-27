import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { patchPhoenixHost } from "../native/host.ts";
import { brandDesktop, type DesktopBrandOptions } from "./brand.ts";
import { environmentUpdaterConfig, saveUpdaterConfig } from "./config.ts";
import { patchBuildExpiry } from "./expiry.ts";
import { findDesktopEntryPoint, syncPath, verifyInstallation, writeInstallationManifest } from "./install.ts";
import { disableMacStockUpdater, publishMacActive, signMacInstallation } from "./platform/darwin.ts";
import { disableLinuxStockUpdater, signLinuxInstallation } from "./platform/linux.ts";
import { disableWindowsStockUpdater, signWindowsInstallation } from "./platform/windows.ts";
import { acquireUpdateLock, listActiveInstallationIds } from "./process-lease.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    loadState,
    saveState,
    type DesktopArchitecture,
    type DesktopPlatform,
    type UpdateRecord
} from "./update-state.ts";

const hostAbi = { x64: "x86_64", arm64: "arm64-v8a" } as const;

export interface ImportOptions {
    source: string;
    root: string;
    platform: DesktopPlatform;
    arch: DesktopArchitecture;
    version: string;
    experiments?: boolean;
    patcherVersion: string;
    trustExisting?: boolean;
    assets?: DesktopBrandOptions["assets"];
}

export async function importInstallation(options: ImportOptions) {
    const sourceInfo = await stat(options.source);
    const lock = await acquireUpdateLock(options.root);
    let staging: string | undefined;
    try {
        if ((await listActiveInstallationIds(options.root)).length) {
            throw new Error("Close Discord Phoenix before importing an installation.");
        }
        const parent = join(options.root, "versions");
        await mkdir(parent, { recursive: true });
        staging = join(parent, `.import-${process.pid}-${Date.now()}`);
        const application = join(staging, "app");
        await mkdir(application, { recursive: true });
        if (sourceInfo.isDirectory()) {
            if (options.platform === "osx" && options.source.endsWith(".app")) {
                await cp(options.source, join(application, "Discord Phoenix.app"), { recursive: true, force: false });
            } else {
                await cp(options.source, application, { recursive: true, force: false });
            }
        } else if (sourceInfo.isFile()) {
            await copyFile(options.source, join(application, basename(options.source)));
        } else {
            throw new Error("The import source must be an application directory or executable.");
        }

        await brandDesktop({
            directory: application,
            platform: options.platform,
            version: options.version,
            assets: options.assets
        });
        const entryPoint = await findDesktopEntryPoint(application, options.platform);
        const executablePath = join(application, ...entryPoint.split("/"));
        if (!options.trustExisting) {
            const executable = await readFile(executablePath);
            patchPhoenixHost(executable, hostAbi[options.arch]);
            patchBuildExpiry(executable);
            await writeFile(executablePath, executable);
        }
        if (options.platform === "osx") {
            await disableMacStockUpdater(application);
        } else if (options.platform === "win") {
            await disableWindowsStockUpdater(application);
        } else {
            await disableLinuxStockUpdater(application);
        }
        const packageSha256 = createHash("sha256")
            .update(await readFile(join(application, ...entryPoint.split("/"))))
            .digest("hex");
        const identity = createUpdateIdentity({
            channel: "development",
            platform: options.platform,
            arch: options.arch,
            hostVersion: options.version.split(".").map(Number),
            packageSha256,
            patcherVersion: options.patcherVersion,
            patchOptions: { experiments: options.experiments ?? true }
        });
        const record: UpdateRecord = {
            id: createInstallationId(identity),
            ...identity,
            version: options.version,
            entryPoint
        };
        if (options.platform === "osx") {
            await signMacInstallation(application);
        } else if (options.platform === "win") {
            await signWindowsInstallation(application);
        } else {
            await signLinuxInstallation();
        }
        await writeInstallationManifest(application, record);
        await verifyInstallation(application);
        const destination = join(parent, record.id);
        await rename(application, destination);
        await syncPath(parent);
        if (options.platform === "osx") {
            await publishMacActive(options.root, record);
        }
        const previous = (await loadState(options.root))?.current ?? null;
        await saveUpdaterConfig(options.root, environmentUpdaterConfig());
        const state = await saveState(options.root, {
            schemaVersion: 1,
            channel: "development",
            platform: options.platform,
            arch: options.arch,
            current: record,
            previous,
            pending: null,
            patchOptions: identity.patchOptions,
            rejectedIdentityIds: []
        });
        return { state, record };
    } finally {
        if (staging) {
            await rm(staging, { recursive: true, force: true });
        }
        await lock.release();
    }
}
