# Electron end-to-end tests

These specs drive the built desktop app through Playwright's Electron support.
CI runs them in the `Electron E2E suite` workflow after every merge to `dev` and
nightly. The suite is informational; no branch requires it.

## Run a spec

```sh
pnpm install
uv sync --frozen --extra genome --directory apps/api
pnpm --dir apps/desktop run build:e2e
bash scripts/ci/electron-e2e-run.sh 1/1 e2e/electron/<name>.e2e.ts
```

The run script starts the Python sidecar the specs share on port 8099 and stops
it afterwards. On Linux it also starts a virtual display and a private keyring.

## Lanes

The first line of each spec names where it runs:

```ts
// @electron-lane linux
// @electron-lane macos-gpu
// @electron-lane manual: <reason>
// @electron-lane live-provider: <reason>
// @electron-lane informational
```

Linux shards run `linux` specs and macOS groups run `macos-gpu` specs. The
other lanes stay out of the suite but run when named on the command line.
`scripts/ci/electron-e2e-roster.cjs` reads the lanes and sizes the shards.

## Quarantine

`quarantine.json` lists specs that fail on `dev`, each with an owner, a reason
and the date it was added. The suite skips them. Fix the cause and remove the
entry; do not delete the spec.

## New specs

Many specs here came from an older suite and predate the
[test rules](../../CONTRIBUTING.md#tests). New and changed specs follow those
rules, including the reason a full-app test is needed.
