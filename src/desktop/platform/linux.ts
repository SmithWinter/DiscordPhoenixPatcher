import { rm } from "node:fs/promises";
import { join } from "node:path";

export async function verifyLinuxPublisher() {
    // Discord's loose Linux directory format has no separate publisher signature to verify.
}

export async function signLinuxInstallation() {
    // Loose Linux installations do not have an OS-level bundle signature.
}

export async function disableLinuxStockUpdater(directory: string) {
    await Promise.all([
        rm(join(directory, "app-update.yml"), { force: true }),
        rm(join(directory, "delta_manifest.json"), { force: true })
    ]);
}
