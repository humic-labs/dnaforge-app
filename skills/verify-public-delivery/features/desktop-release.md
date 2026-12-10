# Desktop release build

## Sub-features

- Pushing a `vX.Y.Z` or `vX.Y.Z-rc.N` tag on a commit in `dev`, `prod` or a
  `release/*` branch builds the macOS arm64, macOS x64 and Windows x64
  installers on standard GitHub-hosted runners. A tag on any other commit is
  refused before anything is built.
- Each tagged build waits in the `desktop-signing` environment for its required
  reviewer. That environment accepts only `v*` tags and holds the signing
  secrets; pull requests and branch runs never reach it.
- The tag's version is stamped into the app. The macOS app is signed with the
  Developer ID identity from a temporary keychain and notarized. Its disk image
  and update ZIP are built from that exact app, and the disk image is notarized
  and stapled. Gatekeeper reports both as notarized. The Windows installer is
  signed through Azure Trusted Signing, and its Authenticode signature is
  checked.
- Each platform's files, `latest*.yml` and `SHA256SUMS-*` are kept as run
  artifacts, get a build provenance attestation, and are copied to the
  candidates bucket under `desktop/<version>/run-<id>-<attempt>/<platform>/`.
  Nothing is published to a download location or update feed.
- A pull request that changes the workflow or its scripts runs the same build up
  to packaging, without secrets or signing.

## How to get to it (user POV)

Open the `Desktop release` runs. The `Select the release` summary names the
version, the commit and every workflow or release-script change since the
previous release tag. A tagged run shows `Review deployments` until the signing
reviewer approves it.

## Driving it with GitHub

A pull request touching `.github/workflows/desktop-release.yml`,
`scripts/release/**` or the macOS signing libraries runs the unsigned build.
Pushing a `v*` tag runs the signed build. `v*` tags cannot be moved or deleted,
so use `vX.Y.Z-rc.N` for a trial build.

## Gotchas

Release builds restore no caches, so every helper, tool and the sidecar are
compiled from the tagged commit. The macOS jobs take two to four hours and the
Windows job about three.
