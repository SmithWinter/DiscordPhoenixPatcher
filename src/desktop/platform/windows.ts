import { rm } from "node:fs/promises";
import { join } from "node:path";

import { desktopExecutablePaths } from "../archive.ts";
import { runProcess } from "./process.ts";

async function findWindowsExecutable(directory: string) {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(directory, { withFileTypes: true });
    const names = new Set(desktopExecutablePaths.win);
    const found = entries.filter(entry => entry.isFile() && names.has(entry.name));
    if (found.length !== 1) {
        throw new Error("Expected exactly one Windows desktop executable.");
    }
    return join(directory, found[0].name);
}

export async function verifyWindowsPublisher(
    directory: string,
    expectedThumbprint = process.env.PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT
) {
    if (!expectedThumbprint) {
        throw new Error(
            "Set PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT to the trusted Discord Authenticode thumbprint before updating."
        );
    }
    const executable = await findWindowsExecutable(directory);
    const script = `
        $signature = Get-AuthenticodeSignature -LiteralPath $args[0];
        [Console]::Out.Write($signature.Status.ToString() + "\n" + $signature.SignerCertificate.Thumbprint);
    `;
    const { stdout } = await runProcess("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
        executable
    ]);
    const [status, thumbprint] = stdout.trim().split(/\r?\n/);
    if (status !== "Valid" || thumbprint?.toUpperCase() !== expectedThumbprint.toUpperCase()) {
        throw new Error("The original Windows executable is not signed by the trusted Discord certificate.");
    }
}

export async function signWindowsInstallation(
    directory: string,
    certificateName = process.env.PHOENIX_SIGNTOOL_CERTIFICATE_NAME
) {
    if (!certificateName) {
        return;
    }
    const executable = await findWindowsExecutable(directory);
    await runProcess("signtool", ["sign", "/fd", "SHA256", "/s", "My", "/n", certificateName, "/a", executable]);
}

export async function disableWindowsStockUpdater(directory: string) {
    await Promise.all([
        rm(join(directory, "Update.exe"), { force: true }),
        rm(join(directory, "app-update.yml"), { force: true }),
        rm(join(directory, "delta_manifest.json"), { force: true })
    ]);
}
