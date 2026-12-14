---
name: verify-dnaforge
description:
  Verify notebook authoring, saved read pileups, annotations, track palette edits, catalog-backed
  restriction enzyme selection and agent 3D structure work behind other screens
  or on unselected tabs in an isolated DNAForge desktop development app.
---

# Verify DNAForge desktop workflows

To check Home, open Files and select Home from the sidebar. Confirm the
assistant composer is visible and recently edited files appear when available.
Check that the personal task list, Add task, and task reminders are absent.

For returning to the list after inspecting a related Registry entity, follow the
[Registry navigation check](features/registry-navigation.md).

For local annotation setup, range validation and retries, follow the
[auto-annotation workflow](features/auto-annotation.md).

For window and divider resizing with a wrapped sequence above its plasmid map,
follow the [split sequence viewer checks](features/split-sequence-map.md).

For the Ask Agent button on a local coordinate file, follow the [structure chat check](features/structure-chat.md).

For native document delivery, preview, import and FASTA alignment, follow the
[external files workflow](features/external-files.md).

Notebook repair claims also use the focused
[notebook verification skill](../verify-notebook-authoring/SKILL.md), which separates
component results from real app acceptance and lists the reported regressions.

For document tab reordering and moves between panes, follow the
[tab drag checks](features/document-tab-drag.md).
For release and usage analytics notices, follow the
[desktop relaunch checks](features/desktop-notices.md).
For Files Move and Rename completion, follow the
[project refresh map](features/file-browser-refresh.md).

Choose the [saved pileup map](features/saved-pileup.md) for read loading,
annotations, zoom transitions and performance. Its source-start command owns
launch, readiness checks and cleanup. Choose the
[covered workspace structure map](features/covered-workspace-structure.md) for
agent structure commands while Home, References or Settings is on screen, and
the [unselected structure tab map](features/unselected-structure-tab.md) for
agent structure commands on a tab the person has not selected, and the
[protein inspection map](features/inspection-structure-tab.md) for unselected
inspection tabs and retained inspection proteins. The sections below describe
the [palette and enzyme journey](features/palettes-and-enzymes.md).

For migrating a ZIP with CSV or TSV exports, follow the
[Benchling table review check](features/benchling-table-review.md).

## Launch

Follow the README setup, including the sidecar and native helpers. Set free
ports in `apps/desktop/.env.local`, including `DESKTOP_DEBUG_PORT`. Start one
owned background instance with a fresh temporary profile:

```sh
DNAFORGE_BACKGROUND_WINDOW=1 DNAFORGE_ALLOW_SCENARIO_MUTATION=1 pnpm --dir apps/desktop dev -- --dnaforge-allow-scenario-mutation=1
```

The application creates an isolated temporary profile. Require
`ELECTRON_DEV_READY`. Do not attach to another task's instance.

## Doctor

```sh
node apps/desktop/scripts/palette-enzyme-journey.mjs --doctor --out "$HOME/DNAForge-proof/doctor"
```

This checks the configured renderer, native runtime, exact checkout and isolated
profile. It writes a receipt without changing application state.

## Drive

```sh
node apps/desktop/scripts/palette-enzyme-journey.mjs --out "$HOME/DNAForge-proof/run"
```

The [palette and enzyme feature map](features/palettes-and-enzymes.md) defines
that acceptance path. For notebook authoring, follow the
[notebook feature map](features/notebook-authoring.md) in the running app.

## Evidence

Keep the original PNG captures and `receipt.json` outside the checkout, under
your home directory so the native filesystem owner can open the fixtures. The
helper also retains its native workspace, source fixtures and saved Track View.
It verifies renderer sites and bars, persisted colors and renderer errors.
Fixture setup uses native document and reference commands. Selection, presets,
custom colors, reset and saving use the ordinary controls.

## Cleanup

```sh
pnpm --dir apps/desktop dev -- --stop
```

Stop only the app started for this run. Keep the evidence and its saved
workspace.

## Helpers

`apps/desktop/scripts/palette-enzyme-journey.mjs` attaches through Playwright to
the debug port in the checkout's settings. Run it with Node as shown above.

## Live notebook PDB lookup

Use an isolated desktop profile with a writable My Project and an empty structure cache. Run:

```sh
node apps/desktop/scripts/pdb-id-lookup-journey.mjs DEBUG_PORT /absolute/evidence/directory
```

The journey inserts **3D Structure** in a new notebook, selects **PDB**, and enters RCSB’s extended alias `pdb_00001k4c`. It requires successful live metadata and coordinate requests for `1K4C`, the KcsA title and chain C, and a rendered canvas. Keep the request receipt and screenshot. A saved KcsA scene skips the lookup and cannot substitute for this journey.

## Chat pane resizing

With the isolated scenario app running, use
`node apps/desktop/scripts/check-chat-pane-layout.mjs "$HOME/DNAForge-proof/chat-layout"`.
At 260 and 320 px, Attach, the route picker and Send share the first row. Model
controls align with its leading edge on the next row. At 600 px, all controls
fit on one row. The check also drags to the chat minimum, pins history and opens
a new chat at 260 px.
At each size, it checks for overlapping controls, text outside buttons, and an
accessible route picker. Send must stay in view and accept a click when enabled.

For a two-pane preview already open to chat, add `--current` to measure its
existing controls at those three widths and restore the original pane width.
This mode preserves the conversation, route and draft.
