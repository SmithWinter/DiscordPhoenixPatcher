import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface OfficialNodeBinary {
    path: string;
    version: string;
    sha256: string;
    archiveSha256: string;
}

function run(command: string, args: string[]) {
    return new Promise<void>((resolve, reject) => {
        const child = spawn(command, args, { stdio: "ignore" });
        child.once("error", reject);
        child.once("exit", code => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
    });
}

async function download(url: string) {
    const response = await fetch(url, { redirect: "error" });
    if (!response.ok) {
        throw new Error(`Node release download returned HTTP ${response.status}: ${url}`);
    }
    return new Uint8Array(await response.arrayBuffer());
}

export async function officialNodeBinary(
    version = process.version,
    platform = process.platform,
    architecture = process.arch
): Promise<OfficialNodeBinary> {
    if (!/^v\d+\.\d+\.\d+$/.test(version)) {
        throw new Error(`Unsupported exact Node version: ${version}`);
    }
    if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(architecture)) {
        throw new Error(`Unsupported Node target: ${platform} ${architecture}`);
    }
    const target = `${platform === "win32" ? "win" : platform}-${architecture}`;
    const name = `node-${version}-${target}`;
    const archiveName = `${name}.${platform === "win32" ? "zip" : "tar.xz"}`;
    const cache = join(
        process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
        "discord-phoenix",
        "node",
        `${version}-${target}`
    );
    const executable = platform === "win32" ? "node.exe" : "bin/node";
    const binary = join(cache, name, executable);
    const digestPath = join(cache, "node.sha256");
    const archiveDigestPath = join(cache, "archive.sha256");
    try {
        const [sha256, archiveSha256] = (
            await Promise.all([readFile(digestPath, "utf8"), readFile(archiveDigestPath, "utf8")])
        ).map(value => value.trim());
        const bytes = await readFile(binary);
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual === sha256 && /^[a-f0-9]{64}$/.test(archiveSha256)) {
            return { path: binary, version, sha256: actual, archiveSha256 };
        }
    } catch {
        // Download and verify a fresh runtime below.
    }

    await mkdir(cache, { recursive: true });
    const sums = new TextDecoder().decode(await download(`https://nodejs.org/dist/${version}/SHASUMS256.txt`));
    const archiveSha256 = sums
        .split(/\r?\n/)
        .find(line => line.endsWith(`  ${archiveName}`))
        ?.split(/\s+/)[0];
    if (!archiveSha256 || !/^[a-f0-9]{64}$/.test(archiveSha256)) {
        throw new Error(`Node's release metadata does not contain ${archiveName}.`);
    }
    const archive = await download(`https://nodejs.org/dist/${version}/${archiveName}`);
    const actualArchiveSha256 = createHash("sha256").update(archive).digest("hex");
    if (actualArchiveSha256 !== archiveSha256) {
        throw new Error(`Node archive SHA-256 mismatch for ${archiveName}.`);
    }

    const staging = join(cache, `.extract-${process.pid}-${Date.now()}`);
    const archivePath = join(staging, archiveName);
    try {
        await mkdir(staging, { recursive: true });
        await writeFile(archivePath, archive, { flag: "wx" });
        await run("tar", ["-xf", archivePath, "-C", staging]);
        const extracted = join(staging, name, executable);
        const extractedBytes = await readFile(extracted);
        const sha256 = createHash("sha256").update(extractedBytes).digest("hex");
        await rm(join(cache, name), { recursive: true, force: true });
        await rename(join(staging, name), join(cache, name));
        if (platform !== "win32") {
            await chmod(binary, 0o755);
        }
        await writeFile(digestPath, `${sha256}\n`);
        await writeFile(archiveDigestPath, `${archiveSha256}\n`);
        return { path: binary, version, sha256, archiveSha256 };
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}
