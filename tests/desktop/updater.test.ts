import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { brotliCompressSync } from "node:zlib";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import { acquireInstallationLease, acquireUpdateLock } from "../../src/desktop/process-lease.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    saveState,
    type UpdateRecord
} from "../../src/desktop/update-state.ts";
import {
    currentPatcherVersion,
    getLaunchableInstallation,
    prepareLaunch,
    rollbackUpdate,
    runUpdate,
    type UpdaterOptions
} from "../../src/desktop/updater.ts";

function identityFor(version: number[], packageSha256: string) {
    return createUpdateIdentity({
        channel: "development",
        platform: "linux",
        arch: "x64",
        hostVersion: version,
        packageSha256,
        patcherVersion: currentPatcherVersion,
        patchOptions: { experiments: true }
    });
}

async function install(root: string, version: number[], body: string, packageHash?: string) {
    const identity = identityFor(version, packageHash ?? createHash("sha256").update(body).digest("hex"));
    const id = createInstallationId(identity);
    const directory = join(root, "versions", id);
    await mkdir(join(directory, "bin"), { recursive: true });
    await writeFile(join(directory, "bin", "app"), body);
    const record: UpdateRecord = {
        id,
        ...identity,
        version: version.join("."),
        entryPoint: "bin/app"
    };
    await writeInstallationManifest(directory, record);
    await saveState(root, {
        schemaVersion: 1,
        channel: "development",
        platform: "linux",
        arch: "x64",
        current: record,
        previous: null,
        pending: null,
        patchOptions: { experiments: true },
        rejectedIdentityIds: []
    });
    return record;
}

function candidate(version: number[]) {
    const compressed = brotliCompressSync(`package-${version.join(".")}`);
    return {
        hostVersion: version,
        version: version.join("."),
        url: new URL(
            `https://development.dl2.discordapp.net/distro/phoenix/development/linux/x64/${version.join(".")}/full.distro`
        ),
        sha256: createHash("sha256").update(compressed).digest("hex"),
        size: compressed.length,
        filename: `phoenix-${version.join(".")}.zip`,
        compressed
    };
}

function optionsFor(root: string, pkg: ReturnType<typeof candidate>): UpdaterOptions {
    return {
        root,
        platform: "linux",
        arch: "x64",
        getPackage: async () => ({
            hostVersion: pkg.hostVersion,
            version: pkg.version,
            url: pkg.url,
            sha256: pkg.sha256,
            size: pkg.size,
            filename: pkg.filename
        }),
        downloadPackage: async () => ({
            body: new Blob([pkg.compressed]).stream(),
            sha256: pkg.sha256,
            size: pkg.size,
            filename: pkg.filename
        }),
        stage: async ({ directory }) => {
            await mkdir(join(directory, "bin"), { recursive: true });
            await writeFile(join(directory, "bin", "app"), `patched-${pkg.version}`);
            return "bin/app";
        }
    };
}

