# Desktop release build

## Sub-features

- Pushing a `vX.Y.Z` or `vX.Y.Z-rc.N` tag on a commit in `dev`, `prod` or a
  `release/*` branch builds the macOS arm64, macOS x64 and Windows x64
  installers on standard GitHub-hosted runners. A tag on any other commit is
  refused before anything is built.
- Each tagged build runs in the `desktop-signing` environment, which accepts
  only `v*` tags and holds the signing secrets; pull requests and branch runs
  never reach it. Only repository admins can create `v*` tags.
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
- After the build, `Prepare the release plan` checks every file against its
  `SHA256SUMS` and writes the plan. `approve` then waits in
  `desktop-production`. No job that writes a feed, the update mirror or a GitHub
  Release starts before `approve` succeeds.
- A `vX.Y.Z` tag publishes beta, then switches Stable to a canary feed that only
  the installed-update journeys on macOS arm64, macOS x64 and Windows accept.
  After those pass it restores Stable, publishes Stable, checks production
  installs, finalizes the mirror and creates the GitHub Release. If Stable or
  the production check fails, the previous Stable feed is restored.
- A `vX.Y.Z-rc.N` tag is a dry run. Every write goes under
  `dryrun/<version>/run-<id>-<attempt>/` in the candidates bucket, which starts
  as a copy of the current customer feeds. Mirror changes are only recorded, the
  installed-update journeys are skipped, and the verdict says so. A dry run
  never receives customer-bucket or mirror credentials.
- The canary rollout ID is derived inside each job and is never written to a
  plan, artifact or log.

## How to get to it (user POV)

Open the `Desktop release` runs. The `Select the release` summary names the
version, the commit and every workflow or release-script change since the
previous release tag. A tagged run shows `Review deployments` once, when
`approve` waits for the production reviewer.

## Driving it with GitHub

A pull request touching `.github/workflows/desktop-release.yml`,
`scripts/release/**` or the macOS signing libraries runs the unsigned build.
Pushing a `v*` tag runs the signed build. `v*` tags cannot be moved or deleted,
so use `vX.Y.Z-rc.N` for a trial build.

## Gotchas

A release asks for one approval. Tag pushes are limited to repository admins,
`desktop-signing` and `desktop-publish` accept only `v*` tags and have no
reviewer, and only `approve` waits in `desktop-production`. Every job that
writes a feed, the mirror or a GitHub Release uses `desktop-publish` (the
`&publisher` anchor on `beta`) and runs after `approve`.
A customer release requires PostHog proof that its exact build ran
before beta, Stable and finalize; a dry run only warns.

Release builds restore no caches, so every helper, tool and the sidecar are
compiled from the tagged commit. The macOS jobs take two to four hours and the
Windows job about three.
