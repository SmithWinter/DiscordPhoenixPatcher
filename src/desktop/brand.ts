import { lstat, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { PNG } from "pngjs";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

import { parseHostVersion } from "./version.ts";

const applicationName = "Discord Phoenix";
const iconBasename = "discord-phoenix-icon";
const linuxIconName = "discord-phoenix";
const linuxIconSizes = [16, 32, 48, 64, 128, 256, 512] as const;
const defaultAssetDirectory = new URL("../../assets/", import.meta.url);

export type DesktopBrandPlatform = "osx" | "win" | "linux";

export interface PhoenixBrandAssets {
    icns: Uint8Array;
    ico: Uint8Array;
    png: Uint8Array;
}

export interface DesktopBrandOptions {
    /** Directory containing the extracted Discord application. */
    directory: string;
    platform: DesktopBrandPlatform;
    /** One to four numeric components; every component must fit in a PE version field. */
    version: string;
    /**
     * Asset directory, file URL, or in-memory assets. In-memory assets are intended for SEA builds,
     * where the source-tree assets are not automatically available next to the bundled module.
     */
    assets?: string | URL | Partial<PhoenixBrandAssets>;
}

export interface DesktopBrandResult {
    platform: DesktopBrandPlatform;
    /** Absolute path to the .app, executable, or desktop entry. */
    applicationPath: string;
    /** Paths relative to the extracted directory, using forward slashes. */
    files: string[];
}

function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

function parseVersion(version: string) {
    if (!/^\d+(?:\.\d+){0,3}$/.test(version)) {
        throw new Error("Branding version must contain one to four numeric components.");
    }
    const parts = version.split(".").map(Number);
    if (parts.some(part => !Number.isSafeInteger(part))) {
        throw new Error("Branding version components must be safe integers.");
    }
    while (parts.length < 4) {
        parts.push(0);
    }
    return parts.map(part => Math.min(part, 65535)) as [number, number, number, number];
}

async function loadAsset(assets: DesktopBrandOptions["assets"], key: keyof PhoenixBrandAssets): Promise<Uint8Array> {
    if (assets && typeof assets === "object" && !(assets instanceof URL)) {
        const bytes = assets[key];
        if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
            throw new Error(`Missing in-memory Phoenix ${key} branding asset.`);
        }
        return bytes;
    }

    const filename = `${iconBasename}.${key}`;
    const location = assets ?? defaultAssetDirectory;
    try {
        if (location instanceof URL) {
            if (location.protocol !== "file:") {
                throw new Error("Phoenix asset URLs must use the file: protocol.");
            }
            return await readFile(new URL(filename, location));
        }
        return await readFile(join(location, filename));
    } catch (error) {
        const path = location instanceof URL ? location.href : location;
        throw new Error(`Could not load Phoenix ${key} branding asset from ${path}: ${errorMessage(error)}`, {
            cause: error
        });
    }
}

async function requireFile(path: string, description: string) {
    let info;
    try {
        info = await lstat(path);
    } catch (error) {
        throw new Error(`Missing ${description}: ${path}`, { cause: error });
    }
    if (!info.isFile()) {
        throw new Error(`Expected ${description} to be a regular file: ${path}`);
    }
}

async function findExecutable(root: string, candidates: string[]) {
    const found: string[] = [];
    for (const candidate of candidates) {
        const path = join(root, ...candidate.split("/"));
        try {
            const info = await lstat(path);
            if (!info.isFile()) {
                throw new Error(`Expected the desktop executable to be a regular file: ${path}`);
            }
            found.push(candidate);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                throw error;
            }
        }
    }
    if (found.length !== 1) {
        throw new Error(
            found.length
                ? `Ambiguous desktop executables: ${found.join(", ")}.`
                : `Missing desktop executable; expected one of ${candidates.join(", ")}.`
        );
    }
    return found[0];
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeXml(value: string) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plistValue(plist: string, key: string) {
    const keyPattern = new RegExp(`<key\\s*>\\s*${escapeRegExp(key)}\\s*</key\\s*>`, "g");
    const matches = [...plist.matchAll(keyPattern)];
    if (matches.length > 1) {
        throw new Error(`Ambiguous ${key} entries in the macOS Info.plist.`);
    }
    const match = matches[0];
    if (!match || match.index === undefined) {
        return undefined;
    }
    const rest = plist.slice(match.index + match[0].length);
    const value = /^\s*<string(?:\s[^>]*)?>([\s\S]*?)<\/string\s*>/.exec(rest);
    if (!value) {
        throw new Error(`Expected ${key} to be a string in the macOS Info.plist.`);
    }
    return value[1];
}

