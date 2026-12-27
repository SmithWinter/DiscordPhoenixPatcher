import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PNG } from "pngjs";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

import { brandDesktop } from "../../src/desktop/brand.ts";

const assetDirectory = fileURLToPath(new URL("../../assets/", import.meta.url));
const version = "1.2.3";

async function temporaryDirectory(t: test.TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "phoenix-brand-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

function plistValue(plist: string, key: string) {
    const match = new RegExp(`<key>${key}</key>\\s*<string>(.*?)</string>`).exec(plist);
    return match?.[1];
}

async function createMacLayout(root: string) {
    const bundle = join(root, "Discord Development.app");
    await mkdir(join(bundle, "Contents", "MacOS"), { recursive: true });
    await mkdir(join(bundle, "Contents", "Resources"), { recursive: true });
    await writeFile(
        join(bundle, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key>
    <string>com.hnc.DiscordDevelopment</string>
    <key>CFBundleExecutable</key>
    <string>Discord Development</string>
    <key>CFBundleName</key>
    <string>Discord Development</string>
    <key>CFBundleShortVersionString</key>
    <string>0.0.1</string>
    <key>CFBundleVersion</key>
    <string>1</string>
</dict>
</plist>
`
    );
    await writeFile(join(bundle, "Contents", "MacOS", "Discord Development"), "synthetic executable");
}

async function createWindowsExecutable() {
    const executable = NtExecutable.createEmpty(false, false);
    const resources = NtExecutableResource.from(executable);
    const info = Resource.VersionInfo.create({
        lang: 1033,
        fixedInfo: {},
        strings: [
            {
                lang: 1033,
                codepage: 1200,
                values: {
                    FileDescription: "Discord",
                    ProductName: "Discord",
                    OriginalFilename: "Discord.exe"
                }
            }
        ]
    });
    info.outputToResourceEntries(resources.entries);
    const icon = Data.IconFile.from(await readFile(join(assetDirectory, "discord-phoenix-icon.ico")));
    Resource.IconGroupEntry.replaceIconsForResource(
        resources.entries,
        1,
        1033,
        icon.icons.map(item => item.data)
    );
    resources.outputResource(executable);
    return Buffer.from(executable.generate());
}

test("macOS branding is stable, idempotent, and preserves bundle identity", async t => {
    const root = await temporaryDirectory(t);
    await createMacLayout(root);

    const first = await brandDesktop({ directory: root, platform: "osx", version });
    assert.equal(first.applicationPath, join(root, "Discord Phoenix.app"));
    await assert.rejects(access(join(root, "Discord Development.app")), /ENOENT/);

    const infoPath = join(first.applicationPath, "Contents", "Info.plist");
    const plist = await readFile(infoPath, "utf8");
    assert.equal(plistValue(plist, "CFBundleName"), "Discord Phoenix");
    assert.equal(plistValue(plist, "CFBundleDisplayName"), "Discord Phoenix");
    assert.equal(plistValue(plist, "CFBundleIconFile"), "discord-phoenix-icon");
    assert.equal(plistValue(plist, "CFBundleShortVersionString"), version);
    assert.equal(plistValue(plist, "CFBundleVersion"), version);
    assert.equal(plistValue(plist, "CFBundleIdentifier"), "com.hnc.DiscordDevelopment");
    assert.equal(plistValue(plist, "CFBundleExecutable"), "Discord Development");
    assert.deepEqual(
        await readFile(join(first.applicationPath, "Contents", "Resources", "discord-phoenix-icon.icns")),
        await readFile(join(assetDirectory, "discord-phoenix-icon.icns"))
    );

    const second = await brandDesktop({
        directory: root,
        platform: "osx",
        version,
        assets: { icns: await readFile(join(assetDirectory, "discord-phoenix-icon.icns")) }
    });
    assert.equal(second.applicationPath, first.applicationPath);
    assert.equal(plistValue(await readFile(infoPath, "utf8"), "CFBundleIdentifier"), "com.hnc.DiscordDevelopment");
});

test("macOS rejects missing or ambiguous bundles", async t => {
    const missing = await temporaryDirectory(t);
    await assert.rejects(brandDesktop({ directory: missing, platform: "osx", version }), /Missing macOS bundle/);

    const noInfo = await temporaryDirectory(t);
    await mkdir(join(noInfo, "Discord Development.app", "Contents"), { recursive: true });
    await assert.rejects(brandDesktop({ directory: noInfo, platform: "osx", version }), /Missing macOS Info.plist/);

    const ambiguous = await temporaryDirectory(t);
    await mkdir(join(ambiguous, "Discord Development.app"));
    await mkdir(join(ambiguous, "Discord Phoenix.app"));
    await assert.rejects(brandDesktop({ directory: ambiguous, platform: "osx", version }), /Ambiguous macOS bundles/);
});

test("Windows branding updates synthetic PE name, versions, and icons", async t => {
    const root = await temporaryDirectory(t);
    const executablePath = join(root, "Discord.exe");
    await writeFile(executablePath, await createWindowsExecutable());

    const result = await brandDesktop({
        directory: root,
        platform: "win",
        version,
        assets: { ico: await readFile(join(assetDirectory, "discord-phoenix-icon.ico")) }
    });
    assert.equal(result.applicationPath, executablePath);
    assert.deepEqual(result.files, ["Discord.exe"]);

    const resources = NtExecutableResource.from(NtExecutable.from(await readFile(executablePath)));
    const versions = Resource.VersionInfo.fromEntries(resources.entries);
    assert.equal(versions.length, 1);
    const values = versions[0].getStringValues({ lang: 1033, codepage: 1200 });
    assert.equal(values.FileDescription, "Discord Phoenix");
    assert.equal(values.ProductName, "Discord Phoenix");
    assert.equal(values.FileVersion, "1.2.3.0");
    assert.equal(values.ProductVersion, "1.2.3.0");
    assert.equal(values.OriginalFilename, "Discord.exe");
    assert.equal(versions[0].fixedInfo.fileVersionMS, 0x00010002);
    assert.equal(versions[0].fixedInfo.fileVersionLS, 0x00030000);

    const sourceIcon = Data.IconFile.from(await readFile(join(assetDirectory, "discord-phoenix-icon.ico")));
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].icons.length, sourceIcon.icons.length);

    await brandDesktop({
        directory: root,
        platform: "win",
        version: "2.0.102043",
        assets: { ico: await readFile(join(assetDirectory, "discord-phoenix-icon.ico")) }
    });
    const highVersion = Resource.VersionInfo.fromEntries(
        NtExecutableResource.from(NtExecutable.from(await readFile(executablePath))).entries
    )[0];
    assert.equal(highVersion.getStringValues({ lang: 1033, codepage: 1200 }).FileVersion, "2.0.102043.0");
    assert.equal(highVersion.fixedInfo.fileVersionLS, 65535 * 65536);
});

test("Windows rejects invalid executables and versions without native tools", async t => {
    const root = await temporaryDirectory(t);
    await writeFile(join(root, "Discord.exe"), "not a PE file");
    await assert.rejects(
        brandDesktop({ directory: root, platform: "win", version, assets: assetDirectory }),
        /Could not brand Windows executable Discord.exe/
    );
    await assert.rejects(
        brandDesktop({ directory: root, platform: "win", version: "v1.2.3" }),
        /Invalid desktop version/
    );
});

test("Linux branding writes a desktop entry and a validated hicolor icon set", async t => {
    const root = await temporaryDirectory(t);
    await mkdir(join(root, "bin"), { recursive: true });
    await mkdir(join(root, "resources", "app"), { recursive: true });
    await writeFile(join(root, "bin", "DiscordDevelopment"), "synthetic executable", { mode: 0o755 });
    const packageJson = '{"name":"discord-development","productName":"Discord Development"}\n';
    await writeFile(join(root, "resources", "app", "package.json"), packageJson);
    await writeFile(
        join(root, "discord-development.desktop"),
        `[Desktop Entry]
Type=Application
Name=Discord Development
Exec=bin/DiscordDevelopment %U
Icon=discord-development
StartupWMClass=discorddevelopment
`
    );

    const result = await brandDesktop({
        directory: root,
        platform: "linux",
        version,
        assets: { png: await readFile(join(assetDirectory, "discord-phoenix-icon.png")) }
    });
    assert.equal(result.applicationPath, join(root, "discord-phoenix.desktop"));
    const desktop = await readFile(result.applicationPath, "utf8");
    assert.match(desktop, /^Name=Discord Phoenix$/m);
    assert.match(desktop, /^Icon=discord-phoenix$/m);
    assert.match(desktop, /^Exec=bin\/DiscordDevelopment %U$/m);
    assert.match(desktop, /^StartupWMClass=discorddevelopment$/m);
    assert.equal(await readFile(join(root, "resources", "app", "package.json"), "utf8"), packageJson);
    await assert.rejects(access(join(root, "discord-development.desktop")), /ENOENT/);

    for (const size of [16, 32, 48, 64, 128, 256, 512]) {
        const icon = PNG.sync.read(
            await readFile(join(root, "share", "icons", "hicolor", `${size}x${size}`, "apps", "discord-phoenix.png"))
        );
        assert.equal(icon.width, size);
        assert.equal(icon.height, size);
    }
    const rootIcon = PNG.sync.read(await readFile(join(root, "discord-phoenix.png")));
    assert.equal(rootIcon.width, 512);
    assert.equal(rootIcon.height, 512);
});

test("Linux creates missing launch metadata and rejects incomplete layouts", async t => {
    const root = await temporaryDirectory(t);
    await mkdir(join(root, "usr", "bin"), { recursive: true });
    await writeFile(join(root, "usr", "bin", "discord-phoenix"), "synthetic executable");
    const result = await brandDesktop({ directory: root, platform: "linux", version, assets: assetDirectory });
    const desktop = await readFile(result.applicationPath, "utf8");
    assert.match(desktop, /^Exec=usr\/bin\/discord-phoenix$/m);
    assert.match(desktop, /^Name=Discord Phoenix$/m);
    const icon = PNG.sync.read(
        await readFile(join(root, "usr", "share", "icons", "hicolor", "16x16", "apps", "discord-phoenix.png"))
    );
    assert.equal(icon.width, 16);

    const missing = await temporaryDirectory(t);
    await assert.rejects(
        brandDesktop({ directory: missing, platform: "linux", version }),
        /Missing desktop executable/
    );
});
