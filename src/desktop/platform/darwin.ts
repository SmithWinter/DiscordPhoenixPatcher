import { cp, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
    const nested = await findMacCodeTargets(join(bundle, "Contents"));
    const targets = [...nested, bundle].sort((left, right) => {
        return right.split("/").length - left.split("/").length;
    });
    const temporary = await mkdtemp(join(tmpdir(), "phoenix-entitlements-"));
    try {
        const entitlements = new Map<string, string>();
        for (const [index, target] of targets.entries()) {
            const path = await writeMacSigningEntitlements(target, join(temporary, `${index}.plist`));
            if (path) entitlements.set(target, path);
        }
        for (const target of targets) {
            const args = ["--force", "--sign", identity];
            if (identity !== "-") {
                args.push("--options", "runtime");
            }
            const path = entitlements.get(target);
            if (path) {
                args.push("--entitlements", path);
            }
            args.push(target);
            await runProcess("codesign", args);
        }
    } finally {
        await rm(temporary, { recursive: true, force: true });
    }
    await runProcess("codesign", ["--verify", "--deep", "--strict", bundle]);
}

const macCodeBundleExtensions = [".app", ".framework", ".xpc", ".appex", ".bundle", ".plugin"];
const machOMagics = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

async function findMacCodeTargets(directory: string): Promise<string[]> {
    const targets: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
            if (macCodeBundleExtensions.some(extension => entry.name.endsWith(extension))) {
                targets.push(path);
            }
            targets.push(...(await findMacCodeTargets(path)));
        } else if (entry.isFile() && (await isMachO(path))) {
            targets.push(path);
        }
    }
    return targets;
}

async function isMachO(path: string) {
    const handle = await open(path, "r");
    try {
        const header = Buffer.alloc(4);
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        return bytesRead === header.length && machOMagics.has(header.readUInt32BE(0));
    } finally {
        await handle.close();
    }
}

async function writeMacSigningEntitlements(bundle: string, destination: string) {
    const { stdout } = await runProcess("codesign", ["-d", "--entitlements", "-", "--xml", bundle]);
    if (!stdout.trim()) return undefined;
    const source = `${destination}.source.plist`;
    const json = `${destination}.json`;
    await writeFile(source, stdout);
    await runProcess("plutil", ["-convert", "json", "-o", json, source]);
    const entitlements = JSON.parse(await readFile(json, "utf8")) as Record<string, unknown>;
    // Team-scoped entitlements issued by Discord cannot be reused with another signing identity.
    const filtered = Object.fromEntries(
        Object.entries(entitlements).filter(([key]) => key.startsWith("com.apple.security."))
    );
    if (Object.keys(filtered).length === 0) return undefined;
    await writeFile(json, `${JSON.stringify(filtered)}\n`);
    await runProcess("plutil", ["-convert", "xml1", "-o", destination, json]);
    return destination;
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
