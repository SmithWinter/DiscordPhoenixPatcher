import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, openAsBlob } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress } from "node:zlib";

import { type Progress, trackBytes } from "../shared/progress.ts";
import { desktopExecutablePaths, desktopFiles, type DesktopPatchOptions } from "./archive.ts";
import { brandDesktop, type DesktopBrandOptions } from "./brand.ts";
import type { architectures, platforms } from "./download.ts";

const maxTarBytes = 8 * 1024 * 1024 * 1024;
const installationManifestName = "install.json";

export interface DesktopPackageInput {
    body: ReadableStream<Uint8Array>;
    sha256?: string;
    size: number;
}

export interface DesktopInstallOptions extends DesktopPatchOptions {
    branding?: Omit<DesktopBrandOptions, "directory" | "platform">;
}

export interface InstallationFile {
    path: string;
    size: number;
    sha256: string;
    mode: number;
}

export interface InstallationManifest {
    schemaVersion: 1;
    id: string;
    channel: "development";
    platform: keyof typeof platforms;
    arch: keyof typeof architectures;
    hostVersion: number[];
    version: string;
    packageSha256: string;
    patcherVersion: string;
    patchOptions: { experiments: boolean };
    entryPoint: string;
    files: InstallationFile[];
}

export type InstallationMetadata = Omit<InstallationManifest, "schemaVersion" | "files">;

function byteLimit(limit: number) {
    let total = 0;
    return new Transform({
        transform(chunk: Uint8Array, _encoding, callback) {
            total += chunk.byteLength;
            callback(
                total > limit ? new Error("Decompressed desktop package exceeds its size limit.") : undefined,
                chunk
            );
        }
    });
}

export async function prepareDesktopPackage(
    input: DesktopPackageInput,
    directory: string,
    onProgress: (progress: Progress) => void = () => {},
    status = "Downloading and unpacking the build"
) {
    await mkdir(directory, { recursive: true });
    const tarPath = join(directory, "full.tar");
    const hash = createHash("sha256");
    let downloaded = 0;
    const checked = input.body.pipeThrough(
        trackBytes(
            completed => onProgress({ status, completed, total: input.size }),
            chunk => {
                hash.update(chunk);
                downloaded += chunk.byteLength;
                if (downloaded > input.size) {
                    throw new Error("Desktop package is larger than its manifest size.");
                }
            }
        )
    );
    await pipeline(checked, createBrotliDecompress(), byteLimit(maxTarBytes), createWriteStream(tarPath));
    if (downloaded !== input.size) {
        throw new Error("Desktop package size differs from its manifest.");
    }
    const digest = hash.digest("hex");
    if (input.sha256 && digest !== input.sha256) {
        throw new Error("The desktop package does not match its expected SHA-256 digest.");
    }
    return { tarPath, sha256: digest, size: downloaded };
}

export async function extractDesktop(
    tar: Blob,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    directory: string,
    options: DesktopPatchOptions = {}
) {
    const total = tar.size;
    for await (const { name, file, permissions, start } of desktopFiles(tar, platform, arch, options)) {
        const parts = name.split("/");
        if (platform === "win" && parts.some(part => /[ .]$/.test(part))) {
            throw new Error(`Invalid Windows file path: ${name}`);
        }
        const destination = join(directory, ...parts);
        if (relative(directory, destination).startsWith(`..${sep}`)) {
            throw new Error(`Desktop file escapes the output directory: ${name}`);
        }
        await mkdir(dirname(destination), { recursive: true });

        const status = `Extracting ${name}`;
        const stream = file.pipeThrough(
            trackBytes(bytesRead => options.onProgress?.({ status, completed: start + bytesRead, total }))
        );
        await pipeline(stream, createWriteStream(destination, { mode: permissions }));
        await chmod(destination, permissions).catch(() => {});
    }
}

export async function checkOutput(destination: string, force: boolean, type: "file" | "directory" = "file") {
    let info;
    try {
        info = await lstat(destination);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return false;
        }
        throw error;
    }
    if (!force) {
        throw new Error(`Output path already exists: ${destination}. Use --force (-f) to overwrite it.`);
    }
    if (type === "directory" ? !info.isDirectory() : !info.isFile()) {
        throw new Error(`Output path is not a ${type === "directory" ? "directory" : "regular file"}`);
    }
    return true;
}

