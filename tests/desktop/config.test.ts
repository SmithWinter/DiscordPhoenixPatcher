import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

import { environmentUpdaterConfig, loadUpdaterConfig, saveUpdaterConfig } from "../../src/desktop/config.ts";

it("persists publisher and signing configuration across launcher processes", async t => {
    const root = join(tmpdir(), `phoenix-config-${process.pid}-${Date.now()}`);
    t.after(() => rm(root, { recursive: true, force: true }));
    const oldTeam = process.env.PHOENIX_DISCORD_TEAM_ID;
    process.env.PHOENIX_DISCORD_TEAM_ID = "TEAM-ID";
    t.after(() => {
        if (oldTeam === undefined) {
            delete process.env.PHOENIX_DISCORD_TEAM_ID;
        } else {
            process.env.PHOENIX_DISCORD_TEAM_ID = oldTeam;
        }
    });

    await saveUpdaterConfig(root, environmentUpdaterConfig());
    delete process.env.PHOENIX_DISCORD_TEAM_ID;
    assert.equal((await loadUpdaterConfig(root)).discordTeamId, "TEAM-ID");
});
