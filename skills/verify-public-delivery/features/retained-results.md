# Retained integration results

## Sub-features

- A running `dev` CI run is never cancelled. Merges that land while it runs
  leave only the newest run waiting, and that run covers every commit since the
  last run that started.
- `staging` and `prod` pushes keep one run per commit.
- Every push run uploads a `test-results` artifact with one result per test:
  desktop and package Vitest tests, Rust and Python tests, and every finished
  job and step, including the styling guard and the run from source.
- A desktop test file that the inventory found but no shard reported is
  `missing`.

## How to get to it (user POV)

Open the CI runs for public `dev`. A run's `Record test results` job summary
names the source commit, the commit the previous run covered, the counts and
the failed or missing results. Download the `test-results` artifact for the
full list.

## Driving it with GitHub and the recorder

Find two `dev` merges that landed while one run was in progress
(`gh run list -R humic-labs/dnaforge-app --workflow ci.yml --branch dev --event push`).
Require that the in-progress run finished, the older waiting run shows
`cancelled` without having started, and the newest run's `test-results.json`
`baseSha` is the source of the last run that started.

For a failed run, compare the file with the job logs. Every failed job and step
must appear with the same name.

Run `node --test scripts/ci/test-results.test.mjs` for the parsers and the
missing-file rule. `staging` and `prod` runs still load the summary reporter
from `dev`; run
`node --test scripts/ci/report-main-result.test.mjs scripts/ci/retained-branch-results.test.mjs`
for it. These supplement the actual run observations.

## Gotchas

A job that crashes before writing its report leaves only its job and step
results. Retain failed attempts and their original logs. Verify a repair on the
source that contains it.
