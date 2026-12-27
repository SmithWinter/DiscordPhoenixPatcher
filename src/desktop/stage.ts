import { dirname, join } from "node:path";

import type { Progress } from "../shared/progress.ts";
import { brandDesktop, type DesktopBrandOptions } from "./brand.ts";
import type { UpdaterConfig } from "./config.ts";
import type { architectures, platforms } from "./download.ts";
import { extractDesktop, findDesktopEntryPoint } from "./install.ts";
import { disableMacStockUpdater, signMacInstallation, verifyMacPublisher } from "./platform/darwin.ts";
import { disableLinuxStockUpdater, signLinuxInstallation, verifyLinuxPublisher } from "./platform/linux.ts";
import { disableWindowsStockUpdater, signWindowsInstallation, verifyWindowsPublisher } from "./platform/windows.ts";

export interface StageDesktopOptions {
    version: string;
    experiments: boolean;
    assets?: DesktopBrandOptions["assets"];
    config?: UpdaterConfig;
    onProgress?: (progress: Progress) => void;
    onWarning?: (message: string) => void;
}

const platformHooks = {
    osx: {
        verifyPublisher: (directory: string, config?: UpdaterConfig) =>
            verifyMacPublisher(directory, config?.discordTeamId),
        sign: (directory: string, config?: UpdaterConfig) => signMacInstallation(directory, config?.codesignIdentity),
        disableStockUpdater: disableMacStockUpdater
    },
    win: {
        verifyPublisher: (directory: string, config?: UpdaterConfig) =>
            verifyWindowsPublisher(directory, config?.discordCertificateThumbprint),
        sign: (directory: string, config?: UpdaterConfig) =>
            signWindowsInstallation(directory, config?.signtoolCertificateName),
        disableStockUpdater: disableWindowsStockUpdater
    },
    linux: {
        verifyPublisher: verifyLinuxPublisher,
        sign: signLinuxInstallation,
        disableStockUpdater: disableLinuxStockUpdater
    }
};

export async function stageDesktopCandidate(
    tar: Blob,
    directory: string,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    options: StageDesktopOptions
) {
    const hooks = platformHooks[platform];
    const original = join(dirname(directory), "original");
    await extractDesktop(tar, platform, arch, original, {
        patch: false,
        onProgress: options.onProgress
    });
    const originalEntryPoint = await findDesktopEntryPoint(original, platform);
    await hooks.verifyPublisher(original, options.config);

    await extractDesktop(tar, platform, arch, directory, {
        strict: true,
        experiments: options.experiments,
        onProgress: options.onProgress,
        onWarning: options.onWarning
    });
    const branded = await brandDesktop({
        directory,
        platform,
        version: options.version,
        assets: options.assets
    });
    await hooks.disableStockUpdater(directory);
    await hooks.sign(directory, options.config);

    const entryPoint =
        platform === "osx"
            ? `Discord Phoenix.app/Contents/MacOS/${originalEntryPoint.split("/").pop()}`
            : originalEntryPoint;
    if (!branded.applicationPath) {
        throw new Error("Phoenix branding did not produce an application path.");
    }
    return entryPoint;
}
