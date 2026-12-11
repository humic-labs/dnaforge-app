// @electron-lane macos-gpu
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseGenBankFull, serializeSequenceForInPlaceSave } from '@waypoint/sequence-utils';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import type { SequenceSaveProductCheckpoint } from '../../apps/desktop/src/main/sequence-save-publication-test-seam';
import {
  test,
  expect,
  openSequenceDocument,
  closeAndVerifyExited,
  finishElectronBrowserTrace,
  readElectronGeneration,
  type Page,
} from './electron-fixtures';
import { readE2eProcessCensus } from './helpers/e2e-owned-processes';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { retainAndRestoreSaveRoot } from './helpers/retired-save-root';
import {
  test as workflowTest,
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  workflowConsent,
} from './helpers/native-workflow-telemetry';

const content = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const sequence = parseGenBankFull(content);
const projectName = 'Native Save acceptance';

async function openManagedDocument(page: Page) {
  const root = '/mock/test/workspace/native-save-acceptance';
  const scenario: AppScenario = {
    dev: { scenarioId: `native-save-${randomUUID()}`, initializeGit: true },
    workspace: { folders: [{ path: root, name: projectName }], selectedPath: `${root}/source.gb` },
    files: { [`${root}/source.gb`]: content },
    sequences: { 'fixture:source': { ...sequence, id: 'fixture:source' } },
    sequenceSources: { 'fixture:source': { sourcePath: `${root}/source.gb`, name: 'Source' } },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label: 'Source',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:source' },
        },
      ],
      activeTabIndex: 0,
      layout: 'single',
    },
  };
  await page.waitForFunction(
    () => typeof window.__scenarios?.applyScenarioDev === 'function' && Boolean(window.__test)
  );
  await page.evaluate(async (input) => {
    await window.__scenarios?.applyScenarioDev(input);
  }, scenario);
  const managedRoot = (await mountedScenarioFolder(page, projectName)).path;
  expect(managedRoot).toContain('/managed-workspaces/');
  const productFiles = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith('.')) return [];
      const path = join(folder, entry.name);
      return entry.isDirectory()
        ? productFiles(path)
        : entry.isFile() && entry.name.endsWith('.gb')
          ? [path]
          : [];
    });
  const products = productFiles(managedRoot).filter(
    (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sequence.sequence
  );
  expect(products).toHaveLength(1);
  const path = products[0];
  if (!path) throw new Error('Managed native Save product missing');
  const document = await openSequenceDocument(page, path);
  const originalBytes = readFileSync(path, 'utf8');
  const commits = () =>
    Number(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: managedRoot,
        encoding: 'utf8',
      }).trim()
    );
  return {
    ...document,
    root: managedRoot,
    path,
    originalBytes,
    commits,
    originalCommits: commits(),
  };
}

async function editPrefix(page: Page, documentId: string, prefix = 'AT') {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  const cursor = await page.evaluate(
    (id) => window.__test?.getSequenceStore().drafts[id]?.cursor,
    documentId
  );
  expect(cursor).toBe(0);
  await page.keyboard.press('Home');
  await page.keyboard.type(prefix);
  const expected = `${prefix}${sequence.sequence}`;
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test?.getSequenceStore().sequences[id]?.sequence, documentId)
    )
    .toBe(expected);
  return expected;
}

async function documentState(page: Page, documentId: string) {
  return page.evaluate((id) => {
    const store = window.__test?.getSequenceStore();
    return { sequence: store?.sequences[id]?.sequence, dirty: Boolean(store?.dirtyPaths[id]) };
  }, documentId);
}

interface SequenceSaveInterruptionBridge {
  pauseSequenceSaveAfterProductForTest(packageId: string): void;
  getPausedSequenceSaveProductForTest(): SequenceSaveProductCheckpoint | null;
  releaseSequenceSaveAfterProductForTest(): void;
}

test('native clean Save leaves the file and Git history unchanged', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const originalModified = statSync(document.path, { bigint: true }).mtimeNs;
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: sequence.sequence, dirty: false });
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(await documentState(page, document.documentId)).toEqual({
    sequence: sequence.sequence,
    dirty: false,
  });
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(originalModified);
  expect(document.commits()).toBe(document.originalCommits);
  await testInfo.attach('native-clean-save-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      fileBytesUnchanged: true,
      fileModifiedTimeUnchanged: true,
      additionalCommits: 0,
    }),
    contentType: 'application/json',
  });
});

test('native cursor movement and no-op undo leave no dirty draft or saved write', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const originalModified = statSync(document.path, { bigint: true }).mtimeNs;
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: sequence.sequence, dirty: false });
  await page.keyboard.type('A');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({
      sequence: `${sequence.sequence.slice(0, 1)}A${sequence.sequence.slice(1)}`,
      dirty: true,
    });
  await page.keyboard.press('ControlOrMeta+z');
  await testInfo.attach('native-undo-material-state', {
    body: JSON.stringify(
      await page.evaluate((id) => {
        const store = window.__test?.getSequenceStore();
        return {
          working: store?.sequences[id],
          saved: store?.savedSequences[id],
          draft: store?.drafts[id],
          revision: store?.sequenceVersions[id],
          savedRevision: store?.savedVersions[id],
          dirty: store?.dirtyPaths[id],
        };
      }, document.documentId)
    ),
    contentType: 'application/json',
  });
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: sequence.sequence, dirty: false });
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: sequence.sequence, dirty: false });
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(originalModified);
  expect(document.commits()).toBe(document.originalCommits);
  await testInfo.attach('native-cursor-undo-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      realEditUndone: true,
      cursorAndNoopUndoRemainClean: true,
      fileBytesUnchanged: true,
      fileModifiedTimeUnchanged: true,
      additionalCommits: 0,
    }),
    contentType: 'application/json',
  });
});

