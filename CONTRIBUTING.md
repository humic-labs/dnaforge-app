# Contributing

Thank you for helping improve DNAForge.

This is the canonical product repository. Open pull requests against `dev`. You
can develop locally and open a pull request without running our hosted CI.

## Before you start

- For desktop UI proposals, mockups and code, start with the
  [desktop styling guide for buttons and toolbar actions](docs/UI_STYLING.md).
- Search the existing issues first. For a bug, include the DNAForge version,
  your operating system and the steps that reproduce it. Leave out private
  sequences and lab data; a public sequence that shows the problem is enough.
- For a larger change, open an issue to discuss it before writing code.

## Making a change

1. Fork the repository. Clone your fork, add this repository as `upstream`, and
   create a branch from its current `dev`:

   ```bash
   git clone https://github.com/YOUR-USERNAME/dnaforge-app.git
   cd dnaforge-app
   git remote add upstream https://github.com/humic-labs/dnaforge-app.git
   git fetch upstream
   git switch -c my-change upstream/dev
   ```

2. Follow the README's setup instructions. Make the change. When behavior
   changes, add or update tests by the [test rules](#tests).
3. Run focused checks for the code you changed when possible:
   - desktop: `pnpm --dir apps/desktop test -- <path to test file>`;
   - packages: `pnpm --filter <package name> test`;
   - sidecar: `cd apps/api && uv run --frozen pytest -q <path to test file>`.
4. Commit with `git commit -s`, push your branch to your fork, and open a pull
   request against `humic-labs/dnaforge-app:dev`. Describe the problem, the
   change and how you tested it. If a check could not run, say which one and
   why.

For editable desktop documents, follow the
[document editing contract](docs/document-editing.md).

## Tests

Check a change by using it the way a person or caller would, for example in the
running app, and describe that check in the pull request. The check does not
need to become a committed test.

A test that stays in the repository follows these rules:

1. Put it at the lowest layer that fails without the fix: a unit test, a
   property-based test (`fast-check`), or a test that calls the feature's
   command directly.
2. Assert only outcomes a user can see or a command returns. Check that
   something was saved by reading it back through the product, reopening it or
   reading the saved file.
3. Never write the app database or reach into internals from a test: no store
   reads or writes, no `window.__test`, no main-process `evaluate` that reads or
   sets app state, no SQL and no test-only endpoints. Set up state with fixture
   files, the import path or the feature's commands.
4. No fixed waits. Wait for a condition the app or command exposes.
5. No timing assertions outside dedicated benchmarks.
6. Delete or merge before adding. Extend the test that already covers the
   behavior, and remove tests the new one makes redundant.
7. A new full-app (Electron end-to-end) test needs a reason, in the pull request
   description, that no lower layer can catch the bug.
8. Never use synthetic scroll or wheel calls (`new WheelEvent`, CDP
   `Input.dispatchMouseEvent` with `type: 'mouseWheel'`, or `page.mouse.wheel`)
   in E2E tests, performance probes, or verification scripts. Synthetic DOM
   `WheelEvent` construction belongs only in pure unit tests covering isolated
   event-handler logic; trackpad, scroll, and zoom verification must use genuine
   macOS AppKit `NSEvent` input (`e2e/electron/fixtures/native-wheel-input.mm`)
   or real trackpad captures with compositor presentation traces. Enforced by
   `scripts/guard-no-synthetic-scroll.mjs`.

## CI on pull requests

Workflows from all external contributors, including returning contributors, wait
for a maintainer to permit execution. A waiting workflow does not stop you from
opening or updating a pull request. You can run the documented checks locally or
enable GitHub Actions in your own fork.

Required checks must pass before a maintainer adds the change to the merge
queue. The queue runs them again against the latest `dev` and squash-merges the
change, keeping each commit message and its sign-off. Local test results help
assess a contribution; they do not replace those checks. Workflow permission is
separate from an approving pull-request review.

Keep work in draft until the complete feature and its acceptance are ready. The
[public merge policy](docs/ci/merge-policy.md) defines the fast development
checks and the broader qualification required for release promotion. Maintainers
use the same public commands and tests; contributors need no private tracker or
release credentials.

For another contribution, fetch `upstream` again and start a new branch from
`upstream/dev`. Keep unrelated changes in separate pull requests.

When GitHub reports a conflict or a maintainer asks for an update, run these
commands from your contribution branch.

```bash
git fetch upstream
git merge --signoff upstream/dev
git push origin HEAD
```

The merge commit needs its own sign-off. `--signoff` adds it without rewriting
the branch's existing commits. Resolve any conflicts and rerun the affected
checks before pushing.

## Contributor License Agreement

Every contribution is accepted under the
[Contributor License Agreement](CLA.md). You agree to it by adding a
`Signed-off-by:` line with your name and email to each commit; `git commit -s`
adds it for you. A check on every pull request refuses commits without it.
