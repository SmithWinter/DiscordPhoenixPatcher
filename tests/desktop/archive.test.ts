import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { desktopFiles } from "../../src/desktop/archive.ts";
import type { Bytes } from "../../src/shared/binary.ts";

function entry(name: string, body = ""): Bytes[] {
    const header = new Uint8Array(512);
    const content = new TextEncoder().encode(body);
    header.set(new TextEncoder().encode(name));
    header.set(new TextEncoder().encode("0000777"), 100);
    header.set(new TextEncoder().encode(content.length.toString(8).padStart(11, "0")), 124);
    header.fill(32, 148, 156);
    header[156] = 0;
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.set(new TextEncoder().encode(checksum.toString(8).padStart(6, "0") + "\0 "), 148);
    const padding = new Uint8Array((512 - (content.length % 512)) % 512);
    return [header, content, padding];
}

function archive(entries: Bytes[]) {
    return new Blob([...entries, new Uint8Array(1024)]);
}

describe("desktop archive validation", () => {
    it("accepts a canonical Windows executable when patching is disabled", async () => {
        const input = archive(entry("files/DiscordDevelopment.exe", "executable"));
        const names: string[] = [];
        for await (const file of desktopFiles(input, "win", "x64", { patch: false })) {
            names.push(file.name);
            for await (const _ of file.file) {
                // Consume the file.
            }
        }
        assert.deepEqual(names, ["DiscordDevelopment.exe"]);
    });

    it("rejects case-insensitive collisions before publication", async () => {
        const input = archive([...entry("files/A.txt"), ...entry("files/a.txt")]);
        await assert.rejects(async () => {
            for await (const _ of desktopFiles(input, "win", "x64")) {
                // Consume entries.
            }
        }, /Invalid or duplicate desktop file/);
    });

    it("rejects Windows reserved device names", async () => {
        const input = archive(entry("files/CON"));
        await assert.rejects(async () => {
            for await (const _ of desktopFiles(input, "win", "x64")) {
                // Consume entries.
            }
        }, /Windows reserved file path/);
    });

    it("enforces the file count budget", async () => {
        const input = archive(entry("files/a.txt", "a"));
        await assert.rejects(async () => {
            for await (const _ of desktopFiles(input, "linux", "x64", { limits: { maxFiles: 0 } })) {
                // Consume entries.
            }
        }, /exceeds the configured extraction limits/);
    });
});