test('native Undo and Redo save only the restored edit and reopen its captured revision', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const originalModified = statSync(document.path, { bigint: true }).mtimeNs;
  const expected = await editPrefix(page, document.documentId, 'A');
  const editedRevision = await page.evaluate(
    (id) => window.__test?.getSequenceStore().sequenceVersions[id],
    document.documentId
  );
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: sequence.sequence, dirty: false });
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(originalModified);
  expect(document.commits()).toBe(document.originalCommits);

  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: true });
  const redoRevision = await page.evaluate(
    (id) => window.__test?.getSequenceStore().sequenceVersions[id],
    document.documentId
  );
  if (typeof editedRevision !== 'number' || typeof redoRevision !== 'number')
    throw new Error('Native Undo/Redo omitted its sequence revisions');
  expect(redoRevision).toBeGreaterThan(editedRevision);
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(originalModified);
  expect(document.commits()).toBe(document.originalCommits);

  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: false });
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
  await expect.poll(document.commits).toBe(document.originalCommits + 1);
  expect(
    await page.evaluate(
      (id) => window.__test?.getSequenceStore().savedVersions[id],
      document.documentId
    )
  ).toBe(redoRevision);

  await page.getByTestId(`tab-${document.tabId}`).hover();
  await page.getByTestId(`tab-close-${document.tabId}`).click();
  await expect(page.getByTestId(`tab-${document.tabId}`)).toHaveCount(0);
  const reopened = await openSequenceDocument(page, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await testInfo.attach('native-undo-redo-save-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      editedRevision,
      redoRevision,
      undoAndRedoDidNotWrite: true,
      additionalCommits: 1,
      exactCapturedRevisionReopened: true,
    }),
    contentType: 'application/json',
  });
});

workflowTest(
  'native saved-material Undo and Redo after Save leave a later clean Save unchanged',
  async ({ noWorkspacePage: page, workflowCollector: collector }, testInfo) => {
    await workflowConsent(page);
    const document = await openManagedDocument(page);
    const packageRoot = dirname(document.path);
    const values = [
      document.root,
      document.path,
      document.originalBytes,
      sequence.sequence,
      projectName,
    ];
    await nativeWorkflowPrivacy(collector, values);
    const model = () =>
      page.evaluate((id) => {
        const state = window.__test.getSequenceStore();
        const capture = state.captureForSave(id);
        if (!capture) throw new Error('Saved-material Undo/Redo lost its document capture');
        return {
          capture,
          savedSequence: state.savedSequences[id],
          savedRevision: state.savedVersions[id],
          dirty: state.isDirty(id),
        };
      }, document.documentId);
    const material = () => {
      const visit = (folder: string): Array<{ path: string; sha256: string; mtimeNs: string }> =>
        readdirSync(folder, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name))
          .flatMap((entry) => {
            const path = join(folder, entry.name);
            if (entry.isDirectory()) return visit(path);
            expect(entry.isFile()).toBe(true);
            return [
              {
                path: relative(packageRoot, path),
                sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
                mtimeNs: statSync(path, { bigint: true }).mtimeNs.toString(),
              },
            ];
          });
      return {
        files: visit(packageRoot),
        head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: document.root, encoding: 'utf8' }),
        count: document.commits(),
        status: execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
          cwd: document.root,
          encoding: 'utf8',
        }),
      };
    };
    const retain = async (label: string) => {
      const destination = testInfo.outputPath('saved-material-redo', label);
      mkdirSync(destination, { recursive: true });
      cpSync(packageRoot, join(destination, 'package'), { recursive: true });
      expect(lstatSync(join(document.root, '.git')).isDirectory()).toBe(true);
      cpSync(join(document.root, '.git'), join(destination, 'git'), { recursive: true });
      const physical = material();
      const path = join(destination, 'material.json');
      writeFileSync(path, JSON.stringify(physical), { flag: 'wx' });
      await testInfo.attach(`saved-material-redo-${label}`, {
        path,
        contentType: 'application/json',
      });
      const state = await model();
      writeFileSync(join(destination, 'model.json'), JSON.stringify(state), { flag: 'wx' });
      return { physical, state };
    };
    const observation = await Promise.allSettled([
      (async () => {
        const firstBases = await editPrefix(page, document.documentId, 'A');
        values.push(firstBases, `AC${sequence.sequence}`);
        await nativeWorkflowPrivacy(collector, values);
        const firstCursor = collector.cursor();
        await page.getByTestId('edit-mode-save-btn').click();
        const firstOutcome = await nativeWorkflowResult(collector, firstCursor, {
          workflow: 'content',
          action: 'save',
        });
        expect(firstOutcome.success).toBe(true);
        expect(firstOutcome.record_write_status).toBe('written');
        expect(firstOutcome.record_history_status).toBe('committed');
        expect(firstOutcome.value_delivered).toBe(true);
        await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
        await expect.poll(document.commits).toBe(document.originalCommits + 1);
        await page.evaluate(
          (root) => window.__test.waitForWorkspaceReconcileIdle(root),
          document.root
        );
        const saved = await retain('saved-baseline');
        expect(saved.state.capture.sequence.sequence).toBe(firstBases);
        expect(saved.state.dirty).toBe(false);
        expect(saved.state.savedRevision).toBe(saved.state.capture.revision);
        expect(firstOutcome.state_revision).toBe(saved.state.savedRevision);

        await page.getByTestId('sequence-edit-button').click();
        await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.type('C');
        const edited = await model();
        expect(edited.capture.sequence.sequence).toBe(`AC${sequence.sequence}`);
        expect(edited.dirty).toBe(true);
        expect(material()).toEqual(saved.physical);
        await retain('second-edit');
        await page.keyboard.press('ControlOrMeta+z');
        const undone = await model();
        expect(undone.capture).toEqual({
          ...saved.state.capture,
          revision: undone.capture.revision,
        });
        expect(undone.capture.revision).toBeGreaterThan(edited.capture.revision);
        expect(undone.dirty).toBe(false);
        await retain('undo-saved');
        await page.keyboard.press('ControlOrMeta+Shift+z');
        const redone = await model();
        expect(redone.capture).toEqual({ ...edited.capture, revision: redone.capture.revision });
        expect(redone.capture.revision).toBeGreaterThan(undone.capture.revision);
        expect(redone.dirty).toBe(true);
        await retain('redo-edit');
        await page.keyboard.press('ControlOrMeta+z');
        const restored = await model();
        expect(restored.capture).toEqual({
          ...saved.state.capture,
          revision: restored.capture.revision,
        });
        expect(restored.capture.revision).toBeGreaterThan(redone.capture.revision);
        expect(restored.savedRevision).toBe(saved.state.savedRevision);
        expect(restored.dirty).toBe(false);
        expect(material()).toEqual(saved.physical);
        await retain('restored-saved');

        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
        const after = collector.cursor();
        const saveGestureAt = Date.now();
        await page.keyboard.press('ControlOrMeta+s');
        const outcome = await nativeWorkflowResult(collector, after, {
          workflow: 'content',
          action: 'save',
        });
        expect(outcome.action_id).not.toBe(firstOutcome.action_id);
        expect(outcome.success).toBe(true);
        expect(outcome.record_write_status).toBe('existing');
        expect(outcome.record_history_status).toBe('not_attempted');
        expect(outcome.record_projection_status).toBe('not_attempted');
        expect(outcome.value_delivered).toBe(false);
        expect(outcome).not.toHaveProperty('state_revision');
        await collector.expectNoEvent((event) => event.event === 'meaningful_activity_completed', {
          after,
          quietMs: 500,
        });
        expect(await model()).toEqual(restored);
        expect(material()).toEqual(saved.physical);
        await retain('after-noop-save');
        await page.getByTestId(`tab-${document.tabId}`).hover();
        await page.getByTestId(`tab-close-${document.tabId}`).click();
        await expect(page.getByLabel('Do you want to save changes?')).toHaveCount(0);
        await expect(page.getByTestId(`tab-${document.tabId}`)).toHaveCount(0);
        const reopened = await openSequenceDocument(page, document.path);
        expect(reopened.documentId).toBe(document.documentId);
        await expect
          .poll(() => documentState(page, reopened.documentId))
          .toEqual({ sequence: firstBases, dirty: false });
        expect((await model()).savedSequence).toEqual(saved.state.savedSequence);
        expect(material()).toEqual(saved.physical);
        const replay = await collector.waitForAcceptedEvent(
          (event) =>
            event.event === '$snapshot' &&
            Array.isArray(event.properties?.$snapshot_data) &&
            event.properties.$snapshot_data.some(
              (entry: unknown) =>
                typeof entry === 'object' &&
                entry !== null &&
                'timestamp' in entry &&
                typeof entry.timestamp === 'number' &&
                entry.timestamp >= saveGestureAt
            ),
          { after, timeoutMs: 15_000 }
        );
        expect(replay.properties?.$snapshot_data).not.toHaveLength(0);
        await nativeWorkflowPrivacy(collector, values);
        expect(collector.findLeaks(values, { ignoreReplay: false })).toEqual([]);
        const volume = collector.volume();
        expect(volume.requestCount).toBeGreaterThan(0);
        expect(volume.eventCount).toBeGreaterThan(0);
        expect(volume.rawBytes).toBeGreaterThan(0);
        expect(volume.decodedBytes).toBeGreaterThan(0);
        await testInfo.attach('saved-material-redo-noop-result', {
          body: Buffer.from(
            JSON.stringify({
              saved: saved.state,
              edited,
              undone,
              redone,
              restored,
              firstOutcome,
              outcome,
              volume,
            })
          ),
          contentType: 'application/json',
        });
      })(),
    ]);
    const retention = await Promise.allSettled([retain('final-observed')]);
    const failures = [...observation, ...retention].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, 'Saved-material Undo/Redo observation or custody failed');
  }
);

