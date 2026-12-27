import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import { activeMacInstallationPath, publishMacActive, verifyMacActive } from "../../src/desktop/platform/darwin.ts";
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
