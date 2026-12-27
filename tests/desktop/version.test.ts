import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compareHostVersions, parseHostVersion } from "../../src/desktop/version.ts";

describe("desktop versions", () => {
    it("parses and compares numeric components", () => {
        assert.deepEqual(parseHostVersion("2.0.102043"), [2, 0, 102043]);
        assert.equal(compareHostVersions([2, 0, 100000], [2, 0, 99999]), 1);
        assert.equal(compareHostVersions([2, 0], [2, 0, 0]), 0);
        assert.equal(compareHostVersions([2, 0, 1], [2, 0, 2]), -1);
    });

    it("rejects malformed or unsafe versions", () => {
        assert.throws(() => parseHostVersion("2.0-beta"), /Invalid desktop version/);
        assert.throws(() => parseHostVersion(""), /Invalid desktop version/);
        assert.throws(() => compareHostVersions([], [1]), /Invalid desktop version/);
    });
});
