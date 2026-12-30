import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import {
    activeMacInstallationPath,
    publishMacActive,
    signMacInstallation,
    verifyMacActive
} from "../../src/desktop/platform/darwin.ts";
import { runProcess } from "../../src/desktop/platform/process.ts";
import type { UpdateRecord } from "../../src/desktop/update-state.ts";

it("publishes and verifies a stable active macOS bundle path", async t => {
    const root = join(tmpdir(), `phoenix-mac-active-${process.pid}-${Date.now()}`);
    t.after(() => rm(root, { recursive: true, force: true }));
    const id = "a".repeat(64);
    const record: UpdateRecord = {
        id,
        channel: "development",
        platform: "osx",
        arch: "arm64",
        hostVersion: [1, 0, 0],
        version: "1.0.0",
        packageSha256: "b".repeat(64),
        patcherVersion: "1.0.0",
        patchOptions: { experiments: true },
        entryPoint: "Discord Phoenix.app/Contents/MacOS/Discord"
    };
    const version = join(root, "versions", id);
    await mkdir(join(version, "Discord Phoenix.app", "Contents", "MacOS"), { recursive: true });
    await writeFile(join(version, record.entryPoint), "patched");
    await writeInstallationManifest(version, record);

    await publishMacActive(root, record);
    assert.equal(await readFile(activeMacInstallationPath(root, record), "utf8"), "patched");
    assert.equal((await verifyMacActive(root)).id, id);
});

const macInfoPlist = (identifier: string, executable: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>CFBundleName</key><string>${executable}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`;

it(
    "preserves nested macOS security entitlements while re-signing",
    { skip: process.platform !== "darwin" },
    async t => {
        const root = await mkdtemp(join(tmpdir(), `phoenix-mac-sign-${process.pid}-`));
        t.after(() => rm(root, { recursive: true, force: true }));
        const app = join(root, "Outer.app");
        const helper = join(app, "Contents", "Frameworks", "Helper.app");
        const dylib = join(app, "Contents", "Frameworks", "libNested.dylib");
        for (const [bundle, identifier, executable] of [
            [app, "test.outer", "Outer"],
            [helper, "test.helper", "Helper"]
        ]) {
            await mkdir(join(bundle, "Contents", "MacOS"), { recursive: true });
            await writeFile(join(bundle, "Contents", "Info.plist"), macInfoPlist(identifier, executable));
            await cp("/usr/bin/true", join(bundle, "Contents", "MacOS", executable));
        }
        await cp("/usr/bin/true", dylib);
        const originalEntitlements = join(root, "original.plist");
        await writeFile(
            originalEntitlements,
            `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.device.audio-input</key><true/>
<key>com.apple.security.device.camera</key><true/>
<key>com.example.reusable</key><false/>
</dict></plist>
`
        );
        for (const target of [dylib, helper, app]) {
            await runProcess("codesign", ["--force", "--sign", "-", "--entitlements", originalEntitlements, target]);
        }

        await signMacInstallation(root);

        for (const target of [dylib, helper, app]) {
            const { stdout } = await runProcess("codesign", ["-d", "--entitlements", "-", "--xml", target]);
            assert.match(stdout, /com\.apple\.security\.device\.audio-input/);
            assert.match(stdout, /com\.apple\.security\.device\.camera/);
            assert.doesNotMatch(stdout, /com\.example\.reusable/);
        }
    }
);