function setPlistValue(plist: string, key: string, value: string) {
    const keyPattern = new RegExp(`<key\\s*>\\s*${escapeRegExp(key)}\\s*</key\\s*>`, "g");
    const matches = [...plist.matchAll(keyPattern)];
    if (matches.length > 1) {
        throw new Error(`Ambiguous ${key} entries in the macOS Info.plist.`);
    }
    const encoded = escapeXml(value);
    const match = matches[0];
    if (match && match.index !== undefined) {
        const start = match.index + match[0].length;
        const rest = plist.slice(start);
        const stringValue = /^(\s*<string(?:\s[^>]*)?>)([\s\S]*?)(<\/string\s*>)/.exec(rest);
        if (stringValue) {
            return (
                plist.slice(0, start) + stringValue[1] + encoded + stringValue[3] + rest.slice(stringValue[0].length)
            );
        }
        const emptyValue = /^\s*<string(?:\s[^>]*)?\/\s*>/.exec(rest);
        if (emptyValue) {
            return (
                plist.slice(0, start) +
                emptyValue[0].replace(/<string(?:\s[^>]*)?\/\s*>/, `<string>${encoded}</string>`) +
                rest.slice(emptyValue[0].length)
            );
        }
        throw new Error(`Expected ${key} to be a string in the macOS Info.plist.`);
    }

    const rootEnd = plist.lastIndexOf("</dict>");
    if (rootEnd < 0 || !/<plist(?:\s[^>]*)?>/.test(plist)) {
        throw new Error("Expected an XML macOS Info.plist with a root dictionary.");
    }
    const lineStart = plist.lastIndexOf("\n", rootEnd) + 1;
    const indentation = /^\s*/.exec(plist.slice(lineStart, rootEnd))?.[0] ?? "";
    const entry = `${indentation}    <key>${key}</key>\n${indentation}    <string>${encoded}</string>\n`;
    return plist.slice(0, lineStart) + entry + plist.slice(lineStart);
}

async function brandMac(
    root: string,
    version: string,
    assets: DesktopBrandOptions["assets"]
): Promise<DesktopBrandResult> {
    const entries = await readdir(root, { withFileTypes: true });
    const bundles = entries.filter(
        entry =>
            entry.isDirectory() && (entry.name === "Discord Development.app" || entry.name === "Discord Phoenix.app")
    );
    if (bundles.length !== 1) {
        throw new Error(
            bundles.length
                ? "Ambiguous macOS bundles; expected only Discord Development.app or Discord Phoenix.app."
                : "Missing macOS bundle; expected Discord Development.app or Discord Phoenix.app."
        );
    }

    const source = join(root, bundles[0].name);
    const destination = join(root, "Discord Phoenix.app");
    const infoPath = join(source, "Contents", "Info.plist");
    await requireFile(infoPath, "macOS Info.plist");
    const originalPlist = await readFile(infoPath, "utf8");
    const bundleIdentifier = plistValue(originalPlist, "CFBundleIdentifier");
    const bundleExecutable = plistValue(originalPlist, "CFBundleExecutable");
    if (!bundleIdentifier || !bundleExecutable) {
        throw new Error("macOS Info.plist must contain CFBundleIdentifier and CFBundleExecutable strings.");
    }

    let plist = originalPlist;
    for (const [key, value] of [
        ["CFBundleName", applicationName],
        ["CFBundleDisplayName", applicationName],
        ["CFBundleIconFile", iconBasename],
        ["CFBundleShortVersionString", version],
        ["CFBundleVersion", version]
    ] as const) {
        plist = setPlistValue(plist, key, value);
    }

    const icns = await loadAsset(assets, "icns");
    if (icns.length < 8 || Buffer.from(icns.subarray(0, 4)).toString("ascii") !== "icns") {
        throw new Error("Invalid Phoenix ICNS asset: missing icns header.");
    }
    if (Buffer.from(icns.subarray(4, 8)).readUInt32BE(0) !== icns.length) {
        throw new Error("Invalid Phoenix ICNS asset: declared length does not match the file.");
    }

    const resources = join(source, "Contents", "Resources");
    const iconPath = join(resources, `${iconBasename}.icns`);
    await mkdir(resources, { recursive: true });
    await writeFile(infoPath, plist);
    await writeFile(iconPath, icns);
    if (source !== destination) {
        await rename(source, destination);
    }

    const finalInfoPath = join(destination, "Contents", "Info.plist");
    const finalPlist = await readFile(finalInfoPath, "utf8");
    for (const [key, expected] of [
        ["CFBundleName", applicationName],
        ["CFBundleDisplayName", applicationName],
        ["CFBundleIconFile", iconBasename],
        ["CFBundleShortVersionString", version],
        ["CFBundleVersion", version],
        ["CFBundleIdentifier", bundleIdentifier],
        ["CFBundleExecutable", bundleExecutable]
    ] as const) {
        if (plistValue(finalPlist, key) !== expected) {
            throw new Error(`macOS branding validation failed for ${key}.`);
        }
    }
    const finalIconPath = join(destination, "Contents", "Resources", `${iconBasename}.icns`);
    await requireFile(finalIconPath, "macOS Phoenix icon");
    if (!Buffer.from(await readFile(finalIconPath)).equals(icns)) {
        throw new Error("macOS branding validation failed: the Phoenix ICNS differs from the source asset.");
    }

    return {
        platform: "osx",
        applicationPath: destination,
        files: [finalInfoPath, finalIconPath].map(path => relative(root, path).split(sep).join("/"))
    };
}

