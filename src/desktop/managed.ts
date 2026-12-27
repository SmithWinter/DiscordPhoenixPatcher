import { openAsBlob } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import type { Progress } from "../shared/progress.ts";
import { compressFile, pack } from "../shared/zip.ts";
import type { DesktopBrandOptions } from "./brand.ts";
import { environmentUpdaterConfig, saveUpdaterConfig } from "./config.ts";
import type { architectures, getDesktopPackage, platforms } from "./download.ts";
import { checkOutput, syncPath, verifyInstallation, writeInstallationManifest } from "./install.ts";
import { publishMacActive } from "./platform/darwin.ts";
import { stageDesktopCandidate } from "./stage.ts";
import { createInstallationId, createUpdateIdentity, saveState, type UpdateRecord } from "./update-state.ts";
import type { UpdaterOptions } from "./updater.ts";

export interface ManagedDesktopOptions {
    tar: Blob;
    destination: string;
    force: boolean;
    launcher: string;
    platform: keyof typeof platforms;
    arch: keyof typeof architectures;
    package: Awaited<ReturnType<typeof getDesktopPackage>>;
    experiments: boolean;
    patcherVersion: string;
    brandAssets?: DesktopBrandOptions["assets"];
    stage?: UpdaterOptions["stage"];
    onProgress?: (progress: Progress) => void;
    onWarning?: (message: string) => void;
}

export async function writeManagedDesktop(options: ManagedDesktopOptions) {
    const identity = createUpdateIdentity({
        channel: "development",
        platform: options.platform,
        arch: options.arch,
        hostVersion: options.package.hostVersion,
        packageSha256: options.package.sha256,
        patcherVersion: options.patcherVersion,
        patchOptions: { experiments: options.experiments }
    });
    const id = createInstallationId(identity);
    await mkdir(dirname(options.destination), { recursive: true });
    const staging = await mkdtemp(join(dirname(options.destination), ".discord-phoenix-managed-"));
    let keepBackup = false;
    try {
        const root = join(staging, "root");
        const versions = join(root, "versions");
        const application = join(versions, id);
        await mkdir(versions, { recursive: true });
        const entryPoint = options.stage
            ? await options.stage({
                  tar: options.tar,
                  directory: application,
                  identity,
                  version: options.package.version
              })
            : await stageDesktopCandidate(options.tar, application, options.platform, options.arch, {
                  version: options.package.version,
                  experiments: options.experiments,
                  assets: options.brandAssets,
                  onProgress: options.onProgress,
                  onWarning: options.onWarning
              });
        await rm(join(versions, "original"), { recursive: true, force: true });
        const record: UpdateRecord = {
            id,
            ...identity,
            version: options.package.version,
            entryPoint
        };
        await writeInstallationManifest(application, record);
        await verifyInstallation(application);
        const launcherName = options.platform === "win" ? "Discord Phoenix.exe" : "Discord Phoenix";
        const launcherPath = join(root, launcherName);
        await copyFile(options.launcher, launcherPath);
        if (options.platform !== "win") {
            await chmod(launcherPath, 0o755);
        }
        await saveUpdaterConfig(root, environmentUpdaterConfig());
        await saveState(root, {
            schemaVersion: 1,
            channel: "development",
            platform: options.platform,
            arch: options.arch,
            current: record,
            previous: null,
            pending: null,
            patchOptions: identity.patchOptions,
            rejectedIdentityIds: []
        });
        if (options.platform === "osx") {
            await publishMacActive(root, record);
        }
        await syncPath(versions);

        const replacing = await checkOutput(options.destination, options.force, "directory");
        const backup = join(staging, "previous");
        if (replacing) {
            await rename(options.destination, backup);
        }
        try {
            await rename(root, options.destination);
            await syncPath(dirname(options.destination));
        } catch (error) {
            if (replacing) {
                try {
                    await rename(backup, options.destination);
                } catch (restoreError) {
                    keepBackup = true;
                    throw new Error("Could not publish or restore the managed Discord Phoenix installation.", {
                        cause: new AggregateError([error, restoreError])
                    });
                }
            }
            throw error;
        }
        return record;
    } finally {
        if (!keepBackup) {
            await rm(staging, { recursive: true, force: true });
        }
    }
}

type CompressedFile = Awaited<ReturnType<typeof compressFile>>;

async function zipEntries(root: string, directory = root): Promise<CompressedFile[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const output: CompressedFile[] = [];
    for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink()) {
            throw new Error("Managed application ZIPs cannot contain symbolic links.");
        }
        if (entry.isDirectory()) {
            output.push(...(await zipEntries(root, path)));
            continue;
        }
        if (!entry.isFile()) {
            throw new Error("Managed application ZIPs support regular files only.");
        }
        const name = relative(root, path).split(sep).join("/");
        const info = await stat(path);
        const blob = await openAsBlob(path);
        output.push(await compressFile(name, blob.stream(), 0o100000 | (info.mode & 0o777)));
    }
    return output;
}

export async function managedDesktopZip(root: string) {
    const entries = await zipEntries(root);
    const { files, directory, end } = pack(entries);
    return new Blob([files, directory, end], { type: "application/zip" });
}