function temporaryRoot(t: { after: (callback: () => Promise<void>) => void }) {
    const root = join(tmpdir(), `phoenix-updater-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}

describe("desktop updater", () => {
    it("keeps a verified current installation without downloading", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        let downloaded = false;
        const pkg = candidate(current.hostVersion);
        pkg.sha256 = current.packageSha256;
        const options = optionsFor(root, pkg);
        options.downloadPackage = async () => {
            downloaded = true;
            throw new Error("unexpected download");
        };
        const result = await runUpdate(options);
        assert.equal(result.status, "current");
        assert.equal(downloaded, false);
    });

    it("stages and activates a newer verified identity", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        const result = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(result.status, "updated");
        assert.equal(result.state.current?.version, "1.0.1");
        assert.equal(result.state.previous?.version, "1.0.0");
        const launch = await getLaunchableInstallation(root);
        assert.equal(await readFile(join(root, "versions", launch.record.id, "bin", "app"), "utf8"), "patched-1.0.1");
    });

    it("falls back when offline", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        const options = optionsFor(root, candidate([1, 0, 1]));
        options.getPackage = async () => {
            throw new Error("offline");
        };
        const result = await runUpdate(options);
        assert.equal(result.status, "fallback");
        assert.equal(result.state.current?.version, "1.0.0");
    });

    it("does not activate a bad package hash", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        const pkg = candidate([1, 0, 1]);
        const options = optionsFor(root, pkg);
        options.downloadPackage = async () => ({
            body: new Blob([pkg.compressed]).stream(),
            sha256: "0".repeat(64),
            size: pkg.size,
            filename: pkg.filename
        });
        const result = await runUpdate(options);
        assert.equal(result.status, "fallback");
        assert.equal(result.state.current?.version, "1.0.0");
    });

    it("keeps an update pending until the active app lease is released", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        const lease = await acquireInstallationLease(root, current.id);
        const first = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(first.status, "pending");
        assert.equal(first.state.current?.id, current.id);
        assert.equal(first.state.pending?.version, "1.0.1");
        await lease.release();
        const second = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(second.status, "updated");
        assert.equal(second.state.current?.version, "1.0.1");
    });

    it("holds the selected installation lease before activation can proceed", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        const launch = await prepareLaunch(root);
        const first = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(first.status, "pending");
        await launch.lock?.release();
        await launch.lease.release();
        const second = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(second.status, "updated");
    });

    it("pins a manually rejected identity after rollback", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        const rolledBack = await rollbackUpdate(root);
        assert.equal(rolledBack.current?.version, "1.0.0");
        const result = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(result.status, "rejected");
        assert.equal(result.state.current?.version, "1.0.0");
    });

    it("rolls back when the full installation tree is modified", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        const state = await getLaunchableInstallation(root);
        await writeFile(join(root, "versions", state.record.id, "bin", "app"), "stock-updater");
        const recovered = await getLaunchableInstallation(root);
        assert.equal(recovered.record.id, current.id);
    });

    it("treats the same version with a different package hash as a distinct update", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        const pkg = candidate(current.hostVersion);
        pkg.compressed = brotliCompressSync("replacement-package");
        pkg.size = pkg.compressed.length;
        pkg.sha256 = createHash("sha256").update(pkg.compressed).digest("hex");
        const result = await runUpdate(optionsFor(root, pkg));
        assert.equal(result.status, "updated");
        assert.notEqual(result.state.current?.id, current.id);
    });

    it("clears a corrupt pending installation and continues updating", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        const lease = await acquireInstallationLease(root, current.id);
        const pending = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        const pendingId = pending.state.pending?.id;
        assert.ok(pendingId);
        await lease.release();
        await rm(join(root, "versions", pendingId, "install.json"));
        const result = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(result.status, "updated");
        assert.equal(result.state.current?.version, "1.0.1");
    });

    it("repairs a current installation whose manifest is missing", async t => {
        const root = temporaryRoot(t);
        const pkg = candidate([1, 0, 0]);
        const current = await install(root, [1, 0, 0], "one", pkg.sha256);
        await rm(join(root, "versions", current.id, "install.json"));
        const result = await runUpdate(optionsFor(root, pkg));
        assert.equal(result.status, "updated");
        assert.equal(result.state.current?.id, current.id);
        assert.equal(await readFile(join(root, "versions", current.id, "bin", "app"), "utf8"), "patched-1.0.0");
    });

    it("does not activate a pending installation during --check", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        const lease = await acquireInstallationLease(root, current.id);
        await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        await lease.release();
        const result = await runUpdate({ ...optionsFor(root, candidate([1, 0, 1])), checkOnly: true });
        assert.equal(result.status, "available");
        assert.equal(result.state.pending?.version, "1.0.1");
        assert.equal(result.state.current?.id, current.id);
    });

    it("launches the known-good version without waiting for a busy updater", async t => {
        const root = temporaryRoot(t);
        const current = await install(root, [1, 0, 0], "one");
        const lock = await acquireUpdateLock(root);
        const prepared = await prepareLaunch(root);
        assert.equal(prepared.record.id, current.id);
        assert.equal(prepared.lock, null);
        await prepared.lease.release();
        await lock.release();
    });

    it("does not stage while another updater owns the lock", async t => {
        const root = temporaryRoot(t);
        await install(root, [1, 0, 0], "one");
        const lock = await acquireUpdateLock(root);
        const result = await runUpdate(optionsFor(root, candidate([1, 0, 1])));
        assert.equal(result.status, "pending");
        await lock.release();
    });
});
