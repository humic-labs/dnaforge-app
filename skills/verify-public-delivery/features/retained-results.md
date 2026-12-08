# Retained integration results

## Sub-features

- Each `staging` and `prod` integration push retains its own per-commit broad
  CI run. On `dev`, in-progress push runs always complete without cancellation
  while superseded queued runs coalesce onto the latest push and evaluate
  shared UI styling from the last completed non-cancelled `dev` push.
- Failures identify the actual branch, commit, run and attempt.
- A later push cannot cancel an in-progress run or erase an earlier failure or
  its ownership.

## How to get to it (user POV)

Open the CI runs for the affected public `dev`, `staging` or `prod` branch.
Inspect the exact source and the `Promotion qualification` result. Development
pushes run Linux full-suite qualification; nightly scheduled runs and
promotions also run macOS `run-from-source` and native journeys. The temporary
`main` bootstrap path is separate from normal development delivery.

## Driving it with GitHub and the reporter

Read two consecutive actual completed push runs. Require distinct run IDs, the
correct branch and source commit for each, and a terminal result retained for
both. A later push must not cancel an in-progress predecessor (`staging` and
`prod` stay per-SHA; only queued `dev` pushes may coalesce). Preserve the
original job logs.

For a failed push, open the integration job summary. Check its branch, commit,
link to the exact run attempt, failed jobs and associated PR numbers. Use the
linked PRs to find the maintainers responsible for investigating the failure.

Run `node --test scripts/ci/report-main-result.test.mjs scripts/ci/retained-branch-results.test.mjs`
for bounded identity and refusal controls. These supplement the actual push
observations; they do not establish CI retention by themselves.

## Gotchas

Retain failed attempts and their original logs. Verify a repair on the source
that contains it.
