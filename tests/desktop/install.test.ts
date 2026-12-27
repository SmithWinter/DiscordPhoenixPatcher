import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { brotliCompressSync } from "node:zlib";

import {
    prepareDesktopPackage,
    readInstallationManifest,
    verifyInstallation,
    writeInstallationManifest
} from "../../src/desktop/install.ts";

const metadata = {
    id: "test-installation",
    channel: "development" as const,
    platform: "linux" as const,
    arch: "x64" as const,
    hostVersion: [1, 0, 0],
    version: "1.0.0",
    packageSha256: "a".repeat(64),
    patcherVersion: "1.0.0",
    patchOptions: { experiments: true },
    entryPoint: "bin/app"
};

function temporaryDirectory(t: { after: (callback: () => Promise<void>) => void }, name: string) {
    const directory = join(
        tmpdir(),
        `phoenix-${name}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

describe("desktop package preparation", () => {
    it("verifies compressed bytes and writes the decompressed TAR", async t => {
        const directory = temporaryDirectory(t, "install");
        const expected = new TextEncoder().encode("tar-content");
        const compressed = brotliCompressSync(expected);
        const sha256 = createHash("sha256").update(compressed).digest("hex");
        const result = await prepareDesktopPackage(
            { body: new Blob([compressed]).stream(), size: compressed.length, sha256 },
            directory
        );
        assert.equal(await readFile(result.tarPath, "utf8"), "tar-content");
    });

    it("rejects a hash mismatch", async t => {
        const directory = temporaryDirectory(t, "install-bad");
        const compressed = brotliCompressSync("tar-content");
        await assert.rejects(
            prepareDesktopPackage(
                { body: new Blob([compressed]).stream(), size: compressed.length, sha256: "0".repeat(64) },
                directory
            ),
            /SHA-256/
        );
    });

    it("rejects a truncated body even when decompression ends", async t => {
        const directory = temporaryDirectory(t, "install-short");
        const compressed = brotliCompressSync("tar-content");
        await assert.rejects(
            prepareDesktopPackage({ body: new Blob([compressed]).stream(), size: compressed.length + 1 }, directory)
        );
    });
});

describe("installation integrity", () => {
    it("writes and verifies a full-file manifest", async t => {
        const directory = temporaryDirectory(t, "manifest");
        await mkdir(join(directory, "bin"), { recursive: true });
        await writeFile(join(directory, "bin", "app"), "patched");
        const written = await writeInstallationManifest(directory, metadata);
        assert.equal(written.files[0].path, "bin/app");
        assert.equal((await readInstallationManifest(directory)).id, metadata.id);
        await verifyInstallation(directory);

        await writeFile(join(directory, "bin", "app"), "changed");
        await assert.rejects(verifyInstallation(directory), /integrity verification/);
    });

    it("rejects permission changes on POSIX installations", async t => {
        const directory = temporaryDirectory(t, "manifest-mode");
        await mkdir(join(directory, "bin"), { recursive: true });
        await writeFile(join(directory, "bin", "app"), "patched", { mode: 0o755 });
        await writeInstallationManifest(directory, metadata);
        await chmod(join(directory, "bin", "app"), 0o600);
        if (process.platform !== "win32") {
            await assert.rejects(verifyInstallation(directory), /integrity verification/);
        }
    });

    it("rejects unexpected files", async t => {
        const directory = temporaryDirectory(t, "manifest-extra");
        await mkdir(join(directory, "bin"), { recursive: true });
        await writeFile(join(directory, "bin", "app"), "patched");
        await writeInstallationManifest(directory, metadata);
        await writeFile(join(directory, "extra"), "unexpected");
        await assert.rejects(verifyInstallation(directory), /missing or unexpected files/);
    });
});
