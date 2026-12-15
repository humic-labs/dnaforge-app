// @electron-lane macos-gpu
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { ElectronApplication, Page, TestInfo } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import type { SequenceSaveProductCheckpoint } from '../../apps/desktop/src/main/sequence-save-publication-test-seam';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { openSequenceDocument } from './electron-fixtures';
import { enterSequenceEditMode } from './fixtures/editable-sequence';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import {
  expect,
  nativeWorkflowResult,
  test,
  workflowConsent,
} from './helpers/native-workflow-telemetry';

const content = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const sequence = parseGenBankFull(content);
type PhysicalDocument = { root: string; path: string; packageRoot: string };

function git(document: PhysicalDocument, ...args: string[]): string {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: document.root,
    encoding: 'utf8',
  });
}

async function retainMaterial(testInfo: TestInfo, document: PhysicalDocument, label: string) {
  const destination = testInfo.outputPath(label);
  expect(lstatSync(destination, { throwIfNoEntry: false })).toBeUndefined();
  mkdirSync(destination, { recursive: true });
  const files: Array<{ path: string; sha256: string; bytes: number; mtimeNs: string }> = [];
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        expect(entry.isFile()).toBe(true);
        const bytes = readFileSync(path);
        files.push({
          path: relative(document.packageRoot, path),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          bytes: bytes.length,
          mtimeNs: statSync(path, { bigint: true }).mtimeNs.toString(),
        });
      }
    }
  };
  visit(document.packageRoot);
  const state = {
    files,
    git: {
      head: git(document, 'rev-parse', 'HEAD').trim(),
      commits: Number(git(document, 'rev-list', '--count', 'HEAD').trim()),
      status: git(document, 'status', '--porcelain=v1', '-z'),
    },
  };
  cpSync(document.packageRoot, join(destination, 'package'), {
    recursive: true,
    preserveTimestamps: true,
    errorOnExist: true,
    force: false,
  });
  const gitDirectory = join(document.root, '.git');
  expect(lstatSync(gitDirectory).isDirectory()).toBe(true);
  cpSync(gitDirectory, join(destination, 'git'), {
    recursive: true,
    preserveTimestamps: true,
    errorOnExist: true,
    force: false,
  });
  const path = join(destination, 'state.json');
  writeFileSync(path, JSON.stringify(state), { flag: 'wx' });
  await testInfo.attach(`root-change-${label}`, { path, contentType: 'application/json' });
  return state;
}

async function setupDocuments(page: Page, testInfo: TestInfo) {
  const sourceRoot = '/mock/test/workspace/pending-root-source';
  const otherRoot = '/mock/test/workspace/pending-root-other';
  const sourceName = `Pending Save source ${randomUUID()}`;
  const otherName = `Pending Save other ${randomUUID()}`;
  const scenario: AppScenario = {
    dev: { scenarioId: `save-root-change-${randomUUID()}`, initializeGit: true },
    workspace: {
      folders: [
        { path: sourceRoot, name: sourceName },
        { path: otherRoot, name: otherName },
      ],
      selectedPath: `${sourceRoot}/source.gb`,
    },
    files: { [`${sourceRoot}/source.gb`]: content, [`${otherRoot}/source.gb`]: content },
    sequences: {
      'fixture:source': { ...sequence, id: 'fixture:source' },
      'fixture:other': { ...sequence, id: 'fixture:other' },
    },
    sequenceSources: {
      'fixture:source': { sourcePath: `${sourceRoot}/source.gb`, name: 'Source' },
      'fixture:other': { sourcePath: `${otherRoot}/source.gb`, name: 'Other' },
    },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label: 'Source',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:source' },
        },
        {
          type: 'sequence',
          entityId: 'fixture:other',
          label: 'Other',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:other' },
        },
      ],
      activeTabIndex: 0,
      layout: 'single',
    },
  };
  await page.waitForFunction(
    () => typeof window.__scenarios?.applyScenarioDev === 'function' && Boolean(window.__test)
  );
  await page.evaluate(async (input) => window.__scenarios?.applyScenarioDev(input), scenario);
  const physical = async (name: string, label: string): Promise<PhysicalDocument> => {
    const root = (await mountedScenarioFolder(page, name)).path;
    await page.evaluate((path) => window.__test.waitForWorkspaceReconcileIdle(path), root);
    const products = (folder: string): string[] =>
      readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name.startsWith('.')) return [];
        const path = join(folder, entry.name);
        return entry.isDirectory()
          ? products(path)
          : entry.isFile() && entry.name.endsWith('.gb')
            ? [path]
            : [];
      });
    const matches = products(root).filter(
      (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sequence.sequence
    );
    expect(matches).toHaveLength(1);
    const [path] = matches;
    if (!path) throw new Error('Pending-root fixture has no managed sequence product');
    const document = { root, path, packageRoot: dirname(path) };
    await retainMaterial(testInfo, document, `${label}-setup`);
    return document;
  };
  const source = await physical(sourceName, 'source');
  const other = await physical(otherName, 'other');
  return {
    source: { ...source, ...(await openSequenceDocument(page, source.path)) },
    other: { ...other, ...(await openSequenceDocument(page, other.path)) },
  };
}