function versionLanguages(info: Resource.VersionInfo) {
    const languages = info.getAllLanguagesForStringValues();
    if (languages.length) {
        return languages;
    }
    const lang = Number(info.lang);
    return [{ lang: Number.isInteger(lang) ? lang : 1033, codepage: 1200 }];
}

function updateWindowsResources(
    bytes: Uint8Array,
    ico: Uint8Array,
    parts: [number, number, number, number],
    displayVersion: string
) {
    const executable = NtExecutable.from(bytes, { ignoreCert: true });
    const resources = NtExecutableResource.from(executable);
    const versions = Resource.VersionInfo.fromEntries(resources.entries);
    if (!versions.length) {
        versions.push(Resource.VersionInfo.create({ lang: 1033, fixedInfo: {}, strings: [] }));
    }
    const version = displayVersion;
    for (const info of versions) {
        for (const language of versionLanguages(info)) {
            info.setFileVersion(...parts, language.lang);
            info.setProductVersion(...parts, language.lang);
            info.setStringValues(language, {
                FileDescription: applicationName,
                ProductName: applicationName,
                FileVersion: version,
                ProductVersion: version
            });
        }
        info.outputToResourceEntries(resources.entries);
    }

    const iconFile = Data.IconFile.from(ico);
    if (!iconFile.icons.length) {
        throw new Error("The Phoenix ICO asset does not contain any icons.");
    }
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
    if (!groups.length) {
        Resource.IconGroupEntry.replaceIconsForResource(
            resources.entries,
            1,
            1033,
            iconFile.icons.map(icon => icon.data)
        );
    } else {
        for (const group of groups) {
            Resource.IconGroupEntry.replaceIconsForResource(
                resources.entries,
                group.id,
                group.lang,
                iconFile.icons.map(icon => icon.data)
            );
        }
    }
    resources.outputResource(executable);
    return Buffer.from(executable.generate());
}

function validateWindowsResources(
    bytes: Uint8Array,
    parts: [number, number, number, number],
    iconCount: number,
    displayVersion: string
) {
    const resources = NtExecutableResource.from(NtExecutable.from(bytes));
    const versions = Resource.VersionInfo.fromEntries(resources.entries);
    if (!versions.length) {
        throw new Error("Windows branding validation failed: no version resource was written.");
    }
    const version = displayVersion;
    for (const info of versions) {
        const languages = versionLanguages(info);
        if (!languages.length) {
            throw new Error("Windows branding validation failed: no version string language was written.");
        }
        for (const language of languages) {
            const values = info.getStringValues(language);
            if (
                values.FileDescription !== applicationName ||
                values.ProductName !== applicationName ||
                values.FileVersion !== version ||
                values.ProductVersion !== version
            ) {
                throw new Error(
                    "Windows branding validation failed: application name or version strings are incorrect."
                );
            }
        }
        if (
            info.fixedInfo.fileVersionMS !== parts[0] * 65536 + parts[1] ||
            info.fixedInfo.fileVersionLS !== parts[2] * 65536 + parts[3] ||
            info.fixedInfo.productVersionMS !== parts[0] * 65536 + parts[1] ||
            info.fixedInfo.productVersionLS !== parts[2] * 65536 + parts[3]
        ) {
            throw new Error("Windows branding validation failed: fixed version fields are incorrect.");
        }
    }
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
    if (!groups.length || groups.some(group => group.icons.length !== iconCount)) {
        throw new Error("Windows branding validation failed: Phoenix icon groups were not written.");
    }
}