test('native Save through a physical workspace alias keeps one document and one authoritative write', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const alias = testInfo.outputPath('managed-workspace-alias');
  symlinkSync(document.root, alias, 'dir');
  const mountedRoots = await page.evaluate(async (path) => {
    const hooks = window.__test;
    if (!hooks) throw new Error('Native workspace loader unavailable');
    await hooks.mountFolderInPlace(path);
    return hooks.getWorkspaceRootPaths();
  }, alias);
  expect(mountedRoots.filter((root) => root === alias || root === document.root)).toEqual([
    document.root,
  ]);
  const aliasedPath = join(alias, relative(document.root, document.path));
  const aliasedDocument = await openSequenceDocument(page, aliasedPath);
  expect(aliasedDocument.documentId).toBe(document.documentId);
  const expected = await editPrefix(page, aliasedDocument.documentId);

  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: false });
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
  expect(readFileSync(aliasedPath, 'utf8')).toBe(readFileSync(document.path, 'utf8'));
  await expect.poll(document.commits).toBe(document.originalCommits + 1);

  await page.getByTestId(`tab-${aliasedDocument.tabId}`).hover();
  await page.getByTestId(`tab-close-${aliasedDocument.tabId}`).click();
  await expect(page.getByTestId(`tab-${aliasedDocument.tabId}`)).toHaveCount(0);
  const reopened = await openSequenceDocument(page, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await testInfo.attach('native-alias-save-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      onePhysicalWorkspace: true,
      sameCanonicalDocumentReopened: true,
      additionalCommits: 1,
    }),
    contentType: 'application/json',
  });
});

test('native Save refuses a stale file replacement and retains its dirty capture', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const expectedDraft = await editPrefix(page, document.documentId);
  const externalBases = `T${sequence.sequence.slice(1)}`;
  expect(externalBases).not.toBe(sequence.sequence);
  const externalBytes = serializeSequenceForInPlaceSave(
    { ...sequence, sequence: externalBases },
    document.path
  );
  writeFileSync(document.path, externalBytes);
  const externalModified = statSync(document.path, { bigint: true }).mtimeNs;

  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByText(/Couldn't save .*Your changes are still open\./)).toBeVisible();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  expect(await documentState(page, document.documentId)).toEqual({
    sequence: expectedDraft,
    dirty: true,
  });
  expect(readFileSync(document.path, 'utf8')).toBe(externalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(externalModified);
  expect(document.commits()).toBe(document.originalCommits);

  await page.getByTestId('edit-mode-discard-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(readFileSync(document.path, 'utf8')).toBe(externalBytes);
  expect(document.commits()).toBe(document.originalCommits);
  await testInfo.attach('native-stale-file-save-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      dirtyCaptureRetainedAfterRefusal: true,
      externalBytesAndModifiedTimePreserved: true,
      additionalCommits: 0,
      discardDidNotOverwriteExternalReplacement: true,
    }),
    contentType: 'application/json',
  });
});

