import { architectures, platforms } from "./download.ts";

const updaterTargets: Record<keyof typeof platforms, readonly (keyof typeof architectures)[]> = {
    osx: ["x64", "arm64"],
    win: ["x64"],
    linux: ["x64", "arm64"]
};

export function supportsUpdater(platform: keyof typeof platforms, arch: keyof typeof architectures) {
    return updaterTargets[platform].includes(arch);
}

export function assertUpdaterTarget(platform: keyof typeof platforms, arch: keyof typeof architectures) {
    if (!supportsUpdater(platform, arch)) {
        throw new Error(
            `Automatic updates are not enabled for ${platforms[platform]} ${architectures[arch]}; use the manual --no-updater build.`
        );
    }
}
