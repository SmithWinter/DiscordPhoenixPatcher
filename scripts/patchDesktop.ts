import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type DesktopPatchOptions, desktopZip } from "../src/desktop/archive.ts";
import { downloadDesktopPackage, getDesktopPackage, isArchitecture, isPlatform } from "../src/desktop/download.ts";
import { checkOutput, openDesktopInput, prepareDesktopPackage, writeDesktopDirectory } from "../src/desktop/install.ts";
import { managedDesktopZip, writeManagedDesktop } from "../src/desktop/managed.ts";
import { assertUpdaterTarget } from "../src/desktop/support.ts";
import { currentPatcherVersion } from "../src/desktop/updater.ts";
import { parseHostVersion } from "../src/desktop/version.ts";
import { writeArchive } from "./lib/archiveOutput.ts";
import { createProgressDisplay } from "./lib/progress.ts";

const progress = createProgressDisplay();

function parseSha256(value: string) {
    if (/^[a-f0-9]{64}$/i.test(value)) {
        return value.toLowerCase();
    }
    const sri = /^sha256-([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (sri) {
        const digest = Buffer.from(sri[1], "base64");
        if (digest.length === 32) {
            return digest.toString("hex");
        }
    }
    throw new Error("--sha256 must be a 64-character hex digest or a sha256-<base64> SRI hash.");
}

async function main() {
    const { values } = parseArgs({
        options: {
            platform: { type: "string" },
            architecture: { type: "string", default: process.arch },
            input: { type: "string" },
            sha256: { type: "string" },
            output: { type: "string" },
            version: { type: "string" },
            "updater-binary": { type: "string" },
            force: { type: "boolean", short: "f", default: false },
            "no-experiments": { type: "boolean" },
            "no-updater": { type: "boolean" },
            help: { type: "boolean", short: "h" }
        }
    });
    if (values.help) {
        console.log(
            `
Usage: pnpm patch-desktop [--input FILE.distro] [--sha256 HASH] [--platform linux|osx|win] [--architecture x64|arm64] [--output PATH] [--force|-f] [--no-experiments]

Without --input, downloads the latest Phoenix build for this computer's platform and architecture.
With --input, patches an already downloaded full.distro archive instead, which also works offline.
--sha256 accepts a hex digest or an SRI hash (sha256-…) and verifies the input archive.
--no-experiments skips the optional patch that enables Experiments in Settings.
--no-updater writes the legacy app-only output without the self-update launcher.
--updater-binary uses a prebuilt target launcher for cross-platform builds.
--version is required with --input when the updater is enabled.
Saves the patched app to a directory. Use --output FILE.zip to write a ZIP.
--force, -f replaces the existing output ZIP or the entire output directory.`.trim()
        );
        return;
    }
    const hostPlatforms: Record<string, string> = { darwin: "osx", win32: "win", linux: "linux" };
    const platform = values.platform ?? hostPlatforms[process.platform];
    const arch = values.architecture;
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        throw new Error("Choose --platform linux|osx|win and --architecture x64|arm64.");
    }

    if (values.input === "") {
        throw new Error("--input cannot be empty");
    }
    if (values.output === "") {
        throw new Error("--output cannot be empty");
    }
    if (values.sha256 === "") {
        throw new Error("--sha256 cannot be empty");
    }
    if (values.sha256 && !values.input) {
        throw new Error("--sha256 cannot be used without --input");
    }
    if (values.input && !values["no-updater"] && !values.version) {
        throw new Error(
            "--version is required with --input when the updater is enabled. Use --no-updater for legacy output."
        );
    }
    if (!values["no-updater"]) {
        assertUpdaterTarget(platform, arch);
    }

    const expectedSha256 = values.sha256 ? parseSha256(values.sha256) : undefined;
    const input = values.input;
    let output = values.output;
    let desktopPackage;
    if (output === undefined) {
        if (input) {
            output = `discord-phoenix-${platform}-${arch}`;
        } else {
            progress.message(`Looking up the latest Phoenix desktop build for ${platform} ${arch}…`);
            desktopPackage = await getDesktopPackage(platform, arch);
            output = basename(desktopPackage.filename, ".zip");
        }
    }
    const destination = resolve(output);
    const zip = output.toLowerCase().endsWith(".zip");
    await checkOutput(destination, values.force, zip ? "file" : "directory");

    progress.message(
        input
            ? `Patching the existing build for ${platform} ${arch}…`
            : `Downloading the Phoenix desktop build for ${platform} ${arch}…`
    );
    if (!input && !desktopPackage) {
        desktopPackage = await getDesktopPackage(platform, arch);
    }
    const { body, sha256, size } = input
        ? { ...(await openDesktopInput(input)), sha256: expectedSha256 }
        : await downloadDesktopPackage(desktopPackage!);

    const directory = await mkdtemp(join(tmpdir(), "discord-phoenix-"));
    try {
        const downloadStatus = input ? "Reading and unpacking the build" : "Downloading and unpacking the build";
        progress.message(downloadStatus);
        const prepared = await prepareDesktopPackage(
            { body, sha256, size },
            directory,
            progress.update,
            downloadStatus
        );

        const tar = await openAsBlob(prepared.tarPath);
        const options: DesktopPatchOptions = {
            experiments: !values["no-experiments"],
            onProgress: progress.update,
            onWarning(message) {
                progress.clear();
                console.warn(message);
            }
        };
        if (!values["no-updater"]) {
            const launcher = values["updater-binary"]
                ? resolve(values["updater-binary"])
                : (
                      await import("./buildUpdater.ts").then(({ buildUpdater }) =>
                          buildUpdater({
                              platform,
                              arch,
                              output: join(directory, platform === "win" ? "Discord Phoenix.exe" : "Discord Phoenix")
                          })
                      )
                  ).output;
            const packageInfo = desktopPackage ?? {
                hostVersion: parseHostVersion(values.version!),
                version: values.version!,
                url: new URL("https://development.dl2.discordapp.net/"),
                sha256: prepared.sha256,
                size: prepared.size,
                filename: basename(destination)
            };
            if (zip) {
                progress.message("Building the managed update-enabled ZIP…");
                const managedRoot = join(directory, "managed");
                await writeManagedDesktop({
                    tar,
                    destination: managedRoot,
                    force: false,
                    launcher,
                    platform,
                    arch,
                    package: packageInfo,
                    experiments: options.experiments ?? true,
                    patcherVersion: currentPatcherVersion,
                    onProgress: progress.update,
                    onWarning: options.onWarning
                });
                const archive = await managedDesktopZip(managedRoot);
                await writeArchive(archive, destination, values.force, "Writing the ZIP", progress.update);
            } else {
                progress.message("Building the managed update-enabled installation…");
                await writeManagedDesktop({
                    tar,
                    destination,
                    force: values.force,
                    launcher,
                    platform,
                    arch,
                    package: packageInfo,
                    experiments: options.experiments ?? true,
                    patcherVersion: currentPatcherVersion,
                    onProgress: progress.update,
                    onWarning: options.onWarning
                });
            }
        } else if (zip) {
            progress.message("Patching and compressing the app…");
            const archive = await desktopZip(tar, platform, arch, options);
            const writeStatus = "Writing the ZIP";
            progress.message(writeStatus);
            await writeArchive(archive, destination, values.force, writeStatus, progress.update);
        } else {
            progress.message("Patching and extracting the app…");
            await writeDesktopDirectory(tar, platform, arch, destination, values.force, options);
        }
        progress.update({ status: "Desktop patch complete", completed: 1, total: 1 });
        progress.finish();
        if (platform === "osx" && values["no-updater"]) {
            console.warn("Patching invalidates Discord's code signature. macOS may refuse to run the modified app.");
        }
        console.log(output);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

main().catch(error => {
    progress.clear();
    console.error(error.message);
    process.exitCode = 1;
});
