import assert from "node:assert/strict";
import { it } from "node:test";

import { assertUpdaterTarget, supportsUpdater } from "../../src/desktop/support.ts";

it("keeps Windows ARM64 manual-only until its native release gate passes", () => {
    assert.equal(supportsUpdater("win", "arm64"), false);
    assert.throws(() => assertUpdaterTarget("win", "arm64"), /manual --no-updater build/);
});

it("has explicit updater support for every other target", () => {
    assert.equal(supportsUpdater("osx", "arm64"), true);
    assert.equal(supportsUpdater("osx", "x64"), true);
    assert.equal(supportsUpdater("win", "x64"), true);
    assert.equal(supportsUpdater("linux", "x64"), true);
    assert.equal(supportsUpdater("linux", "arm64"), true);
});
