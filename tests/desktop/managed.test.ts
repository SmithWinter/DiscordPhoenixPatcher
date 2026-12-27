import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { managedDesktopZip, writeManagedDesktop } from "../../src/desktop/managed.ts";
import { loadState } from "../../src/desktop/update-state.ts";
import { readZip, unpack } from "../../src/shared/zip.ts";

function fixture(t: { after: (callback: () => Promise<void>) => void }) {
    const directory = join(
        tmpdir(),
        `phoenix-managed-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

const packageInfo = {
    hostVersion: [1, 0, 0],
    version: "1.0.0",
    url: new URL("https://development.dl2.discordapp.net/distro/phoenix/development/linux/x64/1.0.0/full.distro"),
    sha256: "a".repeat(64),
    size: 1,
    filename: "phoenix.zip"
};

describe("managed desktop output", () => {
    it("publishes a launcher, immutable app, state, and manifest", async t => {
        const directory = fixture(t);
        const launcher = join(directory, "launcher");
        await mkdir(directory, { recursive: true });
        await writeFile(launcher, "launcher");
        const destination = join(directory, "output");
        const record = await writeManagedDesktop({
            tar: new Blob(),
            destination,
            force: false,
            launcher,
            platform: "linux",
            arch: "x64",
            package: packageInfo,
            experiments: true,
            patcherVersion: "1.0.0",
            stage: async ({ directory }) => {
                await mkdir(join(directory, "bin"), { recursive: true });
                await writeFile(join(directory, "bin", "app"), "patched");
                return "bin/app";
            }
        });
        assert.equal(await readFile(join(destination, "Discord Phoenix"), "utf8"), "launcher");
        assert.equal(await readFile(join(destination, "versions", record.id, "bin", "app"), "utf8"), "patched");
        assert.equal((await loadState(destination))?.current?.id, record.id);
    });

    it("packages the managed directory into a readable ZIP", async t => {
        const directory = fixture(t);
        const launcher = join(directory, "launcher");
        await mkdir(directory, { recursive: true });
        await writeFile(launcher, "launcher");
        const destination = join(directory, "output");
        await writeManagedDesktop({
            tar: new Blob(),
            destination,
            force: false,
            launcher,
            platform: "linux",
            arch: "x64",
            package: packageInfo,
            experiments: true,
            patcherVersion: "1.0.0",
            stage: async ({ directory }) => {
                await mkdir(join(directory, "bin"), { recursive: true });
                await writeFile(join(directory, "bin", "app"), "patched");
                return "bin/app";
            }
        });
        const zip = managedDesktopZip(destination);
        const entries = await readZip(await zip);
        const launcherEntry = entries.find(entry => entry.name === "Discord Phoenix");
        assert.ok(launcherEntry);
        assert.equal(new TextDecoder().decode(await unpack(launcherEntry)), "launcher");
        assert.ok(entries.some(entry => entry.name === "current.json"));
    });
});
