# Nightly packaging smoke

## Sub-features

- Each night the `dev` head is built into an unsigned package on macOS arm64,
  macOS x64 and Windows x64 with no secrets.
- Each package starts until its sidecar and renderer report ready, then quits
  normally and leaves no process behind.
- It publishes nothing and gates nothing.

## How to get to it (user POV)

Open the `Nightly packaging smoke` runs. Each platform is one job named
`Package and start (<platform>)`. Locally, run
`pnpm --dir apps/desktop package:local` and then
`pnpm --dir apps/desktop check:packaged-startup` on the same machine.

## Driving it with GitHub

Dispatch the workflow on `dev` with `sha` set to the commit and `platform` set
to one platform, then read that job's result. A job failure names the failing
build step or the startup or quit condition, followed by the app output.

## Gotchas

Every job adds one check run to the commit the run is attached to. Probe one
platform at a time.
