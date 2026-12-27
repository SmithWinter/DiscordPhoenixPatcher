import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
    acquireInstallationLease,
    acquireUpdateLock,
    listActiveInstallationIds,
    UpdateBusyError
} from "../../src/desktop/process-lease.ts";

function temporaryDirectory(t: { after: (callback: () => Promise<void>) => void }) {
    const directory = join(
        tmpdir(),
        `phoenix-lease-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

async function stoppedProcessPid() {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await once(child, "exit");
    assert.ok(child.pid !== undefined);
    return child.pid;
}

describe("process leases", () => {
    it("allows only one updater while permitting installation leases", async t => {
        const root = temporaryDirectory(t);
        const lock = await acquireUpdateLock(root);
        t.after(() => lock.release());

        await assert.rejects(acquireUpdateLock(root), UpdateBusyError);
        const lease = await acquireInstallationLease(root, "version-a");
        assert.deepEqual(await listActiveInstallationIds(root), ["version-a"]);
        assert.equal(JSON.parse(await readFile(join(root, "updater.lock"), "utf8")).pid, process.pid);

        await lease.release();
        assert.deepEqual(await listActiveInstallationIds(root), []);
    });

    it("supports concurrent independent leases for one or more installations", async t => {
        const root = temporaryDirectory(t);
        const leases = await Promise.all([
            acquireInstallationLease(root, "version-a"),
            acquireInstallationLease(root, "version-a"),
            acquireInstallationLease(root, "version-b")
        ]);
        t.after(() => Promise.all(leases.map(lease => lease.release())).then(() => {}));

        assert.deepEqual(await listActiveInstallationIds(root), ["version-a", "version-b"]);
        assert.equal((await readdir(join(root, "leases"))).length, 3);
        await leases[0].release();
        assert.deepEqual(await listActiveInstallationIds(root), ["version-a", "version-b"]);
    });

    it("recovers a stale updater lock", async t => {
        const root = temporaryDirectory(t);
        await mkdir(root, { recursive: true });
        const pid = await stoppedProcessPid();
        await writeFile(join(root, "updater.lock"), JSON.stringify({ pid }));

        const lock = await acquireUpdateLock(root);
        assert.equal(JSON.parse(await readFile(join(root, "updater.lock"), "utf8")).pid, process.pid);
        await lock.release();
        await assert.rejects(readFile(join(root, "updater.lock"), "utf8"), { code: "ENOENT" });
    });

    it("allows only one winner when concurrent callers reclaim a stale lock", async t => {
        const root = temporaryDirectory(t);
        await mkdir(root, { recursive: true });
        const pid = await stoppedProcessPid();
        await writeFile(join(root, "updater.lock"), JSON.stringify({ pid, token: "stale" }));

        const results = await Promise.allSettled([acquireUpdateLock(root), acquireUpdateLock(root)]);
        const winners = results.filter(result => result.status === "fulfilled");
        assert.equal(winners.length, 1);
        assert.equal(results.filter(result => result.status === "rejected").length, 1);
        await winners[0].value.release();
    });

    it("removes stale installation leases while retaining active ones", async t => {
        const root = temporaryDirectory(t);
        const active = await acquireInstallationLease(root, "active");
        const pid = await stoppedProcessPid();
        const stalePath = join(root, "leases", "stale.json");
        await writeFile(stalePath, JSON.stringify({ pid, installationId: "stale" }));

        assert.deepEqual(await listActiveInstallationIds(root), ["active"]);
        await assert.rejects(readFile(stalePath, "utf8"), { code: "ENOENT" });
        await active.release();
    });

    it("releases only the owned file and makes release idempotent", async t => {
        const root = temporaryDirectory(t);
        const lock = await acquireUpdateLock(root);
        const path = join(root, "updater.lock");
        await lock.release();
        await lock.release();

        const next = await acquireUpdateLock(root);
        await writeFile(path, JSON.stringify({ pid: process.pid, token: "different-owner" }));
        await next.release();
        assert.equal(JSON.parse(await readFile(path, "utf8")).token, "different-owner");
    });
});
