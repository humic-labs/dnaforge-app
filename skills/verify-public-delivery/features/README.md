# Public delivery features

| Feature | Observable result |
| --- | --- |
| [Development admission](admission.md) | Read-only preparation preserves holds; delivery readies a completed draft, queues its exact head once and verifies its merge. |
| [Preflight](preflight.md) | Ready development PRs and queue candidates pass affected syntax, type and desktop checks. |
| [Qualification](qualification.md) | Broad CI retains complete reports for its selected source after development merges and before promotion. |
| [Promotion](promotion.md) | An exact development, staging or eligible hotfix source passes broad qualification before a history-preserving staging or production merge. |
| [Retained results](retained-results.md) | Each merged commit keeps its own completed CI results and original failure evidence. |
| [Native journeys](native-journeys.md) | The real desktop workflow retains source-bound observations and original captures. |
| [Nightly build](nightly-build.md) | Each changed night every platform builds an unsigned installer that installs, starts and quits cleanly. |
| [Electron E2E suite](electron-e2e-suite.md) | Every `dev` merge and the nightly run the Electron end-to-end suite on standard runners and report each failing spec; quarantined specs keep an owner and reason. |
| [Desktop release build](desktop-release.md) | A `v*` tag builds, signs and notarizes the three installers, stores them as attested candidates and qualifies their installation before the release plan. |
| [Tiny native update proof](tiny-native-update.md) | Each changed night the shipping updater code replaces an installed N-1 tiny app with N through Squirrel.Mac on both Macs and NSIS on Windows, without secrets. |
