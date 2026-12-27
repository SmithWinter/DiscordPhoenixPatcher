import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { buildUpdater, type BuildUpdaterOptions } from "../../scripts/buildUpdater.ts";

function crossOptions(overrides: Partial<BuildUpdaterOptions> = {}): BuildUpdaterOptions {
    const platform = process.platform === "linux" ? "win" : "linux";
    return {
        platform,
        architecture: process.arch === "arm64" ? "arm64" : "x64",
        output: join(tmpdir(), platform === "win" ? "unused-phoenix-launcher.exe" : "unused-phoenix-launcher"),
        nodeBinary: "/unused/node",
        nodeSha256: "0".repeat(64),
        nodeVersion: process.version,
        ...overrides
    };
}

describe("SEA updater build inputs", () => {
    it("requires a supported target", async () => {
        await assert.rejects(
            buildUpdater({
                platform: "freebsd",
                architecture: "x64",
                output: "launcher"
            } as unknown as BuildUpdaterOptions),
            /--platform linux\|osx\|win/
        );
        await assert.rejects(
            buildUpdater({
                platform: "linux",
                architecture: "ia32",
                output: "launcher"
            } as unknown as BuildUpdaterOptions),
            /--architecture x64\|arm64/
        );
    });

    it("requires all verified Node inputs for cross builds", async () => {
        await assert.rejects(buildUpdater(crossOptions({ nodeBinary: undefined })), /Cross builds require/);
        await assert.rejects(buildUpdater(crossOptions({ nodeSha256: undefined })), /Cross builds require/);
        await assert.rejects(buildUpdater(crossOptions({ nodeVersion: undefined })), /Cross builds require/);
    });

    it("requires the target Node version to exactly match the build runtime", async () => {
        await assert.rejects(buildUpdater(crossOptions({ nodeVersion: "v0.0.0" })), /must exactly match/);
    });

    it("rejects malformed and mismatched Node digests before building", async t => {
        await assert.rejects(buildUpdater(crossOptions({ nodeSha256: "not-a-hash" })), /64-character hexadecimal/);

        const directory = await mkdtemp(join(tmpdir(), "phoenix-sea-input-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        const nodeBinary = join(directory, "node");
        await writeFile(nodeBinary, "not a node binary");
        await assert.rejects(buildUpdater(crossOptions({ nodeBinary })), /SHA-256 mismatch/);
    });
});
