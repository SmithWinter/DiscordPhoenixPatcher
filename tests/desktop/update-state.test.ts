import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    loadState,
    managedRoot,
    saveState,
    type UpdateIdentity,
    type UpdateRecord,
    type UpdateState,
    validateUpdateState
} from "../../src/desktop/update-state.ts";

function temporaryDirectory(t: { after: (callback: () => Promise<void>) => void }, name: string) {
    const directory = join(
        tmpdir(),
        `phoenix-state-${name}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

function makeIdentity(overrides: Partial<UpdateIdentity> = {}): UpdateIdentity {
    return createUpdateIdentity({
        channel: "development",
        platform: "linux",
        arch: "x64",
        hostVersion: [1, 0, 0],
        packageSha256: "a".repeat(64),
        patcherVersion: "1.0.0",
        patchOptions: { experiments: false },
        ...overrides
    });
}

function makeRecord(overrides: Partial<UpdateIdentity> = {}): UpdateRecord {
    const identity = makeIdentity(overrides);
    return {
        id: createInstallationId(identity),
        ...identity,
        version: identity.hostVersion.join("."),
        entryPoint: "bin/app"
    };
}

function makeState(current: UpdateRecord | null, overrides: Partial<UpdateState> = {}): UpdateState {
    return {
        schemaVersion: 1,
        generation: 0,
        channel: "development",
        platform: "linux",
        arch: "x64",
        current,
        previous: null,
        pending: null,
        patchOptions: { experiments: false },
        rejectedIdentityIds: [],
        ...overrides
    };
}

async function writeInstallation(root: string, record: UpdateRecord, contents = record.id) {
    const directory = join(root, "versions", record.id);
    await mkdir(join(directory, "bin"), { recursive: true });
    await writeFile(join(directory, "bin", "app"), contents);
    await writeInstallationManifest(directory, record);
    return directory;
}

describe("update identities", () => {
    it("hashes a canonical identity independently of input property order", () => {
        const identity = makeIdentity();
        const reordered: UpdateIdentity = {
            patchOptions: { experiments: false },
            patcherVersion: "1.0.0",
            packageSha256: "a".repeat(64),
            hostVersion: [1, 0, 0],
            arch: "x64",
            platform: "linux",
            channel: "development"
        };
        assert.match(createInstallationId(identity), /^[a-f0-9]{64}$/);
        assert.equal(createInstallationId(identity), createInstallationId(reordered));
        assert.deepEqual(createUpdateIdentity(identity), reordered);
    });

    it("gives every package, patch, target, and upstream identity a distinct installation ID", () => {
        const identities = [
            makeIdentity(),
            makeIdentity({ platform: "win" }),
            makeIdentity({ arch: "arm64" }),
            makeIdentity({ hostVersion: [1, 0, 1] }),
            makeIdentity({ packageSha256: "b".repeat(64) }),
            makeIdentity({ patcherVersion: "1.0.1" }),
            makeIdentity({ patchOptions: { experiments: true } })
        ];
        const ids = identities.map(createInstallationId);
        assert.equal(new Set(ids).size, identities.length);
        assert.notEqual(ids[0], ids[4], "the same upstream version with a new package hash must not collide");
        assert.notEqual(ids[0], ids[6], "different patch options must not collide");
    });

    it("rejects malformed identity fields", () => {
        const valid = makeIdentity();
        const invalid: unknown[] = [
            { ...valid, hostVersion: [] },
            { ...valid, hostVersion: [1, -1] },
            { ...valid, packageSha256: "A".repeat(64) },
            { ...valid, patcherVersion: "" },
            { ...valid, platform: "darwin" },
            { ...valid, arch: "ia32" },
            { ...valid, patchOptions: { experiments: "yes" } }
        ];
        for (const identity of invalid) {
            assert.throws(() => createInstallationId(identity as UpdateIdentity), /Invalid update identity/);
        }
    });
});

describe("updater state persistence", () => {
    it("round-trips current, previous, pending, preferences, and rejected identities durably", async t => {
        const root = temporaryDirectory(t, "round-trip");
        const current = makeRecord({ hostVersion: [2, 0, 0] });
        const previous = makeRecord();
        const pending = makeRecord({ hostVersion: [3, 0, 0], packageSha256: "c".repeat(64) });
        const rejected = createInstallationId(makeIdentity({ packageSha256: "d".repeat(64) }));
        const state = makeState(current, {
            previous,
            pending,
            patchOptions: { experiments: true },
            rejectedIdentityIds: [rejected]
        });

        const saved = await saveState(root, state);
        assert.equal(saved.generation, 1);
        assert.deepEqual(await loadState(root), saved);
        const primary = JSON.parse(await readFile(join(root, "current.json"), "utf8"));
        const backup = JSON.parse(await readFile(join(root, "current.previous.json"), "utf8"));
        assert.deepEqual(primary, saved);
        assert.deepEqual(backup, saved);
    });

    it("uses the redundant state when the primary is corrupt", async t => {
        const root = temporaryDirectory(t, "backup");
        const state = makeState(makeRecord(), {
            rejectedIdentityIds: [createInstallationId(makeIdentity({ packageSha256: "b".repeat(64) }))]
        });
        const saved = await saveState(root, state);
        await writeFile(join(root, "current.json"), "not json");
        assert.deepEqual(await loadState(root), saved);
    });

    it("returns null only when neither state file exists and there is nothing to recover", async t => {
        const root = temporaryDirectory(t, "empty");
        assert.equal(await loadState(root), null);
    });

    it("rejects invalid state without writing a pointer", async t => {
        const root = temporaryDirectory(t, "invalid-save");
        const state = makeState(makeRecord());
        await assert.rejects(
            saveState(root, { ...state, schemaVersion: 2 } as unknown as UpdateState),
            /Invalid updater state/
        );
        await assert.rejects(readFile(join(root, "current.json"), "utf8"), /ENOENT/);
    });
});

describe("offline state recovery", () => {
    it("selects the newest generation when a crash leaves stale primary state", async t => {
        const root = temporaryDirectory(t, "generation");
        const oldState = makeState(makeRecord({ hostVersion: [1, 0, 0] }));
        const oldSaved = await saveState(root, oldState);
        const newSaved = await saveState(root, {
            ...makeState(makeRecord({ hostVersion: [2, 0, 0] })),
            generation: oldSaved.generation
        });
        await writeFile(join(root, "current.json"), JSON.stringify(oldSaved));
        assert.equal((await loadState(root))?.generation, newSaved.generation);
        assert.equal((await loadState(root))?.current?.version, "2.0.0");
    });

    it("merges a rejection written before the generationed pointers", async t => {
        const root = temporaryDirectory(t, "rejected-before-pointer");
        const current = makeRecord({ hostVersion: [2, 0, 0] });
        const previous = makeRecord({ hostVersion: [1, 0, 0] });
        await saveState(root, makeState(current, { previous }));
        await writeFile(join(root, "rejected.json"), JSON.stringify([current.id]));

        const recovered = await loadState(root);
        assert.equal(recovered?.current?.id, previous.id);
        assert.deepEqual(recovered?.rejectedIdentityIds, [current.id]);
    });

    it("preserves rejected identities when recovering without valid pointers", async t => {
        const root = temporaryDirectory(t, "recover-rejected");
        const older = makeRecord({ hostVersion: [1, 0, 0] });
        const rejected = makeRecord({ hostVersion: [2, 0, 0], packageSha256: "b".repeat(64) });
        await writeInstallation(root, older, "older");
        await writeInstallation(root, rejected, "rejected");
        await saveState(root, makeState(rejected, { rejectedIdentityIds: [rejected.id] }));
        await writeFile(join(root, "current.json"), "bad");
        await writeFile(join(root, "current.previous.json"), "bad");

        const recovered = await loadState(root);
        assert.equal(recovered?.current?.id, older.id);
        assert.deepEqual(recovered?.rejectedIdentityIds, [rejected.id]);
    });

    it("reconstructs deterministic current and previous records from verified manifests", async t => {
        const root = temporaryDirectory(t, "recover");
        const older = makeRecord({ hostVersion: [1, 0, 0] });
        const latest = makeRecord({
            hostVersion: [2, 0, 0],
            packageSha256: "b".repeat(64),
            patchOptions: { experiments: true }
        });
        const broken = makeRecord({ hostVersion: [3, 0, 0], packageSha256: "c".repeat(64) });
        await writeInstallation(root, older, "older");
        await writeInstallation(root, latest, "latest");
        const brokenDirectory = await writeInstallation(root, broken, "broken");
        await writeFile(join(brokenDirectory, "bin", "app"), "modified");
        await writeFile(join(root, "versions", "orphan"), "not an installation");
        await writeFile(join(root, "current.json"), "{");
        await writeFile(join(root, "current.previous.json"), "null");

        const expected = makeState(latest, { previous: older, patchOptions: { experiments: true } });
        assert.deepEqual(await loadState(root), expected);
        assert.deepEqual(await loadState(root), expected, "recovery must not depend on directory enumeration order");
    });

    it("breaks upstream-version ties by installation ID", async t => {
        const root = temporaryDirectory(t, "recover-tie");
        const first = makeRecord({ packageSha256: "a".repeat(64) });
        const second = makeRecord({ packageSha256: "b".repeat(64) });
        await writeInstallation(root, first, "first");
        await writeInstallation(root, second, "second");
        await writeFile(join(root, "current.json"), "bad");
        await writeFile(join(root, "current.previous.json"), "bad");

        const ordered = [first, second].sort((left, right) => left.id.localeCompare(right.id));
        const state = await loadState(root);
        assert.equal(state?.current?.id, ordered[0].id);
        assert.equal(state?.previous?.id, ordered[1].id);
        assert.equal(state?.pending, null);
    });

    it("ignores manifests whose directory does not match their immutable identity", async t => {
        const root = temporaryDirectory(t, "recover-wrong-directory");
        const record = makeRecord();
        const directory = await writeInstallation(root, record);
        await mkdir(join(root, "versions", "wrong"), { recursive: true });
        await writeFile(
            join(root, "versions", "wrong", "install.json"),
            await readFile(join(directory, "install.json"))
        );
        await writeFile(join(root, "versions", "wrong", "app"), "unverified");
        await rm(directory, { recursive: true });
        await writeFile(join(root, "current.json"), "bad");
        await writeFile(join(root, "current.previous.json"), "bad");
        await assert.rejects(loadState(root), /Could not recover updater state/);
    });

    it("fails clearly when corrupt pointers have no verified installation fallback", async t => {
        const root = temporaryDirectory(t, "recover-none");
        await mkdir(root, { recursive: true });
        await writeFile(join(root, "current.json"), "bad");
        await writeFile(join(root, "current.previous.json"), "bad");
        await assert.rejects(loadState(root), /Could not recover updater state/);
    });
});

describe("updater state validation", () => {
    it("rejects malformed schemas, targets, records, and rejected identity IDs", () => {
        const current = makeRecord();
        const valid = makeState(current);
        const invalid: unknown[] = [
            { ...valid, schemaVersion: 2 },
            { ...valid, channel: "stable" },
            { ...valid, platform: "darwin" },
            { ...valid, arch: "ia32" },
            { ...valid, patchOptions: { experiments: "false" } },
            { ...valid, current: { ...current, id: "0".repeat(64) } },
            { ...valid, current: { ...current, hostVersion: [] } },
            { ...valid, current: { ...current, version: "9.9.9" } },
            { ...valid, current: { ...current, entryPoint: "../app" } },
            { ...valid, current: { ...current, platform: "win" } },
            { ...valid, rejectedIdentityIds: ["not-a-sha256"] },
            { ...valid, rejectedIdentityIds: [current.id, current.id] }
        ];
        for (const state of invalid) {
            assert.throws(() => validateUpdateState(state), /updater state|update identity/i);
        }
    });

    it("preserves rejected IDs while cloning mutable state arrays", () => {
        const rejected = createInstallationId(makeIdentity({ packageSha256: "e".repeat(64) }));
        const state = makeState(makeRecord(), { rejectedIdentityIds: [rejected] });
        const validated = validateUpdateState(state);
        assert.deepEqual(validated.rejectedIdentityIds, [rejected]);
        assert.notEqual(validated.rejectedIdentityIds, state.rejectedIdentityIds);
        assert.notEqual(validated.current?.hostVersion, state.current?.hostVersion);
    });
});

describe("managed installation roots", () => {
    it("uses the platform-specific per-user locations", t => {
        const oldXdg = process.env.XDG_DATA_HOME;
        const oldLocal = process.env.LOCALAPPDATA;
        t.after(() => {
            if (oldXdg === undefined) delete process.env.XDG_DATA_HOME;
            else process.env.XDG_DATA_HOME = oldXdg;
            if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
            else process.env.LOCALAPPDATA = oldLocal;
        });

        process.env.XDG_DATA_HOME = join(tmpdir(), "xdg-data");
        process.env.LOCALAPPDATA = join(tmpdir(), "local-app-data");
        assert.equal(managedRoot("linux"), join(process.env.XDG_DATA_HOME, "discord-phoenix"));
        assert.equal(managedRoot("win"), join(process.env.LOCALAPPDATA, "DiscordPhoenix"));
        assert.equal(managedRoot("osx"), join(homedir(), "Applications", "Discord Phoenix"));
    });
});