test('native Save keeps its nested project owner when mounting an outer folder is refused', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const userData = await noWorkspaceElectronApp.evaluate(({ app }) => app.getPath('userData'));
  const outerRoot = dirname(document.root);
  expect(dirname(outerRoot)).toBe(join(userData, 'managed-workspaces'));
  expect(relative(outerRoot, document.root)).toBe('repo');
  const registeredRoots = () =>
    page.evaluate(() =>
      window.electronAPI.db.select(
        'SELECT path FROM workspaces WHERE path IS NOT NULL ORDER BY path',
        []
      )
    );
  const registeredBefore = await registeredRoots();
  expect(registeredBefore).toContainEqual(expect.objectContaining({ path: document.root }));

  await page.evaluate(async (root) => {
    const hooks = window.__test;
    if (!hooks) throw new Error('Native workspace loader unavailable');
    await hooks.mountFolderInPlace(root);
  }, outerRoot);
  await expect(page.getByText('Failed to open project')).toBeVisible();
  const admission = await page.evaluate(async (path) => {
    try {
      await window.electronAPI.workspace.resolveProjectRoot({ path });
      return 'admitted';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, outerRoot);
  expect(admission).toContain(
    'PROJECT_ROOT_INVALID: App storage cannot be registered as project content.'
  );
  expect(await page.evaluate(() => window.__test?.getWorkspaceRootPaths())).toEqual([
    document.root,
  ]);
  expect(await registeredRoots()).toEqual(registeredBefore);
  const opened = await openSequenceDocument(page, document.path);
  expect(opened.documentId).toBe(document.documentId);
  const owner = () =>
    page.evaluate(
      (id) =>
        window.electronAPI.db.select(
          `SELECT f.entity_id, w.path AS workspace_root
           FROM catalog_entity_files f JOIN workspaces w ON w.id = f.workspace_id
           WHERE f.entity_id = ? AND f.status = 'current'`,
          [id]
        ),
      document.documentId
    );
  await expect.poll(owner).toEqual([
    expect.objectContaining({
      entity_id: document.documentId,
      workspace_root: document.root,
    }),
  ]);
  const beforeBytes = readFileSync(document.path, 'utf8');
  const beforeModified = statSync(document.path, { bigint: true }).mtimeNs;
  const beforeCommits = document.commits();
  const refusedPath = join(document.root, '.native-save-parent-authority-canary');
  expect(lstatSync(refusedPath, { throwIfNoEntry: false })).toBeUndefined();
  const refusal = await page.evaluate(
    async ({ root, path }) => {
      try {
        await window.electronAPI.fs.writeWorkspaceTextFileAtomic({
          workspaceRoot: root,
          path,
          content: 'NATIVE_SAVE_PARENT_AUTHORITY_CANARY',
          mode: 'create',
        });
        return 'unexpected-write';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    { root: outerRoot, path: refusedPath }
  );
  expect(refusal).toContain('This content change requires one active writable owning project.');
  expect(lstatSync(refusedPath, { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(document.path, 'utf8')).toBe(beforeBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(beforeModified);
  expect(document.commits()).toBe(beforeCommits);

  const expected = await editPrefix(page, document.documentId);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: false });
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
  await expect.poll(document.commits).toBe(beforeCommits + 1);
  expect(
    execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dirname(document.path),
      encoding: 'utf8',
    }).trim()
  ).toBe(document.root);
  await expect.poll(owner).toEqual([
    expect.objectContaining({
      entity_id: document.documentId,
      workspace_root: document.root,
    }),
  ]);

  await page.getByTestId(`tab-${opened.tabId}`).hover();
  await page.getByTestId(`tab-close-${opened.tabId}`).click();
  await expect(page.getByTestId(`tab-${opened.tabId}`)).toHaveCount(0);
  const reopened = await openSequenceDocument(page, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await testInfo.attach('native-nested-owner-save-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      outerRoot,
      owningRoot: document.root,
      outerMountRefusal: admission,
      parentDeclaredWriteRefusal: refusal,
      additionalOwnerCommits: 1,
      sameCanonicalDocumentReopened: true,
    }),
    contentType: 'application/json',
  });
});

test('native Save refuses a retired physical root without recreating its file', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const userData = await noWorkspaceElectronApp.evaluate(({ app }) => app.getPath('userData'));
  expect(document.root.startsWith(`${join(userData, 'managed-workspaces')}/`)).toBe(true);
  const expectedDraft = await editPrefix(page, document.documentId);
  const retiredRoot = `${document.root}-retired-${randomUUID()}`;
  const retiredPath = join(retiredRoot, relative(document.root, document.path));
  expect(lstatSync(retiredRoot, { throwIfNoEntry: false })).toBeUndefined();
  renameSync(document.root, retiredRoot);

  const observed = await Promise.allSettled([
    (async () => {
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByText(/Couldn't save .*Your changes are still open\./)).toBeVisible();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expectedDraft,
        dirty: true,
      });
      expect(lstatSync(document.root, { throwIfNoEntry: false })).toBeUndefined();
      expect(readFileSync(retiredPath, 'utf8')).toBe(document.originalBytes);
      expect(
        Number(
          execFileSync('git', ['rev-list', '--count', 'HEAD'], {
            cwd: retiredRoot,
            encoding: 'utf8',
          }).trim()
        )
      ).toBe(document.originalCommits);
    })(),
  ]);
  const cleanupFailures = await retainAndRestoreSaveRoot({
    root: document.root,
    retiredRoot,
    retainEvidence: async () => {
      const snapshots = [document.path, retiredPath].map((path) => {
        const entry = lstatSync(path, { throwIfNoEntry: false });
        return {
          path,
          present: entry !== undefined,
          file: entry?.isFile() ?? false,
          bytes: entry?.isFile() ? readFileSync(path, 'utf8') : null,
        };
      });
      await testInfo.attach('native-retired-root-save-custody', {
        body: JSON.stringify({ snapshots, originalCommits: document.originalCommits }),
        contentType: 'application/json',
      });
    },
  });
  const failures: unknown[] = [
    ...observed.filter((result) => result.status === 'rejected').map((result) => result.reason),
    ...cleanupFailures,
  ];
  if (failures.length)
    throw new AggregateError(failures, 'Retired-root Save or restoration failed');

  await page.getByTestId('edit-mode-discard-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(document.commits()).toBe(document.originalCommits);
});

