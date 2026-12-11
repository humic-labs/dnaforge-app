# Candidate qualification

## Sub-features

- The desktop verdict accounts for every independently discovered test file
  exactly once across the declared shards.
- Every report identifies the candidate commit and tree, trusted control
  revision, workflow run and attempt.
- Failed collection, missing reports, empty selections, missing shards and
  unexpected skips cannot produce a passing verdict.
- Every unit shard receives the desktop output built from the same candidate
  in the same workflow run. Bundle tests fail when that output is absent.
- Existing unit-test skips have an explicit per-file allowance. They remain
  reported as skipped and do not count as native acceptance.
- Native qualification requires the complete selected journey roster. Missing,
  duplicate, failed, skipped, cancelled or stale journeys cannot qualify the
  candidate.
- `push` runs on `dev` execute Linux full-suite qualification and omit macOS
  `helpers-macos`, `run-from-source` and `native-journeys`. Promotions to
  `staging` and `prod` keep changed-path native selection and always require
  `run-from-source`. Nightly `schedule` and manual `workflow_dispatch` runs
  always require both `run-from-source` and every native journey, even when the
  tip commit changed only documentation.
- On a nightly or manual run, open `Live UniProt integration`. Its standard Linux job
  starts the sidecar and checks the live provider. Verify all four cases passed in the
  probe output. A failed probe retains its JSON result for 14 days.
- Nightly and manual runs also run the sidecar's slow tests (`pytest -m slow`)
  in `Python sidecar slow tests`. They use the prepared annotation databases
  pinned in `.ci/release-assets.lock.json` and checksum-pinned native tools.
  That job is outside `Promotion qualification`; read its own result.

## How to get to it (user POV)

Open a staging or production promotion's CI run, a nightly scheduled run on
`dev`, or the retained run after a development push. Inspect the desktop,
native and `Promotion qualification` jobs and download their original reports.
Qualification belongs to the displayed candidate and workflow attempt, not a
previous green run or a local result.

## Driving it with Node and GitHub Actions

Run the focused report-boundary checks from the public checkout:

```sh
node --test scripts/ci/qualification.test.mjs
```

With the desktop's locked dependencies installed, run
`node --test scripts/ci/integration/qualification-shards.test.mjs`. It drives
the real test runner against four temporary files, checks each partition's
declared and executed files, and verifies their disjoint union against the
independent inventory. It does not run the application test suite. The existing
inventory jobs run this adapter check before discovering the full suite.

These checks supply small report fixtures to the production assessor. The
positive controls include all declared desktop shards and all six native journeys.
Negative controls alter one source identity, report, shard, file, outcome or
skip allowance at a time. Preserve the command, exit status and source commit
alongside its output.

Then run the real CI workflow on the complete candidate. Read its actual
candidate SHA, control SHA, workflow run and attempt. Confirm that the
independent desktop inventory equals the union of reported shard files, and that
the six native reports retain their original observations and media. Exercise a
missing-report or skipped-worker control through the same workflow and preserve
its failed verdict before restoring the control. Do not replace the actual run
with locally fabricated reports.

For a before-and-after comparison, keep each source identity and its original
reports separate. A failure in baseline setup does not reproduce a product
defect. A successful report parser does not prove that a workflow executed, a
user journey passed or a PR merged.

## Gotchas

The fixture checks deliberately do not prescribe summary formatting. They
require the assessor to reject invalid evidence and preserve its inputs.
Validity depends on the complete expected roster, not on whichever workers
happened to upload files.

An explicit existing skip allowance is scoped to one file. It cannot be
transferred to another file or used as a global skip budget. No skipped case
becomes a passed case.

These boundary checks are necessary but insufficient for trusted merge
enforcement. The control checkout is selected from protected development once
and pinned to that exact commit for every worker and verdict. Preserve its
identity separately from GitHub's workflow revision. Verify the live required
checks and actual queue behavior through the admission feature. The six native
journeys do not substitute for the separate full `Electron E2E` check required
for promotion.
