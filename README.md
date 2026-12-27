# [Discord Phoenix Patcher](https://discord-phoenix-patcher.vendicated.workers.dev/)

A tool to get a working Discord Phoenix build for both desktop and Android platforms.

It downloads Phoenix from Discord's server, then applies a patch to remove the account access gate.

## Website

You can use the live instance at https://discord-phoenix-patcher.vendicated.workers.dev/

Or run it yourself with

```sh
pnpm dev
```

## Run the patcher locally

1. Install [Node.js](https://nodejs.org/en/download) 26 or newer.
2. Download the [source code](https://github.com/Vendicated/DiscordPhoenixPatcher/archive/refs/heads/main.zip) and extract it.
3. Open a terminal in the extracted folder.

### Building for Desktop

Run the following command. Once done, it will print the folder containing the built app. Move this to a place you can remember, but keep all files together! Open the app by running the appropriate executable for your platform.

```sh
node scripts/patchDesktop.ts
```

The desktop patcher disables Phoenix's local build expiry timer. Managed builds also include a launcher that checks Discord's official Phoenix Development manifest and installs compatible updates automatically.

It also enables Experiments in Settings by default. Uncheck the option on the website or pass `--no-experiments` in the CLI to skip it. Legacy app-only builds (`--no-updater`) continue with warnings for optional patch failures; updater-managed builds require the access-gate and expiry patches to succeed.

| Platform | Executable inside the output directory |
| -------- | -------------------------------------- |
| Linux    | `DiscordDevelopment`                   |
| macOS    | `Discord Development.app`              |
| Windows  | `DiscordDevelopment.exe`               |

For update-enabled builds, open the `Discord Phoenix` launcher in the output root instead of running the versioned executable directly. The executable names above apply to legacy `--no-updater` output.

To patch an already downloaded `full.distro` instead of downloading it again (works offline), use `--no-updater` for legacy output, or provide `--version` for a managed build:

```sh
node scripts/patchDesktop.ts --input full.distro --sha256 sha256-... --output discord-phoenix --no-updater
```

### Automatic desktop updates

The default CLI directory and ZIP builds include a self-contained `Discord Phoenix` launcher (`Discord Phoenix.exe` on Windows). No Node installation is needed after building. Building the launcher requires Node 26 with ESM SEA support; if a Homebrew/host build disables SEA, `scripts/buildUpdater.ts` downloads the matching official Node runtime and verifies it against Node's published SHA-256 metadata. The launcher:

1. Checks only Discord's official Phoenix Development channel.
2. Verifies the original Discord publisher before modifying the package where the OS supports it.
3. Applies the access-gate, expiry, Experiments, and Phoenix branding changes.
4. Signs the patched app with your configured certificate, then activates it after verification.
5. Keeps the current and previous working versions. Failed updates leave the current version usable.

For an existing patched app, import it explicitly instead of moving system directories automatically:

```sh
node scripts/updateDesktop.ts --import "/path/to/existing/app" --import-version 2.0.102043 --trust-existing
```

`--trust-existing` is only for an already patched build that you trust. Without it, import applies the strict native patches itself and rejects unsupported input.

Useful commands:

```sh
node scripts/updateDesktop.ts --check       # Check only; do not download or launch
node scripts/updateDesktop.ts --no-launch   # Update without launching
node scripts/updateDesktop.ts --rollback    # Restore and pin the previous version
```

Managed installations use `~/Applications/Discord Phoenix` on macOS, `%LOCALAPPDATA%\\DiscordPhoenix` on Windows, and `${XDG_DATA_HOME:-~/.local/share}/discord-phoenix` on Linux. A packaged SEA launcher uses the folder containing the launcher, so the whole managed folder can be moved. The Node CLI uses these per-user roots by default. Publisher IDs and signing identities are stored in `updater.json` beside the launcher so later launches do not depend on terminal environment variables. macOS launches through a stable `active/Discord Phoenix.app` path while retaining immutable versions for recovery. Logs are stored in `updater.log` and rotated at 1 MB. Close the app before rollback or activation of a pending update.

Publisher verification and signing configuration:

- macOS: set `PHOENIX_DISCORD_TEAM_ID` to Discord's trusted Apple Team ID. `PHOENIX_CODESIGN_IDENTITY` selects the certificate used after patching; the default `-` is ad-hoc signing for local, non-quarantined builds.
- Windows: set `PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT` to Discord's trusted Authenticode thumbprint. Set `PHOENIX_SIGNTOOL_CERTIFICATE_NAME` to sign patched output with a certificate from the user's certificate store.
- Linux: the loose directory format has no separate publisher signature. Updates rely on Discord HTTPS, the manifest hash, strict archive validation, and full-file integrity checks.

Windows ARM64 is manual-only until its native SEA release gate passes. Every other updater-enabled target must pass the native workflow in `.github/workflows/updater.yml`. Browser-generated ZIP downloads are app-only and do not include automatic updates; use a CLI managed build for that feature.

### Enabling Experiments

You can also just enable experiments without patching the gate. This is useful if you already have Phoenix access and just want to enable Experiments.

```sh
node scripts/patchExperimentSettings.ts ./DiscordPhoenix.AppImage ./output
```

### Building for Android

Discord 361.4 and 361.5 route Rich Presence requests to Phoenix’s built-in RPC service. The patcher no longer copies your session token into the legacy cache. If an older build [signed you out on restart](https://github.com/Vendicated/DiscordPhoenixPatcher/issues/72), update and sign in again.

Run the following command. Adjust the architecture, density, package name, and output file as needed.

```sh
node scripts/patchAndroid.ts --architecture arm64_v8a --density xxhdpi --language en --package com.discord.phoenix --output phoenix.apk
```

### Automatic GitHub Releases & Obtainium

The workflow in `.github/workflows/release.yml` checks Discord's official Phoenix channels daily (and supports manual `workflow_dispatch` with an optional `force` input):

- Android builds are published under `android-<version>` using the repository secret `ANDROID_SIGNING_KEY` (the JSON contents of `cli-signing-key.json`) so updates keep the same signature and install over existing builds.
- Desktop builds are published under `desktop-<version>` across macOS, Linux, and Windows. Windows x64 uses the updater when `PHOENIX_DISCORD_CERTIFICATE_THUMBPRINT` is configured; otherwise it falls back to a manual `--no-updater` package. Windows ARM64 is always manual-only.
- On Android, add `https://github.com/SmithWinter/DiscordPhoenixPatcher` in **Obtainium** and filter releases/assets for `Discord-Phoenix-android-.*\.apk` to receive update notifications and install updates in place.