async function modelState(page: Page, documentId: string) {
  return page.evaluate((id) => {
    const store = window.__test.getSequenceStore();
    return {
      sequence: store.sequences[id]?.sequence,
      savedSequence: store.savedSequences[id]?.sequence,
      revision: store.sequenceVersions[id],
      savedRevision: store.savedVersions[id],
      dirty: store.isDirty(id),
      pendingBindings: store.drafts[id]?.pendingPrimerBindings ?? [],
    };
  }, documentId);
}

async function prepareNativeBaseline(
  page: Page,
  document: PhysicalDocument & { tabId: string; documentId: string },
  testInfo: TestInfo
) {
  await page.getByTestId(`tab-${document.tabId}`).click();
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.type('C');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => modelState(page, document.documentId))
    .toMatchObject({ sequence: `C${sequence.sequence}`, dirty: false });
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), document.root);
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Backspace');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => modelState(page, document.documentId))
    .toMatchObject({
      sequence: sequence.sequence,
      savedSequence: sequence.sequence,
      dirty: false,
    });
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), document.root);
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(sequence.sequence);
  await retainMaterial(testInfo, document, 'source-stamped-baseline');
}

async function pauseControl(
  app: ElectronApplication,
  action: 'arm' | 'read' | 'release',
  documentId: string
): Promise<SequenceSaveProductCheckpoint | null> {
  return app.evaluate(
    (_, input) => {
      const bridge: unknown = Reflect.get(globalThis, '__waypointTest');
      if (typeof bridge !== 'object' || bridge === null)
        throw new Error('Owned Save publication bridge is unavailable');
      const name =
        input.action === 'arm'
          ? 'pauseSequenceSaveAfterProductForTest'
          : input.action === 'read'
            ? 'getPausedSequenceSaveProductForTest'
            : 'releaseSequenceSaveAfterProductForTest';
      const operation: unknown = Reflect.get(bridge, name);
      if (typeof operation !== 'function')
        throw new Error('Owned Save publication phase is unavailable');
      const checkpoint: unknown = operation(input.documentId);
      if (input.action !== 'read' || checkpoint === null) return null;
      if (
        typeof checkpoint !== 'object' ||
        !('workspaceRoot' in checkpoint) ||
        typeof checkpoint.workspaceRoot !== 'string' ||
        !('packageRoot' in checkpoint) ||
        typeof checkpoint.packageRoot !== 'string' ||
        !('packageId' in checkpoint) ||
        typeof checkpoint.packageId !== 'string' ||
        !('operationId' in checkpoint) ||
        typeof checkpoint.operationId !== 'string'
      )
        throw new Error('Owned Save publication checkpoint is malformed');
      return {
        workspaceRoot: checkpoint.workspaceRoot,
        packageRoot: checkpoint.packageRoot,
        packageId: checkpoint.packageId,
        operationId: checkpoint.operationId,
      };
    },
    { action, documentId }
  );
}