test('native committed Save survives an owned restart without another write', async ({
  page,
  relaunchElectron,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await expect.poll(document.commits).toBe(document.originalCommits + 1);
  const savedBytes = readFileSync(document.path, 'utf8');
  expect(parseGenBankFull(savedBytes).sequence).toBe(expected);
  const savedModified = statSync(document.path, { bigint: true }).mtimeNs;

  const restarted = await relaunchElectron();
  await restarted.waitForFunction(() => typeof window.__test?.mountFolderInPlace === 'function');
  await restarted.evaluate(async (root) => {
    const hooks = window.__test;
    if (!hooks) throw new Error('Native workspace loader unavailable after restart');
    await hooks.mountFolderInPlace(root);
  }, document.root);
  const reopened = await openSequenceDocument(restarted, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(restarted, reopened.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await expect(restarted.getByTestId('edit-mode-bar')).toHaveCount(0);
  expect(readFileSync(document.path, 'utf8')).toBe(savedBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(savedModified);
  expect(document.commits()).toBe(document.originalCommits + 1);
  await testInfo.attach('native-committed-save-restart-result', {
    body: JSON.stringify({
      documentId: document.documentId,
      sameCapturedMaterialAfterOwnedRestart: true,
      savedBytesAndModifiedTimeUnchanged: true,
      additionalCommits: 1,
    }),
    contentType: 'application/json',
  });
});

test('native Save keeps the edit bar visible and disabled until its in-flight write settles', async ({
  page,
  electronApp,
}) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await electronApp.evaluate((_, id) => {
    (
      globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge }
    ).__waypointTest.pauseSequenceSaveAfterProductForTest(id);
  }, document.documentId);
  const release = () =>
    electronApp.evaluate(() =>
      (
        globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge }
      ).__waypointTest.releaseSequenceSaveAfterProductForTest()
    );
  const observed = await Promise.allSettled([
    (async () => {
      await page.getByTestId('edit-mode-save-btn').click();
      await expect
        .poll(() =>
          electronApp.evaluate(() =>
            (
              globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge }
            ).__waypointTest.getPausedSequenceSaveProductForTest()
          )
        )
        .toMatchObject({ packageId: document.documentId });
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await expect(page.getByTestId('edit-mode-save-btn')).toBeDisabled();
      await expect(page.getByTestId('edit-mode-discard-btn')).toBeDisabled();
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expected,
        dirty: true,
      });
      await release();
      await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
      expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expected,
        dirty: false,
      });
    })(),
  ]);
  const cleanup = await Promise.allSettled([release()]);
  const failures = [...observed, ...cleanup]
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (failures.length) throw new AggregateError(failures, 'In-flight Save edit bar failed');
});

