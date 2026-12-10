# Electron E2E suite

## Sub-features

- Every merge to `dev` runs the Electron end-to-end suite on standard
  GitHub-hosted runners: Linux shards, plus macOS groups for specs whose lane
  is `macos-gpu`. A running suite is never cancelled; a newer push replaces
  only the run still waiting.
- The nightly run skips a commit that already passed the suite.
- Each spec's first line declares its lane. Manual, live-provider and
  informational specs stay out of the suite, and so does every spec listed in
  `e2e/electron/quarantine.json` with its owner, reason and date.
- The suite is informational. No branch requires it.

## How to get to it (user POV)

Open the `Electron E2E suite` runs for `dev` in the Actions tab. The
`Electron E2E suite result` job summary lists passed, failed, flaky and skipped
tests and names each failing spec. The `electron-e2e-report` artifact holds the
merged HTML report and `results.json`.

## Driving it with GitHub and the roster

Dispatch the workflow with a `spec` input to run one spec, including a manual or
quarantined one, on the platform its lane names. Run
`DNAFORGE_E2E_PLATFORM=linux DNAFORGE_E2E_SUITE=1 pnpm exec playwright test --config e2e/electron/playwright.config.ts --list`
to see exactly which tests a Linux shard would load. A spec that fails to load
makes the whole listing report zero tests.

Run `node --test scripts/ci/electron-e2e-roster.test.mjs` for lane and
quarantine controls. These do not show that the suite passed; read the actual
run.

## Gotchas

A quarantine entry is for a spec that fails on `dev`. Fix the cause and remove
the entry; do not delete the spec. Read a failure from its retained shard
artifact (`electron-e2e-Linux-N` or `electron-e2e-macOS-N`), which holds the
trace and the sidecar log.