async function brandWindows(
    root: string,
    parts: [number, number, number, number],
    assets: DesktopBrandOptions["assets"],
    displayVersion: string
): Promise<DesktopBrandResult> {
    const executableName = await findExecutable(root, ["Discord.exe", "DiscordDevelopment.exe", "Discord Phoenix.exe"]);
    const executablePath = join(root, executableName);
    const ico = await loadAsset(assets, "ico");
    let output: Buffer;
    let iconCount: number;
    try {
        iconCount = Data.IconFile.from(ico).icons.length;
        output = updateWindowsResources(await readFile(executablePath), ico, parts, displayVersion);
        validateWindowsResources(output, parts, iconCount, displayVersion);
    } catch (error) {
        throw new Error(`Could not brand Windows executable ${executableName}: ${errorMessage(error)}`, {
            cause: error
        });
    }
    await writeFile(executablePath, output);
    try {
        validateWindowsResources(await readFile(executablePath), parts, iconCount, displayVersion);
    } catch (error) {
        throw new Error(`Windows branding validation failed after writing ${executableName}: ${errorMessage(error)}`, {
            cause: error
        });
    }
    return {
        platform: "win",
        applicationPath: executablePath,
        files: [executableName.split("/").join("/")]
    };
}

function desktopEntryValue(contents: string, key: string) {
    const lines = contents.split(/\r?\n/);
    let inDesktopEntry = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            inDesktopEntry = trimmed === "[Desktop Entry]";
            continue;
        }
        if (inDesktopEntry && line.startsWith(`${key}=`)) {
            return line.slice(key.length + 1);
        }
    }
    return undefined;
}

function setDesktopEntryValue(contents: string, key: string, value: string) {
    const newline = contents.includes("\r\n") ? "\r\n" : "\n";
    const lines = contents.split(/\r?\n/);
    const section = lines.findIndex(line => line.trim() === "[Desktop Entry]");
    if (section < 0) {
        throw new Error("Linux desktop entry is missing its [Desktop Entry] section.");
    }
    let end = lines.length;
    let found = -1;
    for (let index = section + 1; index < lines.length; index++) {
        if (/^\s*\[.*\]\s*$/.test(lines[index])) {
            end = index;
            break;
        }
        if (lines[index].startsWith(`${key}=`)) {
            if (found >= 0) {
                throw new Error(`Duplicate ${key} in the Linux desktop entry.`);
            }
            found = index;
        }
    }
    if (found >= 0) {
        lines[found] = `${key}=${value}`;
    } else {
        lines.splice(end, 0, `${key}=${value}`);
    }
    return lines.join(newline);
}

function resizePng(source: PNG, size: number) {
    if (source.width === size && source.height === size) {
        return source;
    }
    const output = new PNG({ width: size, height: size });
    const scaleX = source.width / size;
    const scaleY = source.height / size;
    for (let y = 0; y < size; y++) {
        const startY = Math.floor(y * scaleY);
        const endY = Math.ceil((y + 1) * scaleY);
        for (let x = 0; x < size; x++) {
            const startX = Math.floor(x * scaleX);
            const endX = Math.ceil((x + 1) * scaleX);
            let weightTotal = 0;
            let alphaTotal = 0;
            let red = 0;
            let green = 0;
            let blue = 0;
            for (let sourceY = startY; sourceY < endY; sourceY++) {
                const weightY = Math.min(sourceY + 1, (y + 1) * scaleY) - Math.max(sourceY, y * scaleY);
                for (let sourceX = startX; sourceX < endX; sourceX++) {
                    const weightX = Math.min(sourceX + 1, (x + 1) * scaleX) - Math.max(sourceX, x * scaleX);
                    const weight = weightX * weightY;
                    const offset = (sourceY * source.width + sourceX) * 4;
                    const alpha = source.data[offset + 3];
                    weightTotal += weight;
                    alphaTotal += alpha * weight;
                    red += source.data[offset] * alpha * weight;
                    green += source.data[offset + 1] * alpha * weight;
                    blue += source.data[offset + 2] * alpha * weight;
                }
            }
            const offset = (y * size + x) * 4;
            output.data[offset] = alphaTotal ? Math.round(red / alphaTotal) : 0;
            output.data[offset + 1] = alphaTotal ? Math.round(green / alphaTotal) : 0;
            output.data[offset + 2] = alphaTotal ? Math.round(blue / alphaTotal) : 0;
            output.data[offset + 3] = Math.round(alphaTotal / weightTotal);
        }
    }
    return output;
}

