// @electron-lane linux
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, relative, sep } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull, serializeSequenceForInPlaceSave } from '@waypoint/sequence-utils';
import { test as electronTest, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import {
  findEnclosingSequencePackageRoot,
  locateSequencePackageMetaPath,
} from '../../apps/desktop/src/db/sequence-package-io';

const test = electronTest.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'rich-sequence-clipboard',
      additionalFiles: ['linearSfgfpCds'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

async function openSequence(page: Page, path: string, workspaceRoot?: string): Promise<string> {
  await fileTreeItemByName(page, basename(path)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
  let catalogPath = path;
  let packageId: string | undefined;
  if (workspaceRoot) {
    const root = realpathSync(workspaceRoot);
    const source = realpathSync(path);
    const sourceRelative = relative(root, source);
    if (
      !sourceRelative ||
      sourceRelative === '..' ||
      sourceRelative.startsWith(`..${sep}`) ||
      isAbsolute(sourceRelative)
    )
      throw new Error('The requested sequence source is outside its owning workspace');
    const packageRoot = await findEnclosingSequencePackageRoot(source, {
      exists: async (candidate) => existsSync(candidate),
    });
    if (packageRoot) {
      const metaPath = await locateSequencePackageMetaPath(packageRoot, async (candidate) =>
        existsSync(candidate)
      );
      if (!metaPath) throw new Error('The requested sequence package metadata is unavailable');
      const metaRelative = relative(root, realpathSync(metaPath));
      if (
        !metaRelative ||
        metaRelative === '..' ||
        metaRelative.startsWith(`..${sep}`) ||
        isAbsolute(metaRelative)
      )
        throw new Error('The sequence package metadata is outside its owning workspace');
      const document = parseSequencePackageDocument(readFileSync(metaPath, 'utf8'));
      const productPath = sequencePackagePaths(packageRoot, {
        productFile: document.product.file,
      }).productPath;
      if (realpathSync(productPath) !== source)
        throw new Error('The requested source is not the sequence package product');
      catalogPath = packageRoot;
      packageId = document.id;
    }
  }
  const documentId = await page.evaluate(
    (sourcePath) => window.__test!.resolveSequenceDocumentIdForSource(sourcePath),
    catalogPath
  );
  if (!documentId) throw new Error(`Missing logical sequence document for ${path}`);
  if (packageId && documentId !== packageId)
    throw new Error('The sequence package identity differs from its current catalog binding');
  return documentId;
}

async function enterEditMode(page: Page): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
}

async function sequenceIdForPath(page: Page, path: string): Promise<number> {
  await expect
    .poll(
      () =>
        page.evaluate(async (targetPath) => {
          const rows = await (
            window as unknown as {
              electronAPI: {
                db: { select: (sql: string, params: unknown[]) => Promise<Array<{ id: number }>> };
              };
            }
          ).electronAPI.db.select(
            `SELECT s.id FROM sequences s
               JOIN indexed_files f ON f.id = s.file_id
              WHERE f.path = ?`,
            [targetPath]
          );
          return rows[0]?.id ?? null;
        }, path),
      { timeout: 20_000 }
    )
    .not.toBeNull();

  return page.evaluate(async (targetPath) => {
    const rows = await (
      window as unknown as {
        electronAPI: {
          db: { select: (sql: string, params: unknown[]) => Promise<Array<{ id: number }>> };
        };
      }
    ).electronAPI.db.select(
      `SELECT s.id FROM sequences s
         JOIN indexed_files f ON f.id = s.file_id
        WHERE f.path = ?`,
      [targetPath]
    );
    if (!rows[0]) throw new Error(`Sequence identity missing for ${targetPath}`);
    return rows[0].id;
  }, path);
}

test.describe('Rich sequence clipboard', () => {
  test('edit-mode paste writes bases + annotation and transfers a file-authoritative primer binding', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const sourcePath = workspace.gbFile;
    const targetFixture = workspace.files.find((path) => basename(path) !== basename(sourcePath));
    if (!targetFixture) throw new Error('Rich clipboard fixture target is missing');
    const targetPath = (await waitForPackagedSequence(workspace.dir, targetFixture)).product;

    const source = parseGenBankFull(readFileSync(sourcePath, 'utf8'));
    const targetBefore = parseGenBankFull(readFileSync(targetPath, 'utf8'));
    const copiedAnnotation = source.annotations.find((annotation) => annotation.name === 'AmpR');
    if (!copiedAnnotation) throw new Error('Public pUC19 fixture is missing its AmpR annotation');
    const primerStart = 2;
    const primerEnd = 22;

    const sourceDocumentId = await openSequence(page, sourcePath, workspace.dir);
    const sourceSequenceId = await sequenceIdForPath(page, sourcePath);

    const primerSeed = await page.evaluate(
      async (input) => {
        const bridge = (
          window as unknown as {
            __test: {
              seedBoundPrimerArtifact: (seed: typeof input) => Promise<{
                primerId: string;
                artifactPath: string;
              }>;
            };
          }
        ).__test;
        return bridge.seedBoundPrimerArtifact(input);
      },
      {
        workspaceRoot: workspace.dir,
        name: 'rich-copy-primer',
        sequence: source.sequence.slice(primerStart, primerEnd).toUpperCase(),
        targetFilePath: sourcePath,
        targetDocumentId: sourceDocumentId,
        targetLength: source.sequence.length,
        targetTopology: source.circular ? ('circular' as const) : ('linear' as const),
        bindingSequenceId: sourceSequenceId,
        bindingStart: primerStart,
        bindingEnd: primerEnd,
        bindingStrand: 1 as const,
      }
    );

    await enterEditMode(page);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');

    type ClipboardSnapshot = {
      sequence: string;
      annotations: Array<{ name: string; start: number; end: number }>;
      primerBindings: Array<{ primerId: string; start: number; end: number }>;
    };
    const readRichClipboard = () =>
      page.evaluate(() =>
        (
          window as unknown as {
            __test: { getRichSequenceClipboard: () => ClipboardSnapshot | null };
          }
        ).__test.getRichSequenceClipboard()
      );
    await expect.poll(readRichClipboard, { timeout: 5_000 }).not.toBeNull();
    const copied = await readRichClipboard();
    expect(copied).not.toBeNull();
    expect(copied?.sequence).toBe(source.sequence);
    expect(copied?.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: copiedAnnotation.name,
          start: copiedAnnotation.start - 1,
          end: copiedAnnotation.end,
        }),
      ])
    );
    expect(copied?.primerBindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          primerId: primerSeed.primerId,
          start: primerStart,
          end: primerEnd,
        }),
      ])
    );
    expect(await electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(
      copied?.sequence
    );

    const targetDocumentId = await openSequence(page, targetPath, workspace.dir);
    const targetSequenceId = await sequenceIdForPath(page, targetPath);
    await enterEditMode(page);
    await page.keyboard.press('Home');
    await page.keyboard.press('ControlOrMeta+v');
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).toBeHidden({ timeout: 20_000 });

    await expect
      .poll(() => parseGenBankFull(readFileSync(targetPath, 'utf8')).sequence.length, {
        timeout: 20_000,
      })
      .toBe(targetBefore.sequence.length + (copied?.sequence.length ?? 0));

    const targetAfter = parseGenBankFull(readFileSync(targetPath, 'utf8'));
    const insertionOffset = targetAfter.sequence
      .toUpperCase()
      .indexOf((copied?.sequence ?? '').toUpperCase());
    expect(insertionOffset).toBeGreaterThanOrEqual(0);
    expect(targetAfter.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: copiedAnnotation.name,
          start: copiedAnnotation.start + insertionOffset,
          end: copiedAnnotation.end + insertionOffset,
        }),
      ])
    );

    const artifact = JSON.parse(readFileSync(primerSeed.artifactPath, 'utf8')) as {
      bindings: Array<{
        target: { documentId: string };
        coordinates: { start: number; end: number; strand: number };
      }>;
    };
    expect(artifact.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: expect.objectContaining({ documentId: targetDocumentId }),
          coordinates: expect.objectContaining({
            start: primerStart + insertionOffset,
            end: primerEnd + insertionOffset,
            strand: 1,
          }),
        }),
      ])
    );

    const targetBindingCount = await page.evaluate(
      async ({ primerId, sequenceId }) => {
        const rows = await (
          window as unknown as {
            electronAPI: {
              db: { select: (sql: string, params: unknown[]) => Promise<Array<{ count: number }>> };
            };
          }
        ).electronAPI.db.select(
          `SELECT COUNT(*) AS count FROM primer_bindings WHERE primer_id = ? AND sequence_id = ?`,
          [primerId, sequenceId]
        );
        return rows[0]?.count ?? 0;
      },
      { primerId: primerSeed.primerId, sequenceId: targetSequenceId }
    );
    expect(targetBindingCount).toBe(1);
    expect(
      await page.evaluate(
        () =>
          Object.keys(
            (
              window as unknown as {
                __test: { getDesignStore: () => { designs: Record<string, unknown> } };
              }
            ).__test.getDesignStore().designs
          ).length
      )
    ).toBe(0);
  });
});

