# Move and Rename completion

This map covers Files actions that commit a file change and then refresh the
project. Keep the mutation, Project Memory update and refresh as separate
observable stages.

## Focused component check

From the repository root, run:

```sh
pnpm --dir apps/desktop test -- src/components/FileBrowser.test.tsx --testNamePattern 'waits for every project refresh before completing|reports committed .* when project refresh fails without qualifying completion|holds one workspace mutation across drag relocation and Project Memory|does not qualify a failed rename|does not qualify a failed drag relocation' --maxWorkers 1 --minWorkers 1
```

The maintained component checks exercise the rendered Files controls and the
existing move event. Require all of these results:

- A cross-project Move waits for the destination refresh as well as the source
  refresh before reporting completion.
- Rename waits for its project refresh before reporting completion.
- If refresh rejects after either change commits, the operation reports failure
  and a warning says the file change was saved. It does not report completion or
  repeat the file mutation.
- Relocation and Project Memory retain their existing shared mutation token. A
  failed file mutation still reports failure.

These checks control the refresh callback boundary. They do not establish native
filesystem, catalog, cross-volume or process-lifecycle acceptance.

## Native user path

Launch one owned background app and retain evidence using the parent
[desktop verification skill](../SKILL.md). Use only synthetic projects owned by
this verification.

1. Mount a synthetic project with a managed file and a destination folder.
   Record the source file's path, document identity and content hash.
2. Drag the source file into the destination folder in its owning project. Wait
   for the project tree to refresh. Open the moved file and compare its document
   identity, contents and native file hash with the original. The old path must
   be absent. A move into another project must refuse before changing either
   project.
3. Choose Rename from the moved file's context menu and commit a new name. Wait
   for the project tree to refresh. Open the renamed file and verify the same
   content hash at its new path.
4. Reopen the synthetic projects through their normal owner. Verify that the
   moved and renamed locations persist and the old paths remain absent.
5. Retain the original captures and source identity, then stop the app using the
   parent skill's cleanup command. Record actual owned-process release.

Record native results separately from component results. A component pass or a
collected native path is not a native pass.

## Committed move recovery

Keep native acceptance, derived delivery, Project Memory and project refresh
separate. A failure after native acceptance must retain the moved file and its
catalog, indexed and LIMS bindings. A failed export or journal cleanup returns
an owned delivery receipt. Retry finishes that delivery without another move or
additional audit/binding write. A scientific accepted move retries its existing
materializer against the same accepted head.

The Files panel retains a pending update across panel remounts. Use **Retry move
update** when native delivery or Project Memory remains pending. Use **Refresh
moved file** when only the accepted read refresh failed. A refresh retry must
make no native or Project Memory write. Complete the original refresh for every
affected project before reporting completion.

Drive the maintained focused filesystem/SQLite acceptance from the repository
root with one worker and zero retries:

```sh
pnpm --dir apps/desktop test -- src/main/__tests__/workspace-relocate-ipc.test.ts --testNamePattern 'committed move retains file and manifest|retains committed native placement|restores the portable manifest after its write acknowledgement|settles a committed delivery journal|refuses delivery into a different logical workspace' --maxWorkers 1 --minWorkers 1 --retry 0
```

These checks use the real relocation owner, filesystem and SQLite with
controlled export and acknowledgement boundaries. They do not qualify an
Electron runtime. For real app proof, retain the initial gesture, visible
pending notice, retry, final tree, exact file/manifest bytes and binding
identities. Verify that the original path remains absent and that retry adds no
second move, audit event or binding. Preserve a refused retry when the owning
project changes.

A cold owner can settle only a journal whose recorded project, physical root,
manifest hash, catalog binding and file placement prove a committed or
compensated move. Ambiguous or changed journals must remain retained. Renderer
recovery remains session-owned; this map does not claim general recovery of
renderer state across application restarts.