export async function writeDesktopDirectory(
    tar: Blob,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    destination: string,
    force: boolean,
    options: DesktopInstallOptions = {}
) {
    await mkdir(dirname(destination), { recursive: true });
    const stagingDirectory = await mkdtemp(join(dirname(destination), ".discord-phoenix-"));
    const staging = join(stagingDirectory, "app");
    const backup = join(stagingDirectory, "previous");
    let keepBackup = false;
    try {
        await extractDesktop(tar, platform, arch, staging, options);
        if (options.branding) {
            await brandDesktop({ directory: staging, platform, ...options.branding });
        }
        const replacing = await checkOutput(destination, force, "directory");
        if (replacing) {
            await rename(destination, backup);
        }
        try {
            await rename(staging, destination);
        } catch (error) {
            if (replacing) {
                try {
                    await rename(backup, destination);
                } catch (restoreError) {
                    keepBackup = true;
                    throw new Error(`Could not replace or restore ${destination}. Previous output is at ${backup}.`, {
                        cause: new AggregateError([error, restoreError])
                    });
                }
            }
            throw error;
        }
    } finally {
        if (!keepBackup) {
            await rm(stagingDirectory, { recursive: true, force: true });
        }
    }
}

export async function findDesktopEntryPoint(directory: string, platform: keyof typeof platforms) {
    const found: string[] = [];
    for (const candidate of desktopExecutablePaths[platform]) {
        const path = join(directory, ...candidate.split("/"));
        const info = await lstat(path).catch(() => undefined);
        if (info?.isFile()) {
            found.push(candidate);
        }
    }
    if (found.length !== 1) {
        throw new Error(`Expected exactly one desktop executable in ${directory}.`);
    }
    return found[0];
}

export async function openDesktopInput(input: string) {
    const path = resolve(input);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) {
        throw new Error(`Input archive not found: ${input}`);
    }
    const archive = await openAsBlob(path);
    return { body: archive.stream(), size: archive.size };
}

export async function syncPath(path: string) {
    if (process.platform === "win32") {
        return;
    }
    const handle = await open(path, "r");
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

export async function writeJsonAtomic(path: string, value: unknown) {
    const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
    try {
        const handle = await open(temporary, "wx");
        try {
            await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
            await handle.sync();
        } finally {
            await handle.close();
        }
        await rename(temporary, path);
        await syncPath(dirname(path));
    } catch (error) {
        await rm(temporary, { force: true });
        throw error;
    }
}

async function hashFile(path: string) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk);
    }
    return hash.digest("hex");
}

async function walkFiles(root: string, directory = root): Promise<InstallationFile[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    const files: InstallationFile[] = [];
    for (const entry of entries) {
        const path = join(directory, entry.name);
        const relativePath = relative(root, path).split(sep).join("/");
        if (directory === root && entry.name === installationManifestName) {
            continue;
        }
        const info = await lstat(path);
        if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
            throw new Error(`Unsupported installation file type: ${relativePath}`);
        }
        if (info.isDirectory()) {
            files.push(...(await walkFiles(root, path)));
            continue;
        }
        files.push({ path: relativePath, size: info.size, sha256: await hashFile(path), mode: info.mode & 0o777 });
    }
    return files;
}

export async function createInstallationManifest(directory: string, metadata: InstallationMetadata) {
    const files = await walkFiles(directory);
    if (!files.some(file => file.path === metadata.entryPoint)) {
        throw new Error(`The patched executable is missing from the installation: ${metadata.entryPoint}`);
    }
    return { schemaVersion: 1, ...metadata, files } satisfies InstallationManifest;
}

export async function writeInstallationManifest(directory: string, metadata: InstallationMetadata) {
    const manifest = await createInstallationManifest(directory, metadata);
    await writeJsonAtomic(join(directory, installationManifestName), manifest);
    return manifest;
}

export async function readInstallationManifest(directory: string): Promise<InstallationManifest> {
    const manifest = JSON.parse(
        await readFile(join(directory, installationManifestName), "utf8")
    ) as InstallationManifest;
    if (
        manifest.schemaVersion !== 1 ||
        typeof manifest.id !== "string" ||
        !manifest.id ||
        typeof manifest.entryPoint !== "string" ||
        !Array.isArray(manifest.files) ||
        manifest.files.some(
            file =>
                typeof file.path !== "string" ||
                !/^[a-f0-9]{64}$/.test(file.sha256) ||
                !Number.isSafeInteger(file.size) ||
                !Number.isSafeInteger(file.mode) ||
                file.mode < 0 ||
                file.mode > 0o777
        )
    ) {
        throw new Error("Invalid installation manifest.");
    }
    return manifest;
}

export async function verifyInstallation(directory: string, expected?: InstallationManifest) {
    const manifest = expected ?? (await readInstallationManifest(directory));
    const actual = await walkFiles(directory);
    const expectedByPath = new Map(manifest.files.map(file => [file.path, file]));
    if (actual.length !== manifest.files.length) {
        throw new Error("Installation contains missing or unexpected files.");
    }
    for (const file of actual) {
        const expectedFile = expectedByPath.get(file.path);
        if (
            !expectedFile ||
            expectedFile.size !== file.size ||
            expectedFile.sha256 !== file.sha256 ||
            (manifest.platform !== "win" && process.platform !== "win32" && expectedFile.mode !== file.mode)
        ) {
            throw new Error(`Installation file failed integrity verification: ${file.path}`);
        }
    }
    return manifest;
}
