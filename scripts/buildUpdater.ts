import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { readNativeImage } from "../src/native/image.ts";
import { officialNodeBinary } from "./lib/officialNode.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const viteConfig = fileURLToPath(new URL("../vite.updater.config.ts", import.meta.url));
const assetNames = ["discord-phoenix-icon.icns", "discord-phoenix-icon.ico", "discord-phoenix-icon.png"] as const;
const nativeFormats = { linux: "ELF", osx: "Mach-O", win: "PE" } as const;
const nativeMachines = {
    PE: { x64: 0x8664, arm64: 0xaa64 },
    "Mach-O": { x64: 0x01000007, arm64: 0x0100000c },
    ELF: { x64: 0x3e, arm64: 0xb7 }
} as const;

type UpdaterPlatform = "linux" | "osx" | "win";
type UpdaterArchitecture = "x64" | "arm64";

export interface BuildUpdaterOptions {
    platform: UpdaterPlatform;
    architecture?: UpdaterArchitecture;
    /** Alias used by desktop packaging options. */
    arch?: UpdaterArchitecture;
    output: string;
    nodeBinary?: string;
    nodeSha256?: string;
    nodeVersion?: string;
}

export interface BuildUpdaterResult {
    output: string;
    provenance: string;
    platform: UpdaterPlatform;
    architecture: UpdaterArchitecture;
    nodeVersion: string;
    nodeSha256: string;
    sha256: string;
}

function hostPlatform(): UpdaterPlatform {
    if (process.platform === "darwin") {
        return "osx";
    }
    if (process.platform === "win32") {
        return "win";
    }
    if (process.platform === "linux") {
        return "linux";
    }
    throw new Error(`Unsupported build host platform: ${process.platform}`);
}

function validateOptions(options: BuildUpdaterOptions) {
    if (!["linux", "osx", "win"].includes(options.platform)) {
        throw new Error("Choose --platform linux|osx|win.");
    }
    const architecture = options.architecture ?? options.arch;
    if (!architecture || !["x64", "arm64"].includes(architecture)) {
        throw new Error("Choose --architecture x64|arm64.");
    }
    if (options.architecture && options.arch && options.architecture !== options.arch) {
        throw new Error("The architecture and arch options must match when both are provided.");
    }
    if (!options.output) {
        throw new Error("--output cannot be empty.");
    }

    const cross = options.platform !== hostPlatform() || architecture !== process.arch;
    const override = Boolean(options.nodeBinary || options.nodeSha256 || options.nodeVersion);
    const customNode = cross || override;
    if (customNode && (!options.nodeBinary || !options.nodeSha256 || !options.nodeVersion)) {
        throw new Error(
            "Cross builds require --node-binary, --node-sha256, and --node-version for custom or cross targets."
        );
    }
    if (options.nodeVersion && options.nodeVersion !== process.version) {
        throw new Error(`--node-version must exactly match the build Node version ${process.version}.`);
    }
    if (options.nodeSha256 && !/^[a-f0-9]{64}$/i.test(options.nodeSha256)) {
        throw new Error("--node-sha256 must be a 64-character hexadecimal SHA-256 digest.");
    }
    if (options.platform === "win" && !options.output.toLowerCase().endsWith(".exe")) {
        throw new Error("Windows launcher --output must end in .exe.");
    }
    if (options.platform === "osx" && process.platform !== "darwin") {
        throw new Error("Building a signed macOS launcher requires a macOS build host.");
    }
    if (Number(process.versions.node.split(".")[0]) < 26) {
        throw new Error("Building an ESM SEA launcher requires Node.js 26 or newer.");
    }

    return {
        architecture: architecture as UpdaterArchitecture,
        cross,
        nodeBinary: resolve(customNode ? options.nodeBinary! : process.execPath),
        nodeSha256: customNode ? options.nodeSha256!.toLowerCase() : undefined,
        nodeVersion: customNode ? options.nodeVersion! : process.version
    };
}

