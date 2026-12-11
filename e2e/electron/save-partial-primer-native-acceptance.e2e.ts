// @electron-lane macos-gpu
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { parseGenBankFull, type Annotation } from '@waypoint/sequence-utils';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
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
import { jsonAttachment } from '../helpers/test-attachments';
import { waitForWorkspaceReconciliation } from './helpers/renderer-workspace-mount';

const content = readFileSync('test-fixtures/sequences/linear/sfgfp-cds.gb', 'utf8');
const baseline = parseGenBankFull(content);
const fragment = parseGenBankFull(readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8'))
  .sequence.slice(0, 40)
  .toUpperCase();
type PhysicalDocument = { root: string; path: string; packageRoot: string };
type PrimerFixture = { id: string; path: string; folder: string; sequence: string };
type BindingRow = {
  id: string;
  primer_id: string;
  binding_start: number;
  binding_end: number;
  strand: number;
};
type Intent = { pendingId: string; primerId: string; bindingId: string };

function primerReceipt(content: string): { artifactRevision: number; bindings: unknown[] } {
  const value: unknown = JSON.parse(content);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('artifactRevision' in value) ||
    typeof value.artifactRevision !== 'number' ||
    !Number.isSafeInteger(value.artifactRevision) ||
    !('bindings' in value) ||
    !Array.isArray(value.bindings)
  )
    throw new Error('Native primer receipt has no valid revision or binding array');
  return { artifactRevision: value.artifactRevision, bindings: value.bindings };
}

function git(document: PhysicalDocument, ...args: string[]) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: document.root,
    encoding: 'utf8',
  });
}

async function retain(
  testInfo: TestInfo,
  document: PhysicalDocument,
  primers: PrimerFixture[],
  label: string
) {
  const destination = testInfo.outputPath(label);
  expect(lstatSync(destination, { throwIfNoEntry: false })).toBeUndefined();
  mkdirSync(destination, { recursive: true });
  const files: Array<{
    path: string;
    copy: string;
    sha256: string;
    bytes: number;
    mtimeNs: string;
  }> = [];
  const keep = (path: string, copy: string) => {
    const bytes = readFileSync(path);
    files.push({
      path: relative(document.root, path),
      copy,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      mtimeNs: statSync(path, { bigint: true }).mtimeNs.toString(),
    });
  };
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        expect(entry.isFile()).toBe(true);
        keep(path, join('package', relative(document.packageRoot, path)));
      }
    }
  };
  visit(document.packageRoot);
  cpSync(document.packageRoot, join(destination, 'package'), {
    recursive: true,
    preserveTimestamps: true,
    force: false,
    errorOnExist: true,
  });
  mkdirSync(join(destination, 'primers'));
  for (const primer of primers) {
    const copy = join('primers', `${primer.id}.json`);
    keep(primer.path, copy);
    cpSync(primer.path, join(destination, copy), {
      preserveTimestamps: true,
      force: false,
      errorOnExist: true,
    });
  }
  expect(lstatSync(join(document.root, '.git')).isDirectory()).toBe(true);
  cpSync(join(document.root, '.git'), join(destination, 'git'), {
    recursive: true,
    preserveTimestamps: true,
    force: false,
    errorOnExist: true,
  });
  const state = {
    files,
    git: {
      head: git(document, 'rev-parse', 'HEAD').trim(),
      commits: Number(git(document, 'rev-list', '--count', 'HEAD').trim()),
      status: git(document, 'status', '--porcelain=v1', '-z'),
    },
    primerParentModes: primers.map((primer) => ({
      path: relative(document.root, primer.folder),
      mode: statSync(primer.folder).mode & 0o777,
    })),
  };
  const path = join(destination, 'state.json');
  writeFileSync(path, JSON.stringify(state), { flag: 'wx' });
  await testInfo.attach(`partial-primer-${label}`, { path, contentType: 'application/json' });
  return state;
}

