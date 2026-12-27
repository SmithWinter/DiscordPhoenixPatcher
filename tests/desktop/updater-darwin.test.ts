import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { brotliCompressSync } from "node:zlib";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import { activeMacInstallationPath } from "../../src/desktop/platform/darwin.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    saveState,
    type UpdateRecord
} from "../../src/desktop/update-state.ts";
import { getLaunchableInstallation, launchablePath, rollbackUpdate, runUpdate } from "../../src/desktop/updater.ts";

const entryPoint = "Discord Phoenix.app/Contents/MacOS/Discord";

function identity(version: number[], hash: string) {
    return createUpdateIdentity({
        channel: "development",
        platform: "osx",
        arch: "arm64",
        hostVersion: version,
        packageSha256: hash,
        patcherVersion: "1.0.0",
        patchOptions: { experiments: true }
    });
}

it("publishes updates and rollbacks through the stable macOS active bundle", async t => {
    const root = join(tmpdir(), `phoenix-mac-updater-${process.pid}-${Date.now()}`);
    t.after(() => rm(root, { recursive: true, force: true }));
    const firstIdentity = identity([1, 0, 0], "a".repeat(64));
    const first: UpdateRecord = {
        id: createInstallationId(firstIdentity),
        ...firstIdentity,
        version: "1.0.0",
        entryPoint
    };
    const firstDirectory = join(root, "versions", first.id);
    await mkdir(join(firstDirectory, "Discord Phoenix.app", "Contents", "MacOS"), { recursive: true });
    await writeFile(join(firstDirectory, entryPoint), "one");
    await writeInstallationManifest(firstDirectory, first);
    await saveState(root, {
        schemaVersion: 1,
        channel: "development",
        platform: "osx",
        arch: "arm64",
        current: first,
        previous: null,
        pending: null,
        patchOptions: { experiments: true },
        rejectedIdentityIds: []
    });
    await runUpdate({
        root,
        platform: "osx",
        arch: "arm64",
        getPackage: async () => ({
            hostVersion: [1, 0, 0],
            version: "1.0.0",
            url: new URL("https://development.dl2.discordapp.net/"),
            sha256: first.packageSha256,
            size: 1,
            filename: "phoenix.zip"
        }),
        stage: async () => {
            throw new Error("No update expected");
        }
    });

    const compressed = brotliCompressSync("two");
    const result = await runUpdate({
        root,
        platform: "osx",
        arch: "arm64",
        getPackage: async () => ({
            hostVersion: [1, 0, 1],
            version: "1.0.1",
            url: new URL("https://development.dl2.discordapp.net/"),
            sha256: createHash("sha256").update(compressed).digest("hex"),
            size: compressed.length,
            filename: "phoenix.zip"
        }),
        downloadPackage: async () => ({
            body: new Blob([compressed]).stream(),
            sha256: createHash("sha256").update(compressed).digest("hex"),
            size: compressed.length,
            filename: "phoenix.zip"
        }),
        stage: async ({ directory }) => {
            await mkdir(join(directory, "Discord Phoenix.app", "Contents", "MacOS"), { recursive: true });
            await writeFile(join(directory, entryPoint), "two");
            return entryPoint;
        }
    });
    assert.equal(result.status, "updated");
    const current = await getLaunchableInstallation(root);
    assert.equal(await readFile(launchablePath(root, current.record), "utf8"), "two");
    assert.equal(launchablePath(root, current.record), join(root, "active", entryPoint));

    await rollbackUpdate(root);
    assert.equal(await readFile(activeMacInstallationPath(root, first), "utf8"), "one");

    await rm(join(root, "active"), { recursive: true });
    const recovered = await getLaunchableInstallation(root);
    assert.equal(await readFile(launchablePath(root, recovered.record), "utf8"), "one");
});
