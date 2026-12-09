# Working on DNAForge

Read `README.md`, `CONTRIBUTING.md` and `MAINTAINING.md` before changing code.
This repository is the source of truth for product development. Use a feature
branch and open a pull request against `dev`.

Before proposing, mocking up or changing a desktop control, read the
[desktop styling guide for buttons and toolbar actions](docs/UI_STYLING.md).

Run focused checks for the behavior you change. Tests you add or change follow
the [test rules in CONTRIBUTING.md](CONTRIBUTING.md#tests). Existing CI owns the
complete builds and test suites. Preserve other contributors' work and keep
unrelated changes separate.

Use the same public commands as other contributors. Development must not depend
on private issue trackers, credentials, Git hooks or release infrastructure.
Never publish private operational data or replace public history with a source
snapshot.

Keep required checks. Do not add rules requiring approving or code-owner
reviews. Verify the actual merged result before reporting delivery.

Use [the public merge policy](docs/ci/merge-policy.md) for the merge route,
complete-feature readiness and qualification. Keep incomplete or held work in a
draft PR. Maintainers deliver completed pull requests to `dev` with
`node scripts/ci/deliver.mjs --deliver`. The command readies the complete
change, waits for current checks, enters the queue and verifies its merge. Use
`inspect --pr NUMBER` for a read-only decision. A source promotion to staging or
production does not publish a release.

Before changing a delivery or application workflow, reuse or extend its
verification skill and feature map. The delivery surface is documented in
`skills/verify-public-delivery/SKILL.md`. Preserve real source-bound evidence
outside the checkout; do not substitute a skill file or a passing unit test for
executed workflow acceptance.

Never use synthetic wheel or scroll calls (`new WheelEvent`, CDP
`Input.dispatchMouseEvent` with `type: 'mouseWheel'`, or `page.mouse.wheel`) to
test, measure, or verify scroll smoothness, zoom smoothness, trackpad behavior,
momentum, or streaming responsiveness. Synthetic wheel calls bypass macOS AppKit
(`NSEvent` and `apps/desktop/native/sequence-wheel.mm`), trackpad touch and
momentum phases, diagonal two-finger deltas, Chromium compositor input latching,
and physical display presentation. Verify scroll, zoom, and trackpad behavior
with genuine macOS AppKit `NSEvent` input
(`e2e/electron/fixtures/native-wheel-input.mm` built via
`apps/desktop/scripts/build-sequence-wheel.cjs --test-output ...`) or a real
user trackpad recording, measured with Chromium compositor traces
(`Display::FrameDisplayed`, `Graphics.Pipeline`, `EventLatency`) and native
screen capture. `scripts/guard-no-synthetic-scroll.mjs` (enforced in PR
Preflight via `scripts/ci/guard-no-synthetic-scroll.test.mjs`) rejects new
synthetic scroll or wheel calls in `scripts/`, `apps/desktop/scripts/`, and
`e2e/`.