async function setupDocument(page: Page, testInfo: TestInfo) {
  const root = '/mock/test/workspace/partial-primer-save';
  const name = `Partial primer Save ${randomUUID()}`;
  const scenario: AppScenario = {
    dev: { scenarioId: `partial-primer-${randomUUID()}`, initializeGit: true },
    workspace: { folders: [{ path: root, name }], selectedPath: `${root}/target.gb` },
    files: { [`${root}/target.gb`]: content },
    sequences: { 'fixture:target': { ...baseline, id: 'fixture:target' } },
    sequenceSources: { 'fixture:target': { sourcePath: `${root}/target.gb`, name: 'Target' } },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:target',
          label: 'Target',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:target' },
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
  const managedRoot = (await mountedScenarioFolder(page, name)).path;
  await page.evaluate(waitForWorkspaceReconciliation, managedRoot);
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
  const matches = products(managedRoot).filter(
    (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === baseline.sequence
  );
  expect(matches).toHaveLength(1);
  const [path] = matches;
  if (!path) throw new Error('Partial Save fixture has no native target');
  const physical = { root: managedRoot, path, packageRoot: dirname(path) };
  await retain(testInfo, physical, [], 'factory-setup');
  return { ...physical, ...(await openSequenceDocument(page, path)) };
}

async function state(page: Page, id: string) {
  return page.evaluate((documentId) => {
    const store = window.__test.getSequenceStore();
    return {
      capture: store.captureForSave(documentId),
      sequence: store.sequences[documentId]?.sequence,
      saved: store.savedSequences[documentId]?.sequence,
      revision: store.sequenceVersions[documentId],
      savedRevision: store.savedVersions[documentId],
      dirty: store.isDirty(documentId),
    };
  }, id);
}

async function savedBaseline(page: Page, documentId: string) {
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.type('C');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => state(page, documentId))
    .toMatchObject({ sequence: `C${baseline.sequence}`, dirty: false });
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Backspace');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() => state(page, documentId))
    .toMatchObject({ sequence: baseline.sequence, saved: baseline.sequence, dirty: false });
}

function features(annotations: Annotation[], offset: number) {
  return annotations.map((annotation) => ({
    name: annotation.name,
    type: annotation.type,
    start: annotation.start + offset,
    end: annotation.end + offset,
    direction: annotation.direction,
    segments: annotation.segments?.map((segment) => ({
      start: segment.start + offset,
      end: segment.end + offset,
    })),
    qualifiers: Object.fromEntries(
      Object.entries(annotation.qualifiers ?? {}).filter(
        ([key]) => key !== '_locationString' && key !== 'dnaforge_ann_id'
      )
    ),
  }));
}

async function createPrimer(
  page: Page,
  root: string,
  folder: string,
  sequence: string
): Promise<PrimerFixture> {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, 'owned.primer.json');
  const id = await page.evaluate(
    async (input) => {
      const bridge: unknown = window.__test;
      if (typeof bridge !== 'object' || bridge === null)
        throw new Error('Primer creation bridge is unavailable');
      const create: unknown = Reflect.get(bridge, 'createFileAuthoritativePrimerForTest');
      if (typeof create !== 'function')
        throw new Error('Product primer creation command is unavailable');
      const result: unknown = await create({
        name: input.name,
        sequence: input.sequence,
        workspaceRoot: input.root,
        artifactPath: input.path,
        requireRegistry: true,
        origin: 'manual',
      });
      if (
        typeof result !== 'object' ||
        result === null ||
        !('primer' in result) ||
        typeof result.primer !== 'object' ||
        result.primer === null ||
        !('id' in result.primer) ||
        typeof result.primer.id !== 'string'
      )
        throw new Error('Product primer creation has no native primer identity');
      return result.primer.id;
    },
    { root, path, name: `Partial Save ${randomUUID()}`, sequence }
  );
  expect(primerReceipt(readFileSync(path, 'utf8')).bindings).toEqual([]);
  return { id, path, folder, sequence };
}

async function bindings(page: Page, sequenceId: number, primers: PrimerFixture[]) {
  return page.evaluate(
    ({ sequenceId, ids }) =>
      window.electronAPI.db.select<BindingRow[]>(
        'SELECT id, primer_id, binding_start, binding_end, strand FROM primer_bindings WHERE sequence_id = ? AND primer_id IN (?, ?) ORDER BY primer_id',
        [sequenceId, ...ids]
      ),
    { sequenceId, ids: primers.map((primer) => primer.id) }
  );
}

