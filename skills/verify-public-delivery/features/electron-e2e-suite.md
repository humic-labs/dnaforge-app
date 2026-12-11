# Electron E2E suite

## Sub-features

- Every merge to `dev` runs the Electron end-to-end suite on standard
  GitHub-hosted runners: Linux shards, plus macOS groups for specs whose lane is
  `macos-gpu`. A running suite is never cancelled; a newer push replaces only
  the push run still waiting. The scheduled nightly waits in its own queue, so a
  push never replaces it.
- The nightly run skips a commit whose earlier nightly already ran the hosted
  references and passed. When the commit only passed the suite on push, the
  nightly runs just the hosted references.
- Every pull request into `staging` or `prod` runs the whole suite. A pull
  request into `dev` runs it only when it changes `e2e/`, the workflow or its
  `scripts/ci/electron-e2e-*` helpers; otherwise only the plan job runs.
- The `Electron E2E` job is the suite's single result. It fails when the plan
  fails, so it never reports a skip in place of a result.
- Nightly, on a dispatch without a `spec`, and on every pull request into
  `staging` or `prod`, the `Hosted references` jobs install each production
  hosted reference listed in `scripts/ci/electron-e2e-hosted-reference.cjs` into
  an empty cache from the public hosted origin. Each one opens with its full
  genome length, finds a known annotation (an HBB peptide for GRCh38), and then
  reopens and finds it again with the origin unreachable, keeping the same
  published generation. GRCh38 has a shard to itself; the others run four to a
  shard. A shard fails unless every selected reference ran once and passed, so a
  reference that skipped cannot pass. A pull request into `dev` runs these jobs
  only when it changes the hosted-reference spec or its helper.
- A hosted reference in that helper's `QUARANTINE`, with its owner, reason and
  date, stays out of the default plan. Each hosted shard's job summary lists it
  as quarantined and not run, never as passed. Naming it in the `references`
  dispatch input still runs it.
- Each spec's first line declares its lane. Manual, live-provider and
  informational specs stay out of the suite, and so does every spec listed in
  `e2e/electron/quarantine.json` with its owner, reason and date.

## How to get to it (user POV)

Open the `Electron E2E suite` runs for `dev` in the Actions tab, or the checks
of a promotion pull request. The `Electron E2E` job summary lists passed,
failed, flaky and skipped tests and names each failing spec. The
`electron-e2e-report` artifact holds the merged HTML report and `results.json`.

## Driving it with GitHub and the roster

Dispatch the workflow with a `spec` input to run one spec, including a manual or
quarantined one, on the platform its lane names. Run
`DNAFORGE_E2E_PLATFORM=linux DNAFORGE_E2E_SUITE=1 pnpm exec playwright test --config e2e/electron/playwright.config.ts --list`
to see exactly which tests a Linux shard would load. A spec that fails to load
makes the whole listing report zero tests.

Dispatch with `spec` set to `e2e/electron/hosted-reference-install.e2e.ts` to
run only the hosted-reference shards, and add `references` to choose which, for
example
`gh workflow run electron-e2e.yml --ref dev -f spec=e2e/electron/hosted-reference-install.e2e.ts -f references=nibenKlab`.
Run
`node --test scripts/ci/electron-e2e-roster.test.mjs scripts/ci/electron-e2e-hosted-reference.test.mjs`
for the lane, quarantine and hosted-reference shard controls. These do not show
that the suite passed; read the actual run.

## Gotchas

A quarantine entry is for a spec or hosted reference that fails on `dev`. Fix
the cause and remove the entry; do not delete the spec or the reference. Read a
failure from its retained shard artifact (`electron-e2e-Linux-N`,
`electron-e2e-macOS-N` or `electron-e2e-hosted-N`), which holds the trace and
the sidecar log. A hosted shard downloads from the production hosted origin, so
an outage there fails it.