async function digestFile(path: string) {
    const bytes = await readFile(path);
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function verifyArchitecture(
    bytes: Uint8Array<ArrayBuffer>,
    platform: UpdaterPlatform,
    architecture: UpdaterArchitecture,
    path: string
) {
    let format: keyof typeof nativeMachines;
    let machine: number;
    try {
        const native = readNativeImage(bytes);
        format = native.format;
        machine = native.image.machine;
    } catch (error) {
        throw new Error(
            `Could not parse native executable ${path}: ${error instanceof Error ? error.message : error}`,
            {
                cause: error
            }
        );
    }
    const expectedFormat = nativeFormats[platform];
    const expectedMachine = nativeMachines[format][architecture];
    if (format !== expectedFormat || machine !== expectedMachine) {
        throw new Error(
            `Native executable ${path} is ${format} machine 0x${machine.toString(16)}; expected ${expectedFormat} ${architecture}.`
        );
    }
}

async function run(command: string, args: string[]) {
    await new Promise<void>((resolvePromise, reject) => {
        const child = spawn(command, args, { stdio: "inherit", shell: false });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (code === 0) {
                resolvePromise();
            } else {
                reject(new Error(`${basename(command)} exited with ${code ?? `signal ${signal}`}.`));
            }
        });
    });
}

async function fileDigest(path: string) {
    const info = await stat(path);
    if (!info.isFile()) {
        throw new Error(`Expected a regular file: ${path}`);
    }
    const { sha256 } = await digestFile(path);
    return { sha256, size: info.size };
}

async function hasSeaSupport(path: string) {
    const variables = process.config.variables as { single_executable_application?: boolean };
    if (path === process.execPath && variables.single_executable_application === false) {
        return false;
    }
    return (await readFile(path)).includes(Buffer.from("NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"));
}

export async function buildUpdater(options: BuildUpdaterOptions): Promise<BuildUpdaterResult> {
    const validated = validateOptions(options);
    const output = resolve(options.output);
    let archiveSha256: string | undefined;
    let buildNodeBinary = process.execPath;
    if (!(await hasSeaSupport(buildNodeBinary))) {
        const official = await officialNodeBinary(process.version, process.platform, process.arch);
        buildNodeBinary = official.path;
        if (!validated.cross && !options.nodeBinary) {
            validated.nodeBinary = official.path;
            validated.nodeSha256 = official.sha256;
            archiveSha256 = official.archiveSha256;
        }
    }
    const buildNode = await digestFile(buildNodeBinary);
    const node = await digestFile(validated.nodeBinary);
    if (validated.nodeSha256 && node.sha256 !== validated.nodeSha256) {
        throw new Error(
            `Node binary SHA-256 mismatch for ${validated.nodeBinary}: expected ${validated.nodeSha256}, got ${node.sha256}.`
        );
    }
    verifyArchitecture(node.bytes, options.platform, validated.architecture, validated.nodeBinary);

    const assets = Object.fromEntries(
        await Promise.all(
            assetNames.map(async name => {
                const path = resolve(projectRoot, "assets", name);
                return [name, { path, ...(await fileDigest(path)) }] as const;
            })
        )
    );

    const temporary = await mkdtemp(resolve(tmpdir(), "discord-phoenix-sea-"));
    try {
        const bundleDirectory = resolve(temporary, "bundle");
        const { build, version: viteVersion } = await import("vite");
        await build({
            configFile: viteConfig,
            root: projectRoot,
            build: { outDir: bundleDirectory, emptyOutDir: true }
        });
        const bundlePath = resolve(bundleDirectory, "updater.mjs");
        const bundleDigest = await fileDigest(bundlePath);

        const stagedOutput = resolve(temporary, options.platform === "win" ? "launcher.exe" : "launcher");
        const seaConfig = {
            main: bundlePath,
            mainFormat: "module",
            executable: validated.nodeBinary,
            output: stagedOutput,
            disableExperimentalSEAWarning: true,
            execArgvExtension: "none",
            useCodeCache: false,
            useSnapshot: false,
            assets: Object.fromEntries(assetNames.map(name => [name, assets[name].path]))
        };
        const configPath = resolve(temporary, "sea-config.json");
        await writeFile(configPath, `${JSON.stringify(seaConfig, null, 4)}\n`);
        await run(buildNodeBinary, [`--build-sea=${configPath}`]);

        if (process.platform !== "win32") {
            await chmod(stagedOutput, 0o755);
        }
        verifyArchitecture(await readFile(stagedOutput), options.platform, validated.architecture, stagedOutput);

        let codeSignature: "ad-hoc" | "configured" | undefined;
        if (options.platform === "osx") {
            const identity = process.env.PHOENIX_CODESIGN_IDENTITY?.trim() || "-";
            codeSignature = identity === "-" ? "ad-hoc" : "configured";
            await run("codesign", ["--force", "--sign", identity, stagedOutput]);
            await run("codesign", ["--verify", "--strict", stagedOutput]);
        }

        await mkdir(dirname(output), { recursive: true });
        await copyFile(stagedOutput, output);
        if (process.platform !== "win32") {
            await chmod(output, 0o755);
        }
        const launcherDigest = await fileDigest(output);
        const packageJson = JSON.parse(await readFile(resolve(projectRoot, "package.json"), "utf8")) as {
            version: string;
        };
        const provenance = {
            schemaVersion: 1,
            platform: options.platform,
            architecture: validated.architecture,
            patcherVersion: packageJson.version,
            nodeVersion: validated.nodeVersion,
            nodeExecutable: { sha256: node.sha256, size: node.bytes.length, archiveSha256 },
            launcher: { filename: basename(output), ...launcherDigest },
            bundle: bundleDigest,
            assets: Object.fromEntries(
                assetNames.map(name => [name, { sha256: assets[name].sha256, size: assets[name].size }])
            ),
            buildTools: { node: process.version, vite: viteVersion, buildNodeSha256: buildNode.sha256 },
            codeSignature
        };
        const provenancePath = `${output}.provenance.json`;
        await writeFile(provenancePath, `${JSON.stringify(provenance, null, 4)}\n`);
        return {
            output,
            provenance: provenancePath,
            platform: options.platform,
            architecture: validated.architecture,
            nodeVersion: validated.nodeVersion,
            nodeSha256: node.sha256,
            sha256: launcherDigest.sha256
        };
    } finally {
        await rm(temporary, { recursive: true, force: true });
    }
}