async function intents(page: Page, documentId: string, lineage: string) {
  return page.evaluate(
    ({ documentId, lineage }) =>
      window.electronAPI.db.select<Intent[]>(
        `SELECT json_extract(payload, '$.pendingId') AS pendingId, json_extract(payload, '$.primerId') AS primerId, json_extract(payload, '$.bindingId') AS bindingId FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'rich_paste_primer_binding_intent_v1' AND json_extract(payload, '$.draftLineageId') = ? ORDER BY id`,
        [documentId, lineage]
      ),
    { documentId, lineage }
  );
}

test('native partial primer Save retains owned bindings and acknowledges only the newer retry revision', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: app,
  workflowCollector: collector,
}, testInfo) => {
  const document = await setupDocument(page, testInfo);
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  expect(document.root.startsWith(`${join(userData, 'managed-workspaces')}/`)).toBe(true);
  await savedBaseline(page, document.documentId);
  const primers = [
    await createPrimer(
      page,
      document.root,
      join(document.root, 'partial-primer-one'),
      fragment.slice(0, 20)
    ),
    await createPrimer(
      page,
      document.root,
      join(document.root, 'partial-primer-two'),
      fragment.slice(20, 40)
    ),
  ];
  await page.evaluate(waitForWorkspaceReconciliation, document.root);
  const original = parseGenBankFull(readFileSync(document.path, 'utf8'));
  const originalIds = original.annotations.map(
    (annotation) => annotation.qualifiers?.dnaforge_ann_id?.[0]
  );
  expect(originalIds.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
  const nativeIdentity = await page.evaluate(
    (path) =>
      window.electronAPI.db.select<{ id: number }[]>(
        'SELECT s.id FROM sequences s JOIN indexed_files f ON f.id = s.file_id WHERE f.path = ?',
        [path]
      ),
    document.path
  );
  expect(nativeIdentity).toHaveLength(1);
  const [identity] = nativeIdentity;
  if (!identity) throw new Error('Native target has no primer projection identity');
  const paths = sequencePackagePaths(document.packageRoot);
  const originalMarker = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
  const before = await retain(testInfo, document, primers, 'before-paste');
  await enterSequenceEditMode(page);
  await page.keyboard.press('Home');
  await page.evaluate(
    ({ documentId, fragment, primers, root }) =>
      window.__test.getSequenceStore().dispatchEdit(documentId, {
        type: 'INSERT_FRAGMENT',
        fragment: {
          sequence: fragment,
          annotations: [],
          primerBindings: primers.map((primer, index) => ({
            primerId: primer.id,
            start: index * 20,
            end: index * 20 + 20,
            strand: 1,
            sourceWorkspaceRoot: root,
          })),
        },
      }),
    { documentId: document.documentId, fragment, primers, root: document.root }
  );
  const first = await state(page, document.documentId);
  const capture = first.capture;
  if (!capture) throw new Error('Native partial Save has no pending capture');
  expect(first).toMatchObject({
    sequence: `${fragment}${baseline.sequence}`,
    saved: baseline.sequence,
    dirty: true,
  });
  expect(capture.pendingPrimerBindings).toHaveLength(2);
  const ordered = [...capture.pendingPrimerBindings].sort((a, b) =>
    a.pendingId < b.pendingId ? -1 : a.pendingId > b.pendingId ? 1 : 0
  );
  const [persistedPending, blockedPending] = ordered;
  if (!persistedPending || !blockedPending)
    throw new Error('Partial Save requires two ordered owned intents');
  const blocked = primers.find((primer) => primer.id === blockedPending.primerId);
  const persisted = primers.find((primer) => primer.id === persistedPending.primerId);
  if (!blocked || !persisted) throw new Error('Pending primer identities have no owned artifacts');
  expect(blocked.folder).not.toBe(persisted.folder);
  expect(dirname(blocked.folder)).toBe(document.root);
  const oldBlocked = readFileSync(blocked.path, 'utf8');
  const mode = statSync(blocked.folder).mode & 0o777;
  let faultActive = false;
  await workflowConsent(page);
  await collector.waitForTrafficQuiet();
  const after = collector.cursor();
  const observed = await Promise.allSettled([
    (async () => {
      chmodSync(blocked.folder, mode & ~0o222);
      faultActive = true;
      expect(statSync(blocked.folder).mode & 0o222).toBe(0);
      await page.getByTestId('edit-mode-save-btn').click();
      const failed = await nativeWorkflowResult(collector, after, {
        workflow: 'content',
        action: 'save',
      });
      expect(failed).toMatchObject({
        workflow_status: 'failed',
        record_write_status: 'written',
        record_history_status: 'not_attempted',
        record_projection_status: 'not_attempted',
        state_revision: capture.revision,
        value_delivered: false,
      });
      await expect(
        page.getByText(/was saved, but copied primer bindings could not be attached/)
      ).toBeVisible();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect(await state(page, document.documentId)).toEqual(first);
      const owned = await intents(page, document.documentId, capture.draftLineageId);
      expect(owned.map((row) => row.pendingId)).toEqual(
        ordered.map((binding) => binding.pendingId)
      );
      const [persistedIntent, blockedIntent] = owned;
      if (!persistedIntent || !blockedIntent)
        throw new Error('Partial Save did not retain both owned intents');
      const partialRows = await bindings(page, identity.id, primers);
      expect(partialRows).toEqual([
        {
          id: persistedIntent.bindingId,
          primer_id: persisted.id,
          binding_start: persistedPending.start,
          binding_end: persistedPending.end,
          strand: 1,
        },
      ]);
      const partialArtifact = primerReceipt(readFileSync(persisted.path, 'utf8'));
      expect(partialArtifact.bindings).toEqual([
        expect.objectContaining({
          id: persistedIntent.bindingId,
          target: expect.objectContaining({ documentId: document.documentId }),
          coordinates: {
            system: 'zero_based_half_open',
            start: persistedPending.start,
            end: persistedPending.end,
            strand: 1,
          },
        }),
      ]);
      expect(readFileSync(blocked.path, 'utf8')).toBe(oldBlocked);
      const partialProduct = readFileSync(document.path, 'utf8');
      const partialSequence = parseGenBankFull(partialProduct);
      expect(partialSequence.sequence).toBe(first.sequence);
      expect(features(partialSequence.annotations, 0)).toEqual(features(original.annotations, 40));
      expect(
        git(
          document,
          'log',
          '--format=%H',
          `${before.git.head}..HEAD`,
          '--',
          relative(document.root, paths.metaPath)
        ).trim()
      ).toBe('');
      await collector.expectNoEvent(
        (event) =>
          event.event === 'meaningful_activity_completed' &&
          event.properties?.action_id === failed.action_id,
        { after }
      );
      await retain(testInfo, document, primers, 'after-partial-failure');
      await testInfo.attach(
        'partial-primer-failed-capture',
        jsonAttachment({
          first,
          failed,
          ordered,
          owned,
          partialRows,
          partialArtifactRevision: partialArtifact.artifactRevision,
          blockedArtifactUnchanged: true,
          blockedParentMode: statSync(blocked.folder).mode & 0o777,
        })
      );
      chmodSync(blocked.folder, mode);
      faultActive = false;
      await page.keyboard.press('Home');
      await page.keyboard.type('G');
      const newer = await state(page, document.documentId);
      const next = newer.capture;
      if (!next) throw new Error('Partial Save retry lost its newer capture');
      expect(newer).toMatchObject({
        sequence: `G${fragment}${baseline.sequence}`,
        saved: baseline.sequence,
        dirty: true,
      });
      expect(next.revision).toBeGreaterThan(capture.revision);
      expect(next.draftLineageId).toBe(capture.draftLineageId);
      expect(next.pendingPrimerBindings).toEqual(
        capture.pendingPrimerBindings.map((binding) => ({
          ...binding,
          start: binding.start + 1,
          end: binding.end + 1,
        }))
      );
      expect(readFileSync(document.path, 'utf8')).toBe(partialProduct);
      await retain(testInfo, document, primers, 'newer-before-retry');
      const retryAfter = collector.cursor();
      await page.getByTestId('edit-mode-save-btn').click();
      const complete = await nativeWorkflowResult(collector, retryAfter, {
        workflow: 'content',
        action: 'save',
      });
      expect(complete).toMatchObject({
        workflow_status: 'saved',
        record_write_status: 'written',
        record_history_status: 'committed',
        record_projection_status: 'ready',
        state_revision: next.revision,
        value_delivered: true,
      });
      expect(complete.action_id).not.toBe(failed.action_id);
      expect(complete.operation_id).not.toBe(failed.operation_id);
      await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
      await expect
        .poll(() => state(page, document.documentId))
        .toMatchObject({
          sequence: newer.sequence,
          saved: newer.sequence,
          revision: next.revision,
          savedRevision: next.revision,
          dirty: false,
        });
      expect((await state(page, document.documentId)).capture?.pendingPrimerBindings).toEqual([]);
      expect(await intents(page, document.documentId, capture.draftLineageId)).toEqual(owned);
      const finalRows = await bindings(page, identity.id, primers);
      expect(finalRows).toHaveLength(2);
      for (const intent of owned) {
        const binding = next.pendingPrimerBindings.find(
          (row) => row.pendingId === intent.pendingId
        );
        if (!binding) throw new Error('Retry capture lost its original binding intent');
        expect(finalRows).toContainEqual({
          id: intent.bindingId,
          primer_id: intent.primerId,
          binding_start: binding.start,
          binding_end: binding.end,
          strand: 1,
        });
        const primer = primers.find((row) => row.id === intent.primerId);
        if (!primer) throw new Error('Retry primer artifact is missing');
        expect(primerReceipt(readFileSync(primer.path, 'utf8')).bindings).toEqual([
          expect.objectContaining({
            id: intent.bindingId,
            target: expect.objectContaining({ documentId: document.documentId }),
            coordinates: {
              system: 'zero_based_half_open',
              start: binding.start,
              end: binding.end,
              strand: 1,
            },
          }),
        ]);
      }
      const finalProduct = readFileSync(document.path, 'utf8');
      const finalSequence = parseGenBankFull(finalProduct);
      expect(finalSequence.sequence).toBe(newer.sequence);
      expect(features(finalSequence.annotations, 0)).toEqual(features(original.annotations, 41));
      expect(
        finalSequence.annotations.map((annotation) => annotation.qualifiers?.dnaforge_ann_id?.[0])
      ).toEqual(originalIds);
      const marker = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
      const added = marker.versionHistory.revisions.filter(
        (revision) => !originalMarker.versionHistory.revisions.some((old) => old.id === revision.id)
      );
      expect(added).toHaveLength(2);
      const head = marker.versionHistory.revisions.find(
        (revision) => revision.id === marker.versionHistory.headId
      );
      if (!head) throw new Error('Retry package has no completed head');
      const firstRevision = added.find((revision) => revision.id === head.parentId);
      if (!firstRevision) throw new Error('Retry is not parented to the partial written revision');
      expect(
        readFileSync(
          fromPackageRelative(firstRevision.productSnapshot.path, document.packageRoot),
          'utf8'
        )
      ).toBe(partialProduct);
      expect(
        readFileSync(fromPackageRelative(head.productSnapshot.path, document.packageRoot), 'utf8')
      ).toBe(finalProduct);
      const packageCommits = git(
        document,
        'log',
        '--format=%H',
        `${before.git.head}..HEAD`,
        '--',
        relative(document.root, paths.metaPath)
      )
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      expect(packageCommits).toHaveLength(1);
      const [commit] = packageCommits;
      if (!commit) throw new Error('Retry did not complete its package Git publication');
      for (const path of [
        document.path,
        paths.metaPath,
        paths.revisionJournalPath,
        fromPackageRelative(firstRevision.productSnapshot.path, document.packageRoot),
        fromPackageRelative(head.productSnapshot.path, document.packageRoot),
      ])
        expect(git(document, 'show', `${commit}:${relative(document.root, path)}`)).toBe(
          readFileSync(path, 'utf8')
        );
      await retain(testInfo, document, primers, 'after-retry');
      await testInfo.attach(
        'partial-primer-retry-result',
        jsonAttachment({
          documentId: document.documentId,
          firstRevision: capture.revision,
          newerRevision: next.revision,
          first,
          newer,
          failed,
          complete,
          owned,
          partialRows,
          finalRows,
          restoredParentMode: statSync(blocked.folder).mode & 0o777,
          initialParentMode: mode,
          packageCommits,
          rawWorkspaceCommits: git(document, 'log', '--format=%H %s', `${before.git.head}..HEAD`),
        })
      );
    })(),
  ]);
  const failures: unknown[] = observed
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (faultActive) {
    try {
      chmodSync(blocked.folder, mode);
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    expect(statSync(blocked.folder).mode & 0o777).toBe(mode);
  } catch (error) {
    failures.push(error);
  }
  try {
    await retain(testInfo, document, primers, 'final-custody');
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      'Partial native primer Save, permission restoration or custody failed'
    );
});
