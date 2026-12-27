import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeJsonAtomic } from "./install.ts";

export interface UpdaterConfig {
    discordTeamId?: string;
    discordCertificateThumbprint?: string;
    codesignIdentity?: string;
    signtoolCertificateName?: string;
}

export function environmentUpdaterConfig(): UpdaterConfig {
    return {
        discordTeamId: process.env.PHOENIX_DISCORD_TEAM_ID || undefined,
        discordCertificateThumbprint: process.env.PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT || undefined,
        codesignIdentity: process.env.PHOENIX_CODESIGN_IDENTITY || undefined,
        signtoolCertificateName: process.env.PHOENIX_SIGNTOOL_CERTIFICATE_NAME || undefined
    };
}

export async function saveUpdaterConfig(root: string, config: UpdaterConfig) {
    const normalized = Object.fromEntries(
        Object.entries(config).filter(([, value]) => typeof value === "string" && value.length > 0)
    ) as UpdaterConfig;
    await mkdir(root, { recursive: true });
    await writeJsonAtomic(join(root, "updater.json"), normalized);
    return normalized;
}

export async function loadUpdaterConfig(root: string): Promise<UpdaterConfig> {
    try {
        const value = JSON.parse(await readFile(join(root, "updater.json"), "utf8")) as Record<string, unknown>;
        return Object.fromEntries(
            Object.entries(value).filter(
                ([key, value]) =>
                    [
                        "discordTeamId",
                        "discordCertificateThumbprint",
                        "codesignIdentity",
                        "signtoolCertificateName"
                    ].includes(key) &&
                    typeof value === "string" &&
                    value.length > 0
            )
        ) as UpdaterConfig;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return environmentUpdaterConfig();
        }
        throw new Error("Invalid updater configuration.", { cause: error });
    }
}