const dirtyCopyTest = test.extend({
  workspace: async ({ browserName }, use) => {
    void browserName;
    const workspace = createTestWorkspace({ name: 'dirty-draft-copy', empty: true });
    try {
      workspace.editFile(
        serializeSequenceForInPlaceSave(
          {
            id: 'synthetic-dirty-copy',
            name: 'Dirty draft copy',
            sequence: 'ACGT',
            length: 4,
            annotations: [],
            circular: false,
          },
          workspace.gbFile
        )
      );
      workspace.files.push(workspace.gbFile);
      workspace.git('add .');
      workspace.git('commit -m "Seed four-base draft copy"');
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

dirtyCopyTest(
  'copies six dirty draft bases to the native clipboard without saving the four-base source',
  async ({ electronApp, page, workspace }, info) => {
    dirtyCopyTest.setTimeout(120_000);
    const bases = 'ACGTAC';
    const sentinel = 'DNAForge owned dirty copy sentinel';
    const sourcePath = workspace.gbFile;
    const documentId = await openSequence(page, sourcePath, workspace.dir);
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      documentId
    );
    const readDraft = () =>
      page.evaluate((id) => {
        const bridge = window.__test;
        if (!bridge) throw new Error('The actual sequence store observation is unavailable');
        const store = bridge.getSequenceStore();
        const working = store.getSequence(id);
        const draft = store.drafts[id];
        const saved = store.savedSequences[id];
        if (!working || !draft || !saved)
          throw new Error('The owned sequence draft is unavailable');
        return {
          working: working.sequence,
          backingLength: draft.sequence.length,
          deletedBaseCount: draft.deletedRanges.reduce(
            (count, range) => count + range.end - range.start,
            0
          ),
          saved: saved.sequence,
          dirty: store.isDirty(id),
          loading: store.isLoading(id),
          version: store.getVersion(id),
          savedVersion: store.savedVersions[id],
        };
      }, documentId);
    const inspectNative = () =>
      page.evaluate(
        (id) =>
          window.electronAPI.fs.sequenceDocument({
            documentId: id,
            operation: {
              kind: 'inspect',
              start: 0,
              limit: 1000,
              annotationOffset: 0,
              annotationLimit: 0,
            },
            projection: 'document',
          }),
        documentId
      );
    await expect
      .poll(readDraft, { timeout: 15_000 })
      .toMatchObject({ dirty: false, loading: false });
    const initial = await readDraft();
    expect(initial.working.toUpperCase()).toBe('ACGT');
    const persistentAuthority = await inspectNative();
    expect(persistentAuthority).toMatchObject({
      documentId,
      ready: true,
      dirty: false,
      saving: false,
      version: initial.version,
      savedVersion: initial.savedVersion,
    });
    expect(persistentAuthority.copy?.sequence.sequence).toBe(initial.working);
    expect(persistentAuthority.copy?.savedSequence.sequence).toBe(initial.saved);
    if (
      !persistentAuthority.path ||
      !persistentAuthority.workspaceRoot ||
      !persistentAuthority.bindingIdentity
    )
      throw new Error('The native persistent sequence authority is unavailable');
    expect(realpathSync(persistentAuthority.path)).toBe(realpathSync(sourcePath));
    expect(realpathSync(persistentAuthority.workspaceRoot)).toBe(realpathSync(workspace.dir));
    const persistentTarget = persistentAuthority.path;
    const h0 = readFileSync(persistentTarget);
    const persistedBases = parseGenBankFull(h0.toString('utf8')).sequence;
    expect(persistedBases.toUpperCase()).toBe('ACGT');
    expect(persistedBases.toUpperCase()).toBe(initial.saved.toUpperCase());
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const h0Digest = digest(h0);
    const ownerRows = await page.evaluate(
      (id) =>
        window.electronAPI.db.select<Array<{ id: string }>>(
          "SELECT id FROM catalog_entities WHERE id=? AND type='sequence' AND status='active'",
          [id]
        ),
      documentId
    );
    expect(ownerRows).toEqual([{ id: documentId }]);
    const fenceRows = await page.evaluate(
      (id) =>
        window.electronAPI.db.select<Array<{ cursor: number }>>(
          'SELECT COALESCE(MAX(rowid),0) AS cursor FROM catalog_entity_events WHERE entity_id=?',
          [id]
        ),
      documentId
    );
    const fence = fenceRows[0]?.cursor;
    if (fenceRows.length !== 1 || fence === undefined || !Number.isSafeInteger(fence) || fence < 0)
      throw new Error('The owned sequence transition fence is unavailable');
    const restoreClipboard = await preserveDigestClipboard([
      bases,
      sentinel,
      bases + initial.working,
    ]);
    try {
      await enterEditMode(page);
      await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
      await page.keyboard.press('ControlOrMeta+a');
      await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), bases);
      await restoreClipboard.claimSyntheticText(bases);
      await page.keyboard.press('ControlOrMeta+v');
      await expect.poll(readDraft, { timeout: 15_000 }).toMatchObject({
        working: bases,
        backingLength: 10,
        deletedBaseCount: 4,
        dirty: true,
        loading: false,
        saved: initial.saved,
        savedVersion: initial.savedVersion,
      });
      await expect
        .poll(
          async () => {
            const native = await inspectNative();
            return {
              ready: native.ready,
              dirty: native.dirty,
              saving: native.saving,
              working: native.copy?.sequence.sequence,
              saved: native.copy?.savedSequence.sequence,
            };
          },
          { timeout: 15_000 }
        )
        .toEqual({
          ready: true,
          dirty: true,
          saving: false,
          working: bases,
          saved: initial.saved,
        });
      const beforeCopy = await readDraft();
      const nativeBeforeCopy = await inspectNative();
      expect(nativeBeforeCopy.copy).toBeDefined();
      expect(nativeBeforeCopy).toMatchObject({
        documentId,
        path: persistentTarget,
        workspaceRoot: persistentAuthority.workspaceRoot,
        bindingIdentity: persistentAuthority.bindingIdentity,
      });
      expect(nativeBeforeCopy.version).toBe(beforeCopy.version);
      expect(nativeBeforeCopy.savedVersion).toBe(initial.savedVersion);
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await expect(
        page.getByTestId('sequence-info-bar').getByText('6 bp', { exact: true })
      ).toBeVisible();
      await info.attach('dirty-six-base-draft-before-copy', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), sentinel);
      await restoreClipboard.claimSyntheticText(sentinel);
      expect(await electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(sentinel);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      let nativeReadback = sentinel;
      await expect
        .poll(
          async () => {
            nativeReadback = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
            return nativeReadback;
          },
          { timeout: 15_000 }
        )
        .not.toBe(sentinel);
      if (nativeReadback === bases || nativeReadback === bases + initial.working)
        await restoreClipboard.claimSyntheticText(nativeReadback);
      const afterCopy = await readDraft();
      const nativeAfterCopy = await inspectNative();
      const transitions = await page.evaluate(
        ({ id, cursor }) =>
          window.electronAPI.db.select<Array<{ id: string }>>(
            "SELECT id FROM catalog_entity_events WHERE entity_id=? AND rowid>? AND event_type='sequence_edit_transition_v1' ORDER BY rowid",
            [id, cursor]
          ),
        { id: documentId, cursor: fence }
      );
      const h0After = readFileSync(persistentTarget);
      await info.attach('dirty-draft-native-copy-without-save', {
        body: Buffer.from(
          JSON.stringify({
            scope:
              'current source test build; not historical signed 0.9.7 or macOS signing qualification',
            visibleDraftLength: beforeCopy.working.length,
            editingBufferLength: beforeCopy.backingLength,
            softDeletedBaseCount: beforeCopy.deletedBaseCount,
            freshSentinelReplaced: nativeReadback !== sentinel,
            nativeClipboardLength: nativeReadback.length,
            nativeClipboardExactSix: nativeReadback === bases,
            workingDraftStillExactSix: afterCopy.working === bases,
            dirtyAfterCopy: afterCopy.dirty,
            nativeDirtyAfterCopy: nativeAfterCopy.dirty,
            versionBeforeCopy: beforeCopy.version,
            versionAfterCopy: afterCopy.version,
            nativeVersionAfterCopy: nativeAfterCopy.version,
            savedVersionBefore: initial.savedVersion,
            savedVersionAfter: afterCopy.savedVersion,
            nativeSavedVersionAfter: nativeAfterCopy.savedVersion,
            persistentTargetDiffersFromOpenedInput: persistentTarget !== sourcePath,
            nativeDocumentOwnerUnchanged: nativeAfterCopy.documentId === documentId,
            nativePersistentTargetUnchanged: nativeAfterCopy.path === persistentTarget,
            nativeWorkspaceOwnerUnchanged:
              nativeAfterCopy.workspaceRoot === persistentAuthority.workspaceRoot,
            nativeBindingUnchanged:
              nativeAfterCopy.bindingIdentity === persistentAuthority.bindingIdentity,
            h0Sha256Before: h0Digest,
            h0Sha256After: digest(h0After),
            ownSaveTransitionsAfterFence: transitions.length,
            saveOrDiscardGestureIssued: false,
          })
        ),
        contentType: 'application/json',
      });
      await info.attach('dirty-draft-after-native-copy', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      expect(h0After).toEqual(h0);
      expect(digest(h0After)).toBe(h0Digest);
      expect(transitions).toEqual([]);
      expect(afterCopy).toMatchObject({
        working: bases,
        dirty: true,
        saved: initial.saved,
        version: beforeCopy.version,
        savedVersion: initial.savedVersion,
      });
      expect(nativeAfterCopy).toMatchObject({
        documentId,
        path: persistentTarget,
        workspaceRoot: persistentAuthority.workspaceRoot,
        bindingIdentity: persistentAuthority.bindingIdentity,
        ready: true,
        dirty: true,
        saving: false,
        version: nativeBeforeCopy.version,
        savedVersion: initial.savedVersion,
      });
      expect(nativeAfterCopy.copy?.sequence.sequence).toBe(bases);
      expect(nativeAfterCopy.copy?.savedSequence.sequence).toBe(initial.saved);
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await expect(
        page.getByTestId('sequence-info-bar').getByText('6 bp', { exact: true })
      ).toBeVisible();
      expect(nativeReadback, 'Native Copy must exclude the four soft-deleted saved bases').toBe(
        bases
      );
      type RichCopy = { sequence: string };
      const rich = await page.evaluate(() =>
        (
          window as unknown as {
            __test: { getRichSequenceClipboard: () => RichCopy | null };
          }
        ).__test.getRichSequenceClipboard()
      );
      expect(rich?.sequence).toBe(bases);
    } finally {
      await restoreClipboard();
    }
  }
);