test('native in-flight Save retains its durable edit through owned writer death and recovers before the next Save', async ({
  page,
  electronApp,
  relaunchElectron,
  userDataProfile,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  expect(realpathSync(userData)).toBe(realpathSync(userDataProfile.path));
  expect(document.root.startsWith(`${join(realpathSync(userData), 'managed-workspaces')}/`)).toBe(
    true
  );
  const packageRoot = dirname(document.path);
  const paths = sequencePackagePaths(packageRoot);
  const originalMarker = readFileSync(paths.metaPath, 'utf8');
  const originalHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: document.root,
    encoding: 'utf8',
  }).trim();
  expect(lstatSync(join(document.root, '.git')).isDirectory()).toBe(true);
  const expected = await editPrefix(page, document.documentId);
  const checksum = (content: string) =>
    `sha256:${createHash('sha256').update(content).digest('hex')}`;
  const captureCheckpoint = async (label: string) => {
    const destination = testInfo.outputPath(label);
    mkdirSync(destination, { recursive: true });
    cpSync(packageRoot, join(destination, 'package'), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    cpSync(join(document.root, '.git'), join(destination, 'git'), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    const entries: Array<{ path: string; sha256: string; bytes: number }> = [];
    const retain = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) retain(path);
        else {
          expect(entry.isFile()).toBe(true);
          const bytes = readFileSync(path);
          entries.push({
            path: relative(destination, path),
            sha256: createHash('sha256').update(bytes).digest('hex'),
            bytes: bytes.length,
          });
        }
      }
    };
    retain(destination);
    const manifest = join(destination, 'custody.json');
    writeFileSync(manifest, JSON.stringify({ label, documentId: document.documentId, entries }));
    await testInfo.attach(`inflight-save-${label}-custody`, {
      path: manifest,
      contentType: 'application/json',
    });
  };
  let interrupted = false;
  const observed = await Promise.allSettled([
    (async () => {
      const workingCopy = join(
        userData,
        'sequence-working-copies',
        `${createHash('sha256').update(document.documentId).digest('hex')}.json`
      );
      const readDraftRecovery = () => {
        try {
          return JSON.parse(readFileSync(workingCopy, 'utf8')) as unknown;
        } catch {
          return null;
        }
      };
      await expect.poll(readDraftRecovery).toMatchObject({
        documentId: document.documentId,
        dirty: true,
        copy: { sequence: { sequence: expected } },
      });
      await testInfo.attach('inflight-save-original-draft-recovery', {
        body: JSON.stringify(await readDraftRecovery()),
        contentType: 'application/json',
      });
      await electronApp.evaluate((_, id) => {
        const bridge = (globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge })
          .__waypointTest;
        bridge.pauseSequenceSaveAfterProductForTest(id);
      }, document.documentId);
      await page.getByTestId('edit-mode-save-btn').click();
      const readCheckpoint = () =>
        electronApp.evaluate(() =>
          (
            globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge }
          ).__waypointTest.getPausedSequenceSaveProductForTest()
        );
      await expect.poll(readCheckpoint).toMatchObject({
        workspaceRoot: document.root,
        packageRoot,
        packageId: document.documentId,
        operationId: expect.any(String),
      });
      const checkpoint = await readCheckpoint();
      if (!checkpoint) throw new Error('Save did not reach its durable product boundary');
      const pendingJournal = JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'));
      expect(pendingJournal).toMatchObject({
        state: 'pending',
        packageId: document.documentId,
        operationId: checkpoint.operationId,
        beforeMarkerContent: originalMarker,
      });
      const durableProduct = readFileSync(document.path, 'utf8');
      expect(parseGenBankFull(durableProduct).sequence).toBe(expected);
      expect(checksum(durableProduct)).toBe(pendingJournal.afterProductSha256);
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
      expect(document.commits()).toBe(document.originalCommits);
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expected,
        dirty: true,
      });
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await captureCheckpoint('before-owned-writer-death');

      const generation = readElectronGeneration(electronApp);
      const child = electronApp.process();
      if (!generation?.main)
        throw new Error('Save interruption has no retained main-process birth');
      expect(generation.child).toBe(child);
      expect(generation.ownerPid).toBe(process.pid);
      expect(realpathSync(generation.declaredProfile ?? '')).toBe(
        realpathSync(userDataProfile.path)
      );
      const census = await readE2eProcessCensus();
      const main = census.find((row) => row.pid === child.pid);
      expect(main).toMatchObject({
        pid: generation.main.pid,
        startedAt: generation.main.startedAt,
        pgid: generation.main.pgid,
      });
      const known = [...generation.known.values()];
      const current = census.filter((row) => generation.known.has(row.pid));
      for (const row of current) {
        expect(row.startedAt).toBe(generation.known.get(row.pid)?.startedAt);
        expect(row.pgid).toBe(generation.known.get(row.pid)?.pgid);
      }
      await testInfo.attach('inflight-save-owned-process-custody', {
        body: JSON.stringify({
          platform: process.platform,
          sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: testInfo.config.rootDir,
            encoding: 'utf8',
          }).trim(),
          profile: userDataProfile.path,
          main: generation.main,
          known,
          current,
          groups: [...generation.groups],
          completeHistoricalAncestryClaimed: false,
        }),
        contentType: 'application/json',
      });
      await finishElectronBrowserTrace(electronApp, true);
      const liveMain = (await readE2eProcessCensus()).find((row) => row.pid === child.pid);
      expect(liveMain).toMatchObject({
        pid: generation.main.pid,
        startedAt: generation.main.startedAt,
        pgid: generation.main.pgid,
      });
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      expect(child.kill('SIGKILL')).toBe(true);
      interrupted = true;
      await closeAndVerifyExited(electronApp);
      expect(readElectronGeneration(electronApp)?.state).toBe('released');
      await captureCheckpoint('after-owned-writer-death');
      expect(readFileSync(document.path, 'utf8')).toBe(durableProduct);
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
      expect(
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: document.root, encoding: 'utf8' }).trim()
      ).toBe(originalHead);
      expect(readDraftRecovery()).toMatchObject({
        documentId: document.documentId,
        dirty: true,
        copy: { sequence: { sequence: expected } },
      });

      const restartedApp = await relaunchElectron(undefined, 'app');
      const restarted = await restartedApp.firstWindow();
      await restarted.waitForLoadState('domcontentloaded');
      await restarted.waitForFunction(
        () => typeof window.__test?.mountFolderInPlace === 'function'
      );
      await restarted.evaluate(
        async (root) => window.__test?.mountFolderInPlace(root),
        document.root
      );
      await restarted.evaluate(
        (root) => window.__test.waitForWorkspaceReconcileIdle(root),
        document.root
      );
      const reopened = await openSequenceDocument(restarted, document.path);
      expect(reopened.documentId).toBe(document.documentId);
      await expect
        .poll(() => documentState(restarted, reopened.documentId))
        .toEqual({ sequence: expected, dirty: false });
      expect(readFileSync(document.path, 'utf8')).toBe(durableProduct);
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
      expect(JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'))).toEqual(pendingJournal);
      execFileSync('git', ['merge-base', '--is-ancestor', originalHead, 'HEAD'], {
        cwd: document.root,
      });
      const recoveryOffer = restarted
        .getByTestId('toast-warning')
        .filter({ hasText: 'has an unsaved native draft from an earlier session.' });
      await expect(recoveryOffer).toBeVisible();
      await recoveryOffer.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(recoveryOffer).toHaveCount(0);
      await expect
        .poll(() => documentState(restarted, reopened.documentId))
        .toEqual({ sequence: expected, dirty: false });
      expect(readFileSync(document.path, 'utf8')).toBe(durableProduct);
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
      expect(JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'))).toEqual(pendingJournal);
      const reopenedCommits = document.commits();
      const nextExpected = `G${expected}`;
      await restarted.getByTestId('sequence-edit-button').click();
      await expect(restarted.getByTestId('edit-mode-bar')).toBeVisible();
      await restarted.keyboard.press('Home');
      await restarted.keyboard.type('G');
      await expect
        .poll(() => documentState(restarted, reopened.documentId))
        .toEqual({ sequence: nextExpected, dirty: true });
      await restarted.getByTestId('edit-mode-save-btn').click();
      await expect(restarted.getByTestId('edit-mode-bar')).toBeHidden();
      await expect
        .poll(() => documentState(restarted, reopened.documentId))
        .toEqual({ sequence: nextExpected, dirty: false });
      await restarted.evaluate(
        (root) => window.__test.waitForWorkspaceReconcileIdle(root),
        document.root
      );
      expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(nextExpected);
      const marker = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
      const history = (ownedPaths: string[] = []) =>
        execFileSync('git', ['log', '--format=%H', `${originalHead}..HEAD`, '--', ...ownedPaths], {
          cwd: document.root,
          encoding: 'utf8',
        })
          .trim()
          .split(/\s+/)
          .filter(Boolean);
      const markerCommits = history([relative(document.root, paths.metaPath)]);
      await testInfo.attach('inflight-save-workspace-and-package-history', {
        body: JSON.stringify({
          originalHead,
          originalWorkspaceCommits: document.originalCommits,
          reopenedWorkspaceCommits: reopenedCommits,
          finalWorkspaceCommits: document.commits(),
          completedPackageCommits: markerCommits,
          workspaceCommits: history().map((oid) => ({
            oid,
            subject: execFileSync('git', ['show', '-s', '--format=%s', oid], {
              cwd: document.root,
              encoding: 'utf8',
            }).trim(),
            paths: execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', oid], {
              cwd: document.root,
              encoding: 'utf8',
            })
              .trim()
              .split('\n')
              .filter(Boolean),
          })),
        }),
        contentType: 'application/json',
      });
      expect(markerCommits).toHaveLength(1);
      const [saveCommit] = markerCommits;
      if (!saveCommit) throw new Error('The completed Save has no package commit');
      const savedBlob = (path: string) =>
        execFileSync('git', ['show', `${saveCommit}:${relative(document.root, path)}`], {
          cwd: document.root,
          encoding: 'utf8',
        });
      expect(savedBlob(document.path)).toBe(readFileSync(document.path, 'utf8'));
      expect(savedBlob(paths.metaPath)).toBe(readFileSync(paths.metaPath, 'utf8'));
      expect(JSON.parse(savedBlob(paths.revisionJournalPath))).toMatchObject({
        state: 'complete',
        revisionId: marker.versionHistory.headId,
      });
      const recovered = marker.versionHistory.revisions.filter(
        (revision) => revision.operationId === pendingJournal.operationId
      );
      expect(recovered).toHaveLength(1);
      const [recoveredRevision] = recovered;
      if (!recoveredRevision) throw new Error('The interrupted Save revision was not recovered');
      expect(
        readFileSync(
          fromPackageRelative(recoveredRevision.productSnapshot.path, packageRoot),
          'utf8'
        )
      ).toBe(durableProduct);
      const head = marker.versionHistory.revisions.find(
        (revision) => revision.id === marker.versionHistory.headId
      );
      expect(head?.parentId).toBe(recoveredRevision.id);
      expect(JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'))).toMatchObject({
        state: 'complete',
        revisionId: marker.versionHistory.headId,
      });
      expect(
        execFileSync('git', ['show', `HEAD:${relative(document.root, document.path)}`], {
          cwd: document.root,
          encoding: 'utf8',
        })
      ).toBe(readFileSync(document.path, 'utf8'));
    })(),
  ]);
  const cleanup = await Promise.allSettled([
    captureCheckpoint('final-observed-state'),
    interrupted
      ? Promise.resolve()
      : electronApp.evaluate(() =>
          (
            globalThis as unknown as { __waypointTest: SequenceSaveInterruptionBridge }
          ).__waypointTest.releaseSequenceSaveAfterProductForTest()
        ),
  ]);
  const failures = [...observed, ...cleanup]
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (failures.length)
    throw new AggregateError(failures, 'In-flight Save or evidence retention failed');
});

