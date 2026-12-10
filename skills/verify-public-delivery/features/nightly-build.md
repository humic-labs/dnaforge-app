# Nightly desktop build

## Sub-features

- Each night the `dev` head is built into an unsigned installer on macOS arm64,
  macOS x64 and Windows x64 on standard GitHub-hosted runners, with no secrets.
- A night whose `dev` head equals the commit of the last successful nightly
  builds nothing.
- Pull requests that change the workflow or its scripts build on all three
  platforms, except Dependabot pull requests: an action update is built by the
  next nightly after it merges.
- Each package is verified, and its installer is installed even when the
  verification fails, so one night reports both kinds of failure. Installing
  means: the macOS disk image is mounted and the app copied out of it, and the
  Windows setup program runs silently into a temporary folder. The installed app
  starts until its sidecar and renderer report ready, then quits normally and
  leaves no process behind.
- The installers are kept as run artifacts for three days. Nothing is published
  to an update feed and nothing is gated on the result.
- The desktop unit suite and the Rust and Python tests are not repeated here;
  `ci.yml` runs them on every `dev` push.

## How to get to it (user POV)

Open the `Nightly desktop build` runs. Each platform is one job named
`Build, install and start (<platform>)`, and its installer is the artifact
`nightly-installer-<platform>`. Locally, run
`node apps/desktop/scripts/package-unsigned.mjs` (add `--installer` for a macOS
disk image) and then `pnpm --dir apps/desktop check:packaged-startup` on the
same machine.

## Driving it with GitHub

Dispatch the workflow on `dev`; set `force` to build a commit the last
successful nightly already built. A job failure names the failing build,
verification, install, startup or quit step, followed by the app output.

## Gotchas

The macOS arm64 job compiles the Python sidecar with one Nuitka job to stay
within the runner's memory and takes about two hours.