async function brandLinux(root: string, assets: DesktopBrandOptions["assets"]): Promise<DesktopBrandResult> {
    const executableName = await findExecutable(root, [
        "bin/DiscordDevelopment",
        "bin/discord-phoenix",
        "bin/Discord Phoenix",
        "Discord Phoenix",
        "usr/bin/discord-phoenix"
    ]);
    const entries = await readdir(root, { withFileTypes: true });
    const desktopFiles = entries.filter(entry => entry.name.endsWith(".desktop"));
    if (desktopFiles.length > 1) {
        throw new Error(`Ambiguous Linux desktop entries: ${desktopFiles.map(entry => entry.name).join(", ")}.`);
    }
    const sourceDesktop = desktopFiles.length ? join(root, desktopFiles[0].name) : undefined;
    if (sourceDesktop) {
        await requireFile(sourceDesktop, "Linux desktop entry");
    }
    const originalDesktop = sourceDesktop
        ? await readFile(sourceDesktop, "utf8")
        : `[Desktop Entry]\nType=Application\nExec=${executableName}\nTerminal=false\nCategories=Network;InstantMessaging;\n`;
    const startupWindowClass = desktopEntryValue(originalDesktop, "StartupWMClass");
    let desktop = originalDesktop;
    desktop = setDesktopEntryValue(desktop, "Name", applicationName);
    desktop = setDesktopEntryValue(desktop, "Icon", linuxIconName);

    let sourceIcon: PNG;
    try {
        sourceIcon = PNG.sync.read(Buffer.from(await loadAsset(assets, "png")));
    } catch (error) {
        throw new Error(`Could not decode the Phoenix PNG asset: ${errorMessage(error)}`, { cause: error });
    }
    if (sourceIcon.width !== sourceIcon.height || sourceIcon.width < 512) {
        throw new Error("The Phoenix PNG asset must be square and at least 512 by 512 pixels.");
    }

    const desktopPath = join(root, `${linuxIconName}.desktop`);
    if (sourceDesktop && sourceDesktop !== desktopPath) {
        await rename(sourceDesktop, desktopPath);
    }
    await writeFile(desktopPath, desktop);
    const iconPrefix = executableName.startsWith("usr/") ? "usr/share/icons/hicolor" : "share/icons/hicolor";
    const outputFiles = [desktopPath];
    for (const size of linuxIconSizes) {
        const output = PNG.sync.write(resizePng(sourceIcon, size));
        const iconPath = join(root, ...iconPrefix.split("/"), `${size}x${size}`, "apps", `${linuxIconName}.png`);
        await mkdir(dirname(iconPath), { recursive: true });
        await writeFile(iconPath, output);
        const check = PNG.sync.read(await readFile(iconPath));
        if (check.width !== size || check.height !== size) {
            throw new Error(`Linux icon validation failed for the ${size} by ${size} icon.`);
        }
        outputFiles.push(iconPath);
        if (size === 512) {
            const rootIcon = join(root, `${linuxIconName}.png`);
            await writeFile(rootIcon, output);
            outputFiles.push(rootIcon);
        }
    }

    const finalDesktop = await readFile(desktopPath, "utf8");
    if (
        desktopEntryValue(finalDesktop, "Name") !== applicationName ||
        desktopEntryValue(finalDesktop, "Icon") !== linuxIconName
    ) {
        throw new Error("Linux desktop entry validation failed: name or icon is incorrect.");
    }
    if (desktopEntryValue(finalDesktop, "StartupWMClass") !== startupWindowClass) {
        throw new Error("Linux desktop entry validation failed: StartupWMClass identity changed.");
    }
    return {
        platform: "linux",
        applicationPath: desktopPath,
        files: outputFiles.map(path => relative(root, path).split(sep).join("/"))
    };
}

/**
 * Applies Phoenix presentation branding without changing bundle IDs, executable names, package names,
 * StartupWMClass, or other identifiers used to locate existing user data. Windows output is unsigned;
 * callers must verify the upstream signature first and apply their own signature afterwards if required.
 */
export async function brandDesktop({
    directory,
    platform,
    version,
    assets
}: DesktopBrandOptions): Promise<DesktopBrandResult> {
    const root = resolve(directory);
    const info = await stat(root).catch(error => {
        throw new Error(`Could not access extracted desktop directory ${root}: ${errorMessage(error)}`, {
            cause: error
        });
    });
    if (!info.isDirectory()) {
        throw new Error(`Extracted desktop path is not a directory: ${root}`);
    }
    parseHostVersion(version);
    switch (platform) {
        case "osx":
            return brandMac(root, version, assets);
        case "win": {
            const displayVersion = [...version.split("."), "0", "0", "0"].slice(0, 4).join(".");
            return brandWindows(root, parseVersion(version), assets, displayVersion);
        }
        case "linux":
            return brandLinux(root, assets);
        default:
            throw new Error(`Unsupported desktop branding platform: ${String(platform)}.`);
    }
}
