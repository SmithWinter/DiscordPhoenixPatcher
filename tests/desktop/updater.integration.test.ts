import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { brotliCompressSync } from "node:zlib";

import { writeInstallationManifest } from "../../src/desktop/install.ts";
import {
    createInstallationId,
    createUpdateIdentity,
    saveState,
    type UpdateRecord
} from "../../src/desktop/update-state.ts";
import { runUpdate, type UpdaterOptions } from "../../src/desktop/updater.ts";

async function server() {
    const instance = createServer();
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") {
        throw new Error("Missing test server address.");
    }
    return { instance, origin: `http://127.0.0.1:${address.port}` };
}

function close(instance: Server) {
    return new Promise<void>((resolve, reject) => instance.close(error => (error ? reject(error) : resolve())));
}

describe("updater HTTP integration", () => {
    it("updates from a local manifest and package server", async t => {
        const root = join(tmpdir(), `phoenix-http-${process.pid}-${Date.now()}`);
        t.after(() => rm(root, { recursive: true, force: true }));
        const currentIdentity = createUpdateIdentity({
            channel: "development",
            platform: "linux",
            arch: "x64",
            hostVersion: [1, 0, 0],
            packageSha256: "a".repeat(64),
            patcherVersion: "1.0.0",
            patchOptions: { experiments: true }
        });
        const current: UpdateRecord = {
            id: createInstallationId(currentIdentity),
            ...currentIdentity,
            version: "1.0.0",
            entryPoint: "bin/app"
        };
        const currentDirectory = join(root, "versions", current.id);
        await mkdir(join(currentDirectory, "bin"), { recursive: true });
        await writeFile(join(currentDirectory, "bin", "app"), "current");
        await writeInstallationManifest(currentDirectory, current);
        await saveState(root, {
            schemaVersion: 1,
            channel: "development",
            platform: "linux",
            arch: "x64",
            current,
            previous: null,
            pending: null,
            patchOptions: { experiments: true },
            rejectedIdentityIds: []
        });

        const compressed = brotliCompressSync("new-package");
        const sha256 = createHash("sha256").update(compressed).digest("hex");
        const { instance, origin } = await server();
        t.after(() => close(instance));
        instance.on("request", (request, response) => {
            if (request.url === "/manifest") {
                response.end(JSON.stringify({ hostVersion: [1, 0, 1] }));
            } else if (request.url === "/package") {
                response.end(compressed);
            } else {
                response.writeHead(404).end();
            }
        });

        const options: UpdaterOptions = {
            root,
            platform: "linux",
            arch: "x64",
            getPackage: async () => {
                await fetch(`${origin}/manifest`);
                return {
                    hostVersion: [1, 0, 1],
                    version: "1.0.1",
                    url: new URL(
                        "https://development.dl2.discordapp.net/distro/phoenix/development/linux/x64/1.0.1/full.distro"
                    ),
                    sha256,
                    size: compressed.length,
                    filename: "phoenix.zip"
                };
            },
            downloadPackage: async () => ({
                body: (await fetch(`${origin}/package`)).body!,
                sha256,
                size: compressed.length,
                filename: "phoenix.zip"
            }),
            stage: async ({ directory }) => {
                await mkdir(join(directory, "bin"), { recursive: true });
                await writeFile(join(directory, "bin", "app"), "updated");
                return "bin/app";
            }
        };
        const result = await runUpdate(options);
        assert.equal(result.status, "updated");
        assert.equal(result.state.current?.version, "1.0.1");
    });
});
