import { link, rename } from "node:fs/promises";

import { checkOutput } from "../../src/desktop/install.ts";

export { checkOutput };

export async function publishFile(staging: string, destination: string, force: boolean) {
    await checkOutput(destination, force);
    if (force) {
        await rename(staging, destination);
    } else {
        await link(staging, destination);
    }
}
