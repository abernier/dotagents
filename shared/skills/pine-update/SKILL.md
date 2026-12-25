---
name: pine-update
description: Check and update Pine across Macs and Android devices on Tailscale. Use when asked to check installed Pine versions across devices or update Pine on Macs and phones to the latest or a specific release.
argument-hint: "[status | vX.Y.Z] [--only <devices>]"
---

# Pine update

`pine-update`, in this skill's `bin/`, discovers every macOS and Android device on
the Tailscale tailnet (`tailscale status --json`), compares its installed Pine
version against a GitHub release of `pmndre/pine`, downloads each needed asset
once, and updates remote Macs (over SSH) and Android phones (over `adb-tailnet`).

## Workflow

1. **Check versions (read-only):**
   ```sh
   pine-update status
   ```
   Pass `--version <tag>` to compare against a specific release, or `--only <a,b>`
   to target specific devices by Tailscale short name.

2. **Update Mac hosts first, Android clients second:**
   ```sh
   pine-update [vX.Y.Z] [--only <a,b>] [--force] [--dry-run]
   ```
   - `pine-update` skips the local Mac by default so running inside an active Pine
     session never kills the running daemon or app mid-turn.
   - **Hosts-first guard**: `pine-update` refuses to update Android devices while
     any reachable Mac host with Pine installed is still older than the target
     release (including the skipped local Mac, or a remote Mac whose update
     failed). Newer mobile clients can fail against older Mac hosts when
     protocol/SSH commands change.
   - Pass `--allow-older-hosts` only when the user explicitly asks to update an
     Android phone ahead of an older Mac host.

3. **Local Mac update (never run `--include-self` from inside Pine):**
   - If the local Mac is outdated and you are running inside Pine, do **not** pass
     `--include-self`. Update remote Macs first, then tell the user to update
     the local Mac via Pine's in-app updater or run in their own terminal:
     ```bash
     pine-update --include-self
     ```
     (which updates the local Mac first, then any remaining remote Macs and
     Android devices in one pass; or `--include-self --only <local-host>` for
     the local Mac alone).
   - If the macOS Dock keeps showing an old icon after an update, suggest purging
     the Dock icon cache in their terminal (`rm -rf /var/folders/*/*/*/com.apple.dock.iconcache && killall Dock`).

## Edge cases

- **Android signature mismatch** (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`, e.g. dev
  build -> release APK): `pine-update` refuses to auto-uninstall because
  uninstalling wipes app data. Ask the user before re-running with
  `--reinstall-android --only <phone>`.
- **Android unreachable / `offline` / `unauthorized`**: follow the
  `android-device` skill (`adb pair` over wireless debugging, Wi-Fi check).
- **Remote Mac SSH unreachable**: confirm Tailscale is connected on the remote
  Mac and SSH (`Remote Login`) is enabled.

Report a concise summary table (device, previous -> new version, status).