test('native pending Save preserves its captured root and newer revision after project replacement', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: app,
  workflowCollector: collector,
}, testInfo) => {
  const { source, other } = await setupDocuments(page, testInfo);
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  for (const document of [source, other])
    expect(document.root.startsWith(`${join(userData, 'managed-workspaces')}/`)).toBe(true);
  expect(source.documentId).not.toBe(other.documentId);
  await prepareNativeBaseline(page, source, testInfo);
  await page.getByTestId(`tab-${other.tabId}`).click();
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.type('GC');
  const otherDraft = await modelState(page, other.documentId);
  expect(otherDraft).toMatchObject({
    sequence: `GC${sequence.sequence}`,
    savedSequence: sequence.sequence,
    dirty: true,
  });
  await page.getByTestId(`tab-${source.tabId}`).click();
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.type('AT');
  const firstCapture = await page.evaluate(
    (id) => window.__test.getSequenceStore().captureForSave(id),
    source.documentId
  );
  if (!firstCapture) throw new Error('Pending-root Save has no captured source revision');
  expect(firstCapture.sequence.sequence).toBe(`AT${sequence.sequence}`);
  expect(
    firstCapture.sequence.annotations.every((annotation) =>
      Boolean(annotation.qualifiers?.dnaforge_ann_id?.[0])
    )
  ).toBe(true);
  const paths = sequencePackagePaths(source.packageRoot);
  const originalMarker = readFileSync(paths.metaPath, 'utf8');
  const originalHead = git(source, 'rev-parse', 'HEAD').trim();
  const originalOtherBytes = readFileSync(other.path, 'utf8');
  await workflowConsent(page);
  await collector.waitForTrafficQuiet();
  const after = collector.cursor();
  let released = false;
  const observed = await Promise.allSettled([
    (async () => {
      await pauseControl(app, 'arm', source.documentId);
      await page.getByTestId('edit-mode-save-btn').click();
      await expect
        .poll(() => pauseControl(app, 'read', source.documentId))
        .toMatchObject({
          workspaceRoot: source.root,
          packageRoot: source.packageRoot,
          packageId: source.documentId,
          operationId: expect.any(String),
        });
      const checkpoint = await pauseControl(app, 'read', source.documentId);
      if (!checkpoint) throw new Error('Pending-root Save did not reach durable publication');
      const firstProduct = readFileSync(source.path, 'utf8');
      const pendingJournal = JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'));
      expect(parseGenBankFull(firstProduct).sequence).toBe(firstCapture.sequence.sequence);
      expect(pendingJournal).toMatchObject({
        state: 'pending',
        packageId: source.documentId,
        operationId: checkpoint.operationId,
        beforeMarkerContent: originalMarker,
        afterProductSha256: `sha256:${createHash('sha256').update(firstProduct).digest('hex')}`,
      });
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
      expect(git(source, 'rev-parse', 'HEAD').trim()).toBe(originalHead);
      await retainMaterial(testInfo, source, 'source-durable-product');
      expect(
        await page.evaluate(
          (id) => window.__test.isSequenceEditorInputFrozen(id),
          source.documentId
        )
      ).toBe(false);
      await page.evaluate(
        (id) => window.__test.getSequenceStore().dispatchEdit(id, { type: 'INSERT', text: 'G' }),
        source.documentId
      );
      const newerSource = await modelState(page, source.documentId);
      expect(newerSource).toMatchObject({
        sequence: `ATG${sequence.sequence}`,
        savedSequence: sequence.sequence,
        dirty: true,
      });
      expect(newerSource.revision).toBeGreaterThan(firstCapture.revision);
      await page.getByTestId(`tab-${other.tabId}`).click();
      const replaced = await page.evaluate(async (root) => {
        const bridge: unknown = window.__test;
        if (typeof bridge !== 'object' || bridge === null)
          throw new Error('Product project loader is unavailable');
        const open: unknown = Reflect.get(bridge, 'openProjectSourceForTest');
        if (typeof open !== 'function')
          throw new Error('Product project loader entrypoint is unavailable');
        const result: unknown = await open(
          { kind: 'local-folder', path: root },
          { inPlace: true, makeCurrent: true, replaceCurrent: true, telemetrySource: 'e2e' }
        );
        if (typeof result !== 'boolean')
          throw new Error('Product project replacement has no verdict');
        return result;
      }, other.root);
      expect(replaced).toBe(true);
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__workspaceStore
              .getState()
              .folders.filter((folder) => !folder.pinned)
              .map((folder) => folder.path)
          )
        )
        .toEqual([other.root]);
      await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), other.root);
      const currentPath = await page.evaluate(() =>
        window.electronAPI.db.select<{ value: string }[]>(
          'SELECT value FROM settings WHERE key = ?',
          ['current_workspace_path']
        )
      );
      expect(currentPath).toEqual([{ value: other.root }]);
      expect(await modelState(page, source.documentId)).toEqual(newerSource);
      expect(await modelState(page, other.documentId)).toEqual(otherDraft);
      expect(readFileSync(source.path, 'utf8')).toBe(firstProduct);
      expect(await pauseControl(app, 'read', source.documentId)).toEqual(checkpoint);
      const otherBeforeRelease = await retainMaterial(testInfo, other, 'other-before-release');
      await retainMaterial(testInfo, source, 'source-after-root-change');
      await testInfo.attach('root-change-before-release', {
        body: JSON.stringify({
          checkpoint,
          firstCapture,
          pendingJournal,
          newerSource,
          otherDraft,
          replaced,
          mountedRoots: [other.root],
          legacyCurrentPath: currentPath,
        }),
        contentType: 'application/json',
      });
      await pauseControl(app, 'release', source.documentId);
      released = true;
      const terminal = await nativeWorkflowResult(collector, after, {
        workflow: 'content',
        action: 'save',
      });
      expect(terminal).toMatchObject({
        workflow_status: 'saved',
        record_write_status: 'written',
        record_history_status: 'committed',
        record_projection_status: 'ready',
        state_revision: newerSource.revision,
        value_delivered: true,
      });
      await expect
        .poll(() => modelState(page, source.documentId))
        .toMatchObject({
          sequence: newerSource.sequence,
          savedSequence: newerSource.sequence,
          revision: newerSource.revision,
          savedRevision: newerSource.revision,
          dirty: false,
          pendingBindings: [],
        });
      expect(await modelState(page, other.documentId)).toEqual(otherDraft);
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect(readFileSync(other.path, 'utf8')).toBe(originalOtherBytes);
      expect(await retainMaterial(testInfo, other, 'other-after-source-save')).toEqual(
        otherBeforeRelease
      );
      const finalProduct = readFileSync(source.path, 'utf8');
      expect(parseGenBankFull(finalProduct).sequence).toBe(newerSource.sequence);
      const marker = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
      const captured = marker.versionHistory.revisions.filter(
        (revision) => revision.operationId === checkpoint.operationId
      );
      expect(captured).toHaveLength(1);
      const [firstRevision] = captured;
      if (!firstRevision) throw new Error('Captured source publication is missing');
      expect(
        readFileSync(
          fromPackageRelative(firstRevision.productSnapshot.path, source.packageRoot),
          'utf8'
        )
      ).toBe(firstProduct);
      const head = marker.versionHistory.revisions.find(
        (revision) => revision.id === marker.versionHistory.headId
      );
      expect(head?.id).not.toBe(firstRevision.id);
      expect(head?.parentId).toBe(firstRevision.id);
      if (!head) throw new Error('Newer source publication is missing');
      expect(
        readFileSync(fromPackageRelative(head.productSnapshot.path, source.packageRoot), 'utf8')
      ).toBe(finalProduct);
      expect(JSON.parse(readFileSync(paths.revisionJournalPath, 'utf8'))).toMatchObject({
        state: 'complete',
        revisionId: head.id,
      });
      const markerCommits = git(
        source,
        'log',
        '--format=%H',
        `${originalHead}..HEAD`,
        '--',
        relative(source.root, paths.metaPath)
      )
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      expect(markerCommits).toHaveLength(1);
      const [commit] = markerCommits;
      if (!commit) throw new Error('Captured source package has no completed Git publication');
      for (const path of [
        source.path,
        paths.metaPath,
        paths.revisionJournalPath,
        fromPackageRelative(firstRevision.productSnapshot.path, source.packageRoot),
        fromPackageRelative(head.productSnapshot.path, source.packageRoot),
      ])
        expect(git(source, 'show', `${commit}:${relative(source.root, path)}`)).toBe(
          readFileSync(path, 'utf8')
        );
      await testInfo.attach('root-change-save-result', {
        body: JSON.stringify({
          sourceDocumentId: source.documentId,
          otherDocumentId: other.documentId,
          capturedRevision: firstCapture.revision,
          finalSource: await modelState(page, source.documentId),
          otherDraft: await modelState(page, other.documentId),
          terminal,
          capturedPackageRevision: firstRevision.id,
          finalPackageRevision: head.id,
          completedPackageCommits: markerCommits,
          rawWorkspaceCommits: git(source, 'log', '--format=%H %s', `${originalHead}..HEAD`),
        }),
        contentType: 'application/json',
      });
    })(),
  ]);
  const failures: unknown[] = observed
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (!released) {
    try {
      await pauseControl(app, 'release', source.documentId);
    } catch (error) {
      failures.push(error);
    }
  }
  const finalCustody: Array<[string, PhysicalDocument]> = [
    ['source-final-custody', source],
    ['other-final-custody', other],
  ];
  for (const [label, document] of finalCustody) {
    try {
      await retainMaterial(testInfo, document, label);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Pending-root Save and evidence retention failed');
});
