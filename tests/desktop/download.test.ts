import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getDesktopPackage } from "../../src/desktop/download.ts";

const validManifest = {
    full: {
        host_version: [2, 0, 102043],
        package_sha256: "a".repeat(64),
        package_size: 1234,
        url: "https://development.dl2.discordapp.net/distro/phoenix/development/osx/arm64/2.0.102043/full.distro"
    }
};

describe("Discord desktop manifest", () => {
    it("returns structured version and verified package metadata", async t => {
        const original = globalThis.fetch;
        t.after(() => {
            globalThis.fetch = original;
        });
        globalThis.fetch = async () => new Response(JSON.stringify(validManifest));

        const result = await getDesktopPackage("osx", "arm64");
        assert.equal(result.version, "2.0.102043");
        assert.deepEqual(result.hostVersion, [2, 0, 102043]);
        assert.equal(result.size, 1234);
        assert.equal(result.sha256, "a".repeat(64));
    });

    it("rejects an oversized manifest before reading unbounded data", async t => {
        const original = globalThis.fetch;
        t.after(() => {
            globalThis.fetch = original;
        });
        globalThis.fetch = async () =>
            new Response("x".repeat(65 * 1024), { headers: { "Content-Length": String(65 * 1024) } });

        await assert.rejects(getDesktopPackage("osx", "arm64"), /manifest is too large/);
    });

    it("rejects an unexpected package origin", async t => {
        const original = globalThis.fetch;
        t.after(() => {
            globalThis.fetch = original;
        });
        const manifest = structuredClone(validManifest);
        manifest.full.url = "https://example.com/full.distro";
        globalThis.fetch = async () => new Response(JSON.stringify(manifest));

        await assert.rejects(getDesktopPackage("osx", "arm64"), /Unexpected desktop package URL/);
    });
});
