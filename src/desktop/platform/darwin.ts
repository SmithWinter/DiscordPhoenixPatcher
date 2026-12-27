import { cp, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { readInstallationManifest, syncPath, verifyInstallation } from "../install.ts";
import type { UpdateRecord } from "../update-state.ts";
import { runProcess } from "./process.ts";

export async function findMacBundle(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    const bundles = entries.filter(entry => entry.isDirectory() && entry.name.endsWith(".app"));
    if (bundles.length !== 1) {
        throw new Error("Expected exactly one macOS application bundle.");
    }
    return join(directory, bundles[0].name);
}

export async function verifyMacPublisher(directory: string, expectedTeamId = process.env.PHOENIX_DISCORD_TEAM_ID) {
    if (!expectedTeamId) {
        throw new Error("Set PHOENIX_DISCORD_TEAM_ID to the trusted Discord Apple Team ID before updating.");
    }
    const bundle = await findMacBundle(directory);
    await runProcess("codesign", ["--verify", "--deep", "--strict", "--verbose=2", bundle]);
    const { stderr } = await runProcess("codesign", ["-dv", "--verbose=4", bundle]);
    if (!stderr.split(/\r?\n/).includes(`TeamIdentifier=${expectedTeamId}`)) {
        throw new Error("The original macOS bundle is not signed by the trusted Discord Team ID.");
    }
}

export async function signMacInstallation(directory: string, identity = process.env.PHOENIX_CODESIGN_IDENTITY || "-") {
    const bundle = await findMacBundle(directory);
    const args = ["--force", "--deep", "--sign", identity];
    if (identity !== "-") {
        args.push("--options", "runtime");
    }
    args.push(bundle);
    await runProcess("codesign", args);
    await runProcess("codesign", ["--verify", "--deep", "--strict", bundle]);
}

export async function disableMacStockUpdater(directory: string) {
    const bundle = await findMacBundle(directory);
    await Promise.all([
        rm(join(bundle, "Contents", "Resources", "app-update.yml"), { force: true }),
        rm(join(bundle, "Contents", "Resources", "delta_manifest.json"), { force: true })
    ]);
}

export function activeMacInstallationPath(root: string, record: UpdateRecord) {
    return join(root, "active", ...record.entryPoint.split("/"));
}

export async function publishMacActive(root: string, record: UpdateRecord) {
    const source = join(root, "versions", record.id);
    const manifest = await verifyInstallation(source);
    const active = join(root, "active");
    const staging = await mkdtemp(join(root, ".active-"));
    const packageRoot = join(staging, "package");
    const backup = join(staging, "previous");
    let keepBackup = false;
    try {
        await cp(source, packageRoot, { recursive: true, force: false });
        await verifyInstallation(packageRoot, manifest);
        await syncPath(packageRoot);
        if ((await readdir(root)).includes("active")) {
            await rename(active, backup);
        }
        try {
            await rename(packageRoot, active);
            await syncPath(root);
        } catch (error) {
            try {
                await rename(backup, active);
            } catch (restoreError) {
                keepBackup = true;
                throw new Error("Could not publish or restore the active macOS bundle.", {
                    cause: new AggregateError([error, restoreError])
                });
            }
            throw error;
        }
    } finally {
        if (!keepBackup) {
            await rm(staging, { recursive: true, force: true });
        }
    }
}

export async function verifyMacActive(root: string) {
    const active = join(root, "active");
    const manifest = await readInstallationManifest(active);
    await verifyInstallation(active, manifest);
    return manifest;
}