test('native empty Save reopens the same document and Discard restores its empty baseline', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: '', dirty: true });
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: '', dirty: false });
  await expect.poll(() => parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe('');
  await expect.poll(document.commits).toBe(document.originalCommits + 1);
  const emptyBytes = readFileSync(document.path, 'utf8');
  const emptyModified = statSync(document.path, { bigint: true }).mtimeNs;
  await page.getByTestId(`tab-${document.tabId}`).hover();
  await page.getByTestId(`tab-close-${document.tabId}`).click();
  await expect(page.getByTestId(`tab-${document.tabId}`)).toHaveCount(0);
  const reopened = await openSequenceDocument(page, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: '', dirty: false });
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  const entryPane = page.getByTestId('sequence-scroll-container');
  await expect(entryPane).toBeVisible();
  await expect(page.getByTestId('empty-sequence-entry-cue')).toBeVisible();
  await testInfo.attach('native-empty-entry-before-typing', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('native-empty-entry-geometry', {
    body: JSON.stringify(
      await page.evaluate(() => {
        return [
          'sequence-viewer-container',
          'sequence-scroll-container',
          'sequence-canvas-interactive',
        ].map((testId) => {
          const element = document.querySelector(`[data-testid="${testId}"]`);
          if (!element) return { testId, missing: true };
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + 12, rect.y + 12);
          return {
            testId,
            rect: rect.toJSON(),
            hitAtOriginalCanvasOffset: hit?.outerHTML.slice(0, 400),
            overflow: getComputedStyle(element).overflow,
          };
        });
      })
    ),
    contentType: 'application/json',
  });
  await entryPane.click({ position: { x: 100, y: 50 } });
  await page.keyboard.type('A');
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: 'A', dirty: true });
  await page.getByTestId('edit-mode-discard-btn').click();
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: '', dirty: false });
  expect(readFileSync(document.path, 'utf8')).toBe(emptyBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(emptyModified);
  expect(document.commits()).toBe(document.originalCommits + 1);
  await page.getByTestId(`tab-${reopened.tabId}`).hover();
  await page.getByTestId(`tab-close-${reopened.tabId}`).click();
  await expect(page.getByTestId(`tab-${reopened.tabId}`)).toHaveCount(0);
  await expect(page.getByLabel('Do you want to save changes?')).toHaveCount(0);
  const restored = await openSequenceDocument(page, document.path);
  expect(restored.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, restored.documentId))
    .toEqual({ sequence: '', dirty: false });
  await testInfo.attach('native-empty-save-discard-result', {
    body: JSON.stringify({
      documentId: restored.documentId,
      emptyRevisionSavedAndReopened: true,
      discardedBackToEmptyBaseline: true,
      emptyFileBytesAndModifiedTimeRetained: true,
      additionalCommits: 1,
    }),
    contentType: 'application/json',
  });
});