function help() {
    console.log(
        `Usage: node scripts/buildUpdater.ts [options]

Build the self-contained Discord Phoenix SEA launcher and write
OUTPUT.provenance.json with exact Node/Vite versions and input/output digests.

Options:
  --platform linux|osx|win       Target platform (default: host)
  --architecture x64|arm64       Target architecture (default: host)
  --output PATH                  Launcher path (Windows paths must end in .exe)
  --node-binary PATH             Verified target Node binary; required for cross builds
  --node-sha256 HEX              Expected target Node SHA-256; required for cross builds
  --node-version vX.Y.Z          Exact target Node version; required for cross builds
  --help, -h                     Show this help

Host builds use process.execPath when it supports SEA, otherwise an official
Node binary is downloaded and verified. Custom/cross builds must use a target
binary whose version exactly matches this build Node (${process.version}).
On macOS the launcher is signed with PHOENIX_CODESIGN_IDENTITY, or ad-hoc when
that variable is unset.`
    );
}

async function cli() {
    const { values } = parseArgs({
        options: {
            platform: { type: "string", default: hostPlatform() },
            architecture: { type: "string", default: process.arch },
            output: { type: "string" },
            "node-binary": { type: "string" },
            "node-sha256": { type: "string" },
            "node-version": { type: "string" },
            help: { type: "boolean", short: "h", default: false }
        }
    });
    if (values.help) {
        help();
        return;
    }
    const platform = values.platform as UpdaterPlatform;
    const architecture = values.architecture as UpdaterArchitecture;
    const output =
        values.output ??
        resolve("dist", `discord-phoenix-launcher-${platform}-${architecture}${platform === "win" ? ".exe" : ""}`);
    const result = await buildUpdater({
        platform,
        architecture,
        output,
        nodeBinary: values["node-binary"],
        nodeSha256: values["node-sha256"],
        nodeVersion: values["node-version"]
    });
    console.log(result.output);
    console.log(result.provenance);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    cli().catch(error => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    });
}
