export const platforms = { linux: "Linux", osx: "macOS", win: "Windows" };
export const architectures = { x64: "x64", arm64: "ARM64" };

const maxManifestBytes = 64 * 1024;

async function readManifest(response: Response) {
    if (!response.body) {
        throw new Error("Discord's desktop manifest has no body.");
    }
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxManifestBytes)) {
        await response.body.cancel();
        throw new Error("Discord's desktop manifest is too large.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    while (true) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        size += value.byteLength;
        if (size > maxManifestBytes) {
            await reader.cancel();
            throw new Error("Discord's desktop manifest is too large.");
        }
        body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body) as unknown;
}

export function isPlatform(value: string): value is keyof typeof platforms {
    return Object.hasOwn(platforms, value);
}

export function isArchitecture(value: string): value is keyof typeof architectures {
    return Object.hasOwn(architectures, value);
}

export async function getDesktopPackage(
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    signal?: AbortSignal
) {
    const manifest = new URL("https://updates.discord.com/distributions/phoenix/manifests/latest");
    manifest.search = new URLSearchParams({ platform, arch, channel: "development" }).toString();
    const response = await fetch(manifest, { signal });
    if (!response.ok) {
        throw new Error(`Discord's desktop manifest returned HTTP ${response.status}.`);
    }

    const { full } = (await readManifest(response)) as {
        full: {
            host_version: number[];
            package_sha256: string;
            package_size: number;
            url: string;
        };
    };
    if (
        !Array.isArray(full?.host_version) ||
        !full.host_version.length ||
        !full.host_version.every(part => Number.isSafeInteger(part) && part >= 0) ||
        !Number.isSafeInteger(full.package_size) ||
        full.package_size <= 0 ||
        !/^[a-f0-9]{64}$/.test(full.package_sha256)
    ) {
        throw new Error("Missing full package in Discord's desktop manifest.");
    }

    const version = full.host_version.join(".");
    const url = new URL(full.url);
    if (
        url.origin !== "https://development.dl2.discordapp.net" ||
        url.pathname !== `/distro/phoenix/development/${platform}/${arch}/${version}/full.distro`
    ) {
        throw new Error("Unexpected desktop package URL in Discord's manifest.");
    }

    return {
        hostVersion: [...full.host_version],
        version,
        url,
        sha256: full.package_sha256,
        size: full.package_size,
        filename: `discord-phoenix-${version}-${platform}-${arch}.zip`
    };
}

export async function downloadDesktopPackage(
    { url, sha256, size, filename }: Awaited<ReturnType<typeof getDesktopPackage>>,
    signal?: AbortSignal
) {
    const download = await fetch(url, { signal, redirect: "manual" });
    if (download.status !== 200 || !download.body) {
        throw new Error(`Discord's desktop package returned HTTP ${download.status}.`);
    }
    const length = download.headers.get("content-length");
    if (length !== null && Number(length) !== size) {
        await download.body.cancel();
        throw new Error("Discord's desktop package size differs from its manifest.");
    }
    return {
        body: download.body,
        sha256,
        size,
        filename
    };
}

export async function downloadDesktop(
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    signal?: AbortSignal
) {
    const desktopPackage = await getDesktopPackage(platform, arch, signal);
    return downloadDesktopPackage(desktopPackage, signal);
}