test('native write denial retains the exact draft and keyboard Save retries it', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await page.mouse.move(0, 0);
  await page.getByTestId('deep-share-button').hover();
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Sign in before creating a Deep Share.' })
  ).toBeVisible();
  const folder = dirname(document.path);
  const mode = statSync(folder).mode & 0o777;
  chmodSync(folder, 0o500);
  try {
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByText(/Couldn't save .*Your changes are still open\./)).toBeVisible();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    expect(await documentState(page, document.documentId)).toEqual({
      sequence: expected,
      dirty: true,
    });
  } finally {
    chmodSync(folder, mode);
  }
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(document.commits()).toBe(document.originalCommits);
  await page.keyboard.press('ControlOrMeta+s');
  await expect
    .poll(() => documentState(page, document.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await expect(page.getByText(/Couldn't save .*Your changes are still open\./)).toHaveCount(0);
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
  await expect.poll(document.commits).toBe(document.originalCommits + 1);
  expect(await documentState(page, document.documentId)).toEqual({
    sequence: expected,
    dirty: false,
  });
  await page.getByTestId(`tab-${document.tabId}`).hover();
  await page.getByTestId(`tab-close-${document.tabId}`).click();
  await expect(page.getByTestId(`tab-${document.tabId}`)).toHaveCount(0);
  const reopened = await openSequenceDocument(page, document.path);
  expect(reopened.documentId).toBe(document.documentId);
  await expect
    .poll(() => documentState(page, reopened.documentId))
    .toEqual({ sequence: expected, dirty: false });
  await testInfo.attach('native-denial-retry-result', {
    body: JSON.stringify({
      documentId: reopened.documentId,
      modeRestored: (statSync(folder).mode & 0o777) === mode,
      exactDraftRetained: true,
      exactSameDocumentReopened: true,
      additionalCommits: document.commits() - document.originalCommits,
    }),
    contentType: 'application/json',
  });
});

for (const choice of ['Save', "Don't Save", 'Cancel'] as const) {
  test(`native close ${choice} preserves the intended sequence revision`, async ({
    noWorkspacePage: page,
  }, testInfo) => {
    const document = await openManagedDocument(page);
    const edited = await editPrefix(page, document.documentId);
    expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
    await page.getByTestId(`tab-${document.tabId}`).hover();
    await page.getByTestId(`tab-close-${document.tabId}`).click();
    const dialog = page.getByLabel('Do you want to save changes?');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: choice, exact: true }).click();
    const expected = choice === 'Save' ? edited : sequence.sequence;
    if (choice === 'Cancel') {
      await expect(page.getByTestId(`tab-${document.tabId}`)).toBeVisible();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: edited,
        dirty: true,
      });
      await page.getByTestId('edit-mode-discard-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: sequence.sequence,
        dirty: false,
      });
      await page.getByTestId(`tab-${document.tabId}`).hover();
      await page.getByTestId(`tab-close-${document.tabId}`).click();
    }
    await expect(page.getByTestId(`tab-${document.tabId}`)).toHaveCount(0);
    const saved = readFileSync(document.path, 'utf8');
    expect(parseGenBankFull(saved).sequence).toBe(expected);
    if (choice !== 'Save') expect(saved).toBe(document.originalBytes);
    await expect
      .poll(document.commits)
      .toBe(document.originalCommits + (choice === 'Save' ? 1 : 0));
    const reopened = await openSequenceDocument(page, document.path);
    expect(reopened.documentId).toBe(document.documentId);
    await expect
      .poll(() => documentState(page, reopened.documentId))
      .toEqual({ sequence: expected, dirty: false });
    await testInfo.attach('native-close-result', {
      body: JSON.stringify({
        choice,
        documentId: reopened.documentId,
        exactRevisionReopened: true,
        additionalCommits: document.commits() - document.originalCommits,
      }),
      contentType: 'application/json',
    });
  });
}

test('native undo remains clean after acknowledged Save All without changing saved files', async ({
  noWorkspacePage: page,
}, testInfo) => {
  const document = await openManagedDocument(page);
  const originalModified = statSync(document.path, { bigint: true }).mtimeNs;
  const expected = `${sequence.sequence.slice(0, 1)}A${sequence.sequence.slice(1)}`;
  const nativeState = () =>
    page.evaluate(
      (documentId) =>
        window.electronAPI.fs.sequenceDocument({
          documentId,
          projection: 'document',
          operation: {
            kind: 'inspect',
            start: 0,
            limit: 10000,
            annotationOffset: 0,
            annotationLimit: 200,
          },
        }),
      document.documentId
    );
  const projectedState = () =>
    page.evaluate((id) => {
      const store = window.__test?.getSequenceStore();
      if (!store) throw new Error('The native sequence client is unavailable.');
      return {
        sequence: store.sequences[id]?.sequence,
        version: store.sequenceVersions[id],
        savedVersion: store.savedVersions[id],
        dirty: Boolean(store.dirtyPaths[id]),
      };
    }, document.documentId);
  const saveAll = () =>
    page.evaluate(() => window.electronAPI.fs.settleDirtyDocuments({ action: 'save' }));
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('A');
  await expect
    .poll(async () => {
      const native = await nativeState();
      return { sequence: native.copy?.sequence.sequence, dirty: native.dirty };
    })
    .toEqual({ sequence: expected, dirty: true });
  const edited = await nativeState();
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => {
      const native = await nativeState();
      return { sequence: native.copy?.sequence.sequence, dirty: native.dirty };
    })
    .toEqual({ sequence: sequence.sequence, dirty: false });
  const undone = await nativeState();
  const settled = await saveAll();
  const projected = await projectedState();
  await testInfo.attach('acknowledged-native-undo-and-projection', {
    body: JSON.stringify({ edited, undone, settled, projected }, null, 2),
    contentType: 'application/json',
  });
  expect(settled).toEqual({ action: 'save', settled: [], failures: [], remaining: [] });
  expect(undone.version).toBeGreaterThan(edited.version);
  expect(undone.dirty).toBe(false);
  expect(projected.sequence).toBe(sequence.sequence);
  expect(projected.version).toBe(undone.version);
  expect(projected.version).toBeGreaterThan(projected.savedVersion!);
  expect(projected.dirty).toBe(false);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await saveAll()).toEqual({ action: 'save', settled: [], failures: [], remaining: [] });
  expect(await documentState(page, document.documentId)).toEqual({
    sequence: sequence.sequence,
    dirty: false,
  });
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(readFileSync(document.path, 'utf8')).toBe(document.originalBytes);
  expect(statSync(document.path, { bigint: true }).mtimeNs).toBe(originalModified);
  expect(document.commits()).toBe(document.originalCommits);
});
