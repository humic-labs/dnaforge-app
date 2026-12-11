# Tiny native update proof

## Sub-features

- Each changed night a tiny Electron app replaces an installed version 1.0.0
  with 1.0.1 through the real platform installer. Squirrel.Mac runs it on macOS
  arm64 (`macos-latest`) and x64 (`macos-15-intel`), and one-click per-user NSIS
  runs it on Windows x64 (`windows-latest`). No secrets are used.
- The tiny app bundles the shipping `startup-update-downloader`, `boot-log` and
  `update-status` modules from `apps/desktop/src/main`, and the Windows
  installer compiles the shipping `installer.nsh`. The proof needs no product
  build.
- 1.0.0 first fails to start, relaunches through boot recovery and downloads the
  update. The first update authority refuses the connection, so the download
  comes through the fallback. On macOS the native update-status window must
  appear before the install starts. On Windows the predecessor's uninstaller is
  replaced with a failing program, and the update must remove the old
  installation anyway.
- macOS signs both versions with a self-signed identity created for the run.
  That identity lives in a temporary keychain and is trusted only for code
  signing. The proof deletes the keychain, with the private key, when it ends.
  This exercises Squirrel.Mac's signature check without the release certificate.
- A Linux job first drives real Chromium transport failures (refused, reset,
  HTTP 503, unresolvable host) through the production updater fallback.
- Before packaging, each macOS lane builds the shipping AppKit update-status
  helper and runs `apps/desktop/scripts/__tests__/update-status-native.test.mjs`
  against it. The window must appear without the system icon service or the
  bundled icon, and it must stay below ordinary windows in background mode. It
  stays open through stale boot evidence, a stopped or still-starting analysis
  service, a renderer reload and a renderer crash. After 90 seconds it reports a
  stalled relaunch and becomes dismissible. It closes only when the new
  version's current renderer and service are both ready.
- Before packaging, the Windows lane parses both Windows update scripts in
  `apps/desktop/scripts` and runs the update outage policy tests in
  `scripts/release/update-acceptance-outage.test.mjs`.
- A night whose `dev` head already passed this proof runs nothing.
- Pull requests into `dev` that change the proof's own files (the workflow,
  fixture, driver, signing helper, receipt checks and network probe), the
  update-status helper and its packaging, the Windows update scripts or the
  outage policy run every lane.

## How to get to it (user POV)

Open the `Tiny native update proof` runs. Each platform is one job named
`<lane> N-1 -> N native replacement`, and its receipt, timings and updater log
are the artifact `tiny-native-updater-<lane>-<sha>-<attempt>`. When the macOS
update-status suite fails, its window receipts and logs are the artifact
`update-status-native-<lane>-<sha>-<attempt>`.

## Driving it with GitHub

Dispatch the workflow on `dev`. `lane` selects one platform; `all` runs every
lane. A pass means the receipt validated an ordered launch, failed start,
recovery, fallback, download, status window (macOS), install, and relaunch as
1.0.1, all within five minutes. A failure prints the step that broke and the
updater log.

## Gotchas

The macOS proof refuses to run outside a GitHub-hosted runner. It needs
passwordless `sudo` to trust its certificate and must never prompt on a person's
Mac. Signing uses no timestamp authority, because Apple's server does not
reliably timestamp self-signed signatures. The certificate's code-signing trust
record stays on the runner until the machine is discarded. Removing admin trust
needs an interactive authorization that the runner denies even to root. Deleting
the keychain destroys the only copy of the private key. Every signing command
has a one-minute time limit, so a prompt fails the job instead of hanging it.
Release signing, notarization and the customer update feed are covered by the
[desktop release build](desktop-release.md), not here.
