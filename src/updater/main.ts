import { spawn } from "node:child_process";
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { importInstallation } from "../desktop/import.ts";
import { waitForProcessTree } from "../desktop/platform/process.ts";
import { managedRoot } from "../desktop/update-state.ts";
import { currentPatcherVersion, prepareLaunch, launchablePath, rollbackUpdate, runUpdate } from "../desktop/updater.ts";

function hostPlatform() {
    if (process.platform === "darwin") {
        return "osx" as const;
    }
    if (process.platform === "win32") {
        return "win" as const;
    }
    if (process.platform === "linux") {
        return "linux" as const;
    }
    throw new Error(`Unsupported host platform: ${process.platform}`);
}

function hostArchitecture() {
    if (process.arch !== "x64" && process.arch !== "arm64") {
        throw new Error(`Unsupported host architecture: ${process.arch}`);
    }
    return process.arch;
}

function defaultRoot(platform: ReturnType<typeof hostPlatform>) {
    const sea = process.getBuiltinModule("node:sea");
    return sea.isSea() ? dirname(process.execPath) : managedRoot(platform);
}

function brandingAssets() {
    try {
        const sea = process.getBuiltinModule("node:sea");
        return {
            icns: new Uint8Array(sea.getAsset("discord-phoenix-icon.icns")),
            ico: new Uint8Array(sea.getAsset("discord-phoenix-icon.ico")),
            png: new Uint8Array(sea.getAsset("discord-phoenix-icon.png"))
        };
    } catch {
        return undefined;
    }
}

async function log(root: string, message: string) {
    await mkdir(root, { recursive: true });
    const path = join(root, "updater.log");
    const line = `${new Date().toISOString()} ${message.replaceAll("\n", " ")}\n`;
    await appendFile(path, line, "utf8");
    const info = await stat(path);
    if (info.size > 1024 * 1024) {
        await rm(`${path}.1`, { force: true });
        await rename(path, `${path}.1`);
    }
}

function parseArguments(args: string[]) {
    const options = {
        check: false,
        noLaunch: false,
        rollback: false,
        importPath: "",
        importVersion: "",
        trustExisting: false,
        root: "",
        help: false
    };
    let index = 0;
    for (; index < args.length; index++) {
        const argument = args[index];
        if (argument === "--") {
            index++;
            break;
        }
        if (argument === "--check") {
            options.check = true;
        } else if (argument === "--no-launch") {
            options.noLaunch = true;
        } else if (argument === "--rollback") {
            options.rollback = true;
        } else if (argument === "--import") {
            options.importPath = args[++index] ?? "";
        } else if (argument === "--import-version") {
            options.importVersion = args[++index] ?? "";
        } else if (argument === "--trust-existing") {
            options.trustExisting = true;
        } else if (argument === "--root") {
            options.root = args[++index] ?? "";
        } else if (argument === "--help" || argument === "-h") {
            options.help = true;
        } else {
            break;
        }
    }
    return { options, applicationArguments: args.slice(index) };
}

async function launch(root: string, applicationArguments: string[]) {
    const { record, state, lease, lock, verify } = await prepareLaunch(root);
    const started = Date.now();
    let code = 0;
    let lockReleased = false;
    let child: ReturnType<typeof spawn> | undefined;
    try {
        await verify();
        const spawned = spawn(launchablePath(root, record), applicationArguments, {
            cwd: join(root, "versions", record.id),
            stdio: "inherit",
            windowsHide: false,
            detached: process.platform !== "win32"
        });
        child = spawned;
        await verify();
        await lock?.release();
        lockReleased = true;
        code = await new Promise<number>((resolve, reject) => {
            spawned.once("error", reject);
            spawned.once("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
        });
        if (spawned.pid !== undefined) {
            await waitForProcessTree(spawned.pid);
        }
    } catch (error) {
        if (child?.pid && !child.killed) {
            if (process.platform === "win32") {
                child.kill();
            } else {
                process.kill(-child.pid, "SIGKILL");
            }
        }
        await log(root, error instanceof Error ? error.message : String(error));
        code = 1;
    } finally {
        if (!lockReleased) {
            await lock?.release();
        }
        await lease.release();
    }
    if (code !== 0 && Date.now() - started < 10_000 && state.previous) {
        await rollbackUpdate(root).catch(async error => {
            await log(root, `Rollback failed: ${error instanceof Error ? error.message : String(error)}`);
        });
    }
    return code;
}

export async function main(args = process.argv.slice(2)) {
    const { options, applicationArguments } = parseArguments(args);
    if (options.help) {
        console.log(`Discord Phoenix Launcher

Usage: Discord Phoenix Launcher [options] [-- app arguments]
  --check                  Check the official Phoenix manifest without installing
  --no-launch              Install a pending update without launching the app
  --rollback               Restore and pin the previous working installation
  --import PATH            Import an existing patched app into the managed store
  --import-version VERSION Upstream version for --import (required)
  --trust-existing         Trust an already patched input without reapplying native patches
  --root PATH              Override the managed installation root
`);
        return 0;
    }
    const platform = hostPlatform();
    const root = options.root || defaultRoot(platform);
    try {
        if (options.importPath) {
            if (!options.importVersion) {
                throw new Error("--import-version is required with --import.");
            }
            const { record } = await importInstallation({
                source: options.importPath,
                root,
                platform,
                arch: hostArchitecture(),
                version: options.importVersion,
                patcherVersion: currentPatcherVersion,
                trustExisting: options.trustExisting,
                assets: brandingAssets()
            });
            await log(root, `Imported ${record.version} as ${record.id}`);
        }
        if (options.rollback) {
            const state = await rollbackUpdate(root);
            await log(root, `Rolled back to ${state.current?.version}`);
        } else if (!options.importPath) {
            const result = await runUpdate({
                root,
                platform,
                arch: hostArchitecture(),
                patcherVersion: currentPatcherVersion,
                brandAssets: brandingAssets(),
                checkOnly: options.check,
                onError: error => log(root, error.message).catch(() => {})
            });
            await log(root, `Update status: ${result.status}; current: ${result.state.current?.version}`);
            if (options.check && result.status === "fallback") {
                return 1;
            }
        }
        if (options.check || options.noLaunch || options.importPath) {
            return 0;
        }
        return await launch(root, applicationArguments);
    } catch (error) {
        await log(root, error instanceof Error ? error.message : String(error)).catch(() => {});
        console.error(error instanceof Error ? error.message : String(error));
        return 1;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main();
}
