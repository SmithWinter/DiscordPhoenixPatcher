import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { it } from "node:test";

import { waitForProcessTree } from "../../src/desktop/platform/process.ts";

it("waits for surviving helpers in the child process group", { skip: process.platform === "win32" }, async () => {
    const child = spawn(
        process.execPath,
        [
            "-e",
            `const { spawn } = require("node:child_process");
             spawn(process.execPath, ["-e", "setTimeout(() => {}, 500)"], { stdio: "ignore" });
             setTimeout(() => process.exit(0), 50);`
        ],
        { detached: true, stdio: "ignore" }
    );
    const started = Date.now();
    await once(child, "exit");
    assert.ok(child.pid !== undefined);
    await waitForProcessTree(child.pid);
    assert.ok(Date.now() - started >= 350, "the helper must still be running when the main process exits");
});
