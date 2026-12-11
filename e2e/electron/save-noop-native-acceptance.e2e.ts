// @electron-lane macos-gpu
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
import type { TestInfo } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { resolveSequenceDocumentId, type Page } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import {
  test,
  expect,
  workflowConsent,
  nativeWorkflowResult,
} from './helpers/native-workflow-telemetry';
import { jsonAttachment } from '../helpers/test-attachments';
import { waitForWorkspaceReconciliation } from './helpers/renderer-workspace-mount';

const sourceContent = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const sourceSequence = parseGenBankFull(sourceContent);
const cases = [
  { name: 'read-only pending capture', readOnly: true, removeBeforeSave: false },
  { name: 'read-only unavailable capture', readOnly: true, removeBeforeSave: true },
  { name: 'writable unavailable capture', readOnly: false, removeBeforeSave: true },
];

async function openNoopDocument(page: Page, readOnly: boolean, testInfo: TestInfo) {
  const root = '/mock/test/workspace/save-noop-native';
  const projectName = `Save no-op ${randomUUID()}`;
  const scenario: AppScenario = {
    dev: { scenarioId: `save-noop-${randomUUID()}`, initializeGit: true },
    workspace: { folders: [{ path: root, name: projectName }], selectedPath: `${root}/source.gb` },
    files: { [`${root}/source.gb`]: sourceContent },
    sequences: { 'fixture:source': { ...sourceSequence, id: 'fixture:source' } },
    sequenceSources: { 'fixture:source': { sourcePath: `${root}/source.gb`, name: 'Source' } },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label: 'Source',
          readOnly,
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
  await page.evaluate(async (input) => window.__scenarios?.applyScenarioDev(input), scenario);
  const managedRoot = (await mountedScenarioFolder(page, projectName)).path;
  expect(managedRoot).toContain('/managed-workspaces/');
  await page.evaluate(waitForWorkspaceReconciliation, managedRoot);
  const findProducts = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith('.')) return [];
      const path = join(folder, entry.name);
      return entry.isDirectory()
        ? findProducts(path)
        : entry.isFile() && entry.name.endsWith('.gb')
          ? [path]
          : [];
    });
  const products = findProducts(managedRoot).filter(
    (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sourceSequence.sequence
  );
  expect(products).toHaveLength(1);
  const [path] = products;
  if (!path) throw new Error('Native no-op document has no managed product');
  const packageRoot = dirname(path);
  const physical = { root: managedRoot, packageRoot };
  await retainMaterial(testInfo, physical, 'fixture-setup', materialState(physical));
  const documentId = await resolveSequenceDocumentId(page, packageRoot);
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(page.getByTestId('sequence-read-only-indicator')).toHaveCount(readOnly ? 1 : 0);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => ({
          sequence: window.__test.getSequenceStore().sequences[id]?.sequence,
          dirty: window.__test.getSequenceStore().isDirty(id),
        }),
        documentId
      )
    )
    .toEqual({ sequence: sourceSequence.sequence, dirty: false });
  return { documentId, path, root: managedRoot, packageRoot };
}

function materialState(document: { root: string; packageRoot: string }) {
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
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-optional-locks', ...args], {
      cwd: document.root,
      encoding: 'utf8',
    });
  return {
    files,
    git: {
      head: git('rev-parse', 'HEAD').trim(),
      commits: Number(git('rev-list', '--count', 'HEAD').trim()),
      status: git('status', '--porcelain=v1', '-z'),
    },
  };
}

async function retainMaterial(
  testInfo: TestInfo,
  document: { root: string; packageRoot: string },
  label: string,
  state: ReturnType<typeof materialState>
) {
  const destination = testInfo.outputPath(label);
  mkdirSync(destination, { recursive: true });
  cpSync(document.packageRoot, join(destination, 'package'), {
    recursive: true,
    force: false,
    errorOnExist: true,
    preserveTimestamps: true,
  });
  const gitDirectory = join(document.root, '.git');
  if (!lstatSync(gitDirectory).isDirectory())
    throw new Error('Native no-op custody requires its owned Git directory');
  cpSync(gitDirectory, join(destination, 'git'), {
    recursive: true,
    force: false,
    errorOnExist: true,
    preserveTimestamps: true,
  });
  const receipt = join(destination, 'state.json');
  writeFileSync(receipt, JSON.stringify(state), { flag: 'wx' });
  await testInfo.attach(`native-save-noop-${label}`, {
    path: receipt,
    contentType: 'application/json',
  });
}

async function nativeDraftState(page: Page, documentId: string) {
  const snapshot = await page.evaluate(
    (id) =>
      window.electronAPI.fs.sequenceDocument({
        documentId: id,
        operation: {
          kind: 'inspect',
          start: 0,
          limit: 1,
          annotationOffset: 0,
          annotationLimit: 0,
        },
        projection: 'document',
      }),
    documentId
  );
  if (!snapshot.copy) throw new Error('Native no-op fixture has no owned working copy');
  return {
    dirty: snapshot.dirty,
    version: snapshot.version,
    savedVersion: snapshot.savedVersion,
    sequence: snapshot.copy.sequence.sequence,
    annotations: snapshot.copy.sequence.annotations,
    savedSequence: snapshot.copy.savedSequence,
    lineage: snapshot.copy.lineage,
    pendingBindings: snapshot.copy.draft.pendingPrimerBindings,
  };
}

for (const input of cases) {
  test(`native Save is an honest no-op for ${input.name}`, async ({
    noWorkspacePage: page,
    workflowCollector: collector,
  }, testInfo) => {
    await workflowConsent(page);
    const document = await openNoopDocument(page, input.readOnly, testInfo);
    const before = materialState(document);
    await retainMaterial(testInfo, document, 'before-save', before);
    const observation = await Promise.allSettled([
      (async () => {
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
        const pending = await page.evaluate(
          ({ documentId, root }) => {
            const store = window.__test.getSequenceStore();
            store.dispatchEdit(documentId, {
              type: 'INSERT_FRAGMENT',
              fragment: {
                sequence: 'AT',
                annotations: [],
                primerBindings: [
                  {
                    primerId: 'noop-retained-primer-intent',
                    start: 0,
                    end: 2,
                    strand: 1,
                    sourceWorkspaceRoot: root,
                  },
                ],
              },
            });
            const capture = store.captureForSave(documentId);
            if (!capture || !store.isDirty(documentId))
              throw new Error('Native no-op fixture has no real pending edit');
            return { version: capture.revision, sequence: capture.sequence.sequence };
          },
          { documentId: document.documentId, root: document.root }
        );
        await expect
          .poll(async () => {
            const state = await nativeDraftState(page, document.documentId);
            return { version: state.version, sequence: state.sequence, dirty: state.dirty };
          })
          .toEqual({ ...pending, dirty: true });
        const nativeBefore = await nativeDraftState(page, document.documentId);
        expect(nativeBefore.pendingBindings).toHaveLength(1);
        const after = collector.cursor();
        const gesture = await page.evaluate(
          ({ documentId, removeBeforeSave }) => {
            const store = window.__test.getSequenceStore();
            const pending = window.__test.getSequenceStore().captureForSave(documentId);
            if (!pending || !window.__test.getSequenceStore().isDirty(documentId))
              throw new Error('Native no-op fixture has no real pending edit');
            if (removeBeforeSave) store.clearSequence(documentId);
            const current = window.__test.getSequenceStore();
            const capture = current.captureForSave(documentId);
            const key = new KeyboardEvent('keydown', {
              key: 's',
              code: 'KeyS',
              metaKey: navigator.platform.toLowerCase().includes('mac'),
              ctrlKey: !navigator.platform.toLowerCase().includes('mac'),
              bubbles: true,
              cancelable: true,
            });
            const stateBeforeShortcut = {
              captureAvailable: capture !== null,
              dirty: current.isDirty(documentId),
              sequencePresent: current.sequences[documentId] !== undefined,
            };
            window.dispatchEvent(key);
            return { ...stateBeforeShortcut, shortcutPrevented: key.defaultPrevented };
          },
          { documentId: document.documentId, removeBeforeSave: input.removeBeforeSave }
        );
        expect(gesture).toEqual({
          captureAvailable: !input.removeBeforeSave,
          dirty: !input.removeBeforeSave,
          sequencePresent: !input.removeBeforeSave,
          shortcutPrevented: true,
        });
        const terminal = await nativeWorkflowResult(collector, after, {
          workflow: 'content',
          action: 'save',
        });
        expect(terminal.action_phase).toBe('result');
        expect(terminal.workflow_status).toBe('success');
        expect(terminal.success).toBe(true);
        expect(terminal.record_write_status).toBe('existing');
        expect(terminal.record_history_status).toBe('not_attempted');
        expect(terminal.record_projection_status).toBe('not_attempted');
        expect(terminal.value_delivered).toBe(false);
        expect(terminal).not.toHaveProperty('state_revision');
        await collector.expectNoEvent((event) => event.event === 'meaningful_activity_completed', {
          after,
          quietMs: 500,
        });
        const finalState = await page.evaluate((id) => {
          const store = window.__test.getSequenceStore();
          return {
            dirty: store.isDirty(id),
            sequence: store.sequences[id]?.sequence ?? null,
            pendingBindings: store.captureForSave(id)?.pendingPrimerBindings ?? [],
          };
        }, document.documentId);
        const nativeAfter = await nativeDraftState(page, document.documentId);
        expect(nativeAfter).toEqual(nativeBefore);
        expect(nativeAfter.dirty).toBe(true);
        expect(nativeAfter.pendingBindings).toHaveLength(1);
        if (finalState.sequence === null) {
          expect(input.removeBeforeSave).toBe(true);
          expect(finalState.dirty).toBe(false);
          expect(finalState.pendingBindings).toEqual([]);
        } else {
          expect(finalState.sequence).toBe(nativeAfter.sequence);
          expect(finalState.dirty).toBe(true);
          expect(finalState.pendingBindings).toEqual(nativeAfter.pendingBindings);
        }
        await testInfo.attach(
          'native-save-noop-result',
          jsonAttachment({
            documentId: document.documentId,
            case: input.name,
            readOnly: input.readOnly,
            gesture,
            finalState,
            nativeBefore,
            nativeAfter,
            noOpOutcome: terminal,
          })
        );
      })(),
    ]);
    const retention = await Promise.allSettled([
      (async () => {
        const finalMaterial = materialState(document);
        await retainMaterial(testInfo, document, 'after-save', finalMaterial);
        expect(finalMaterial).toEqual(before);
      })(),
    ]);
    const failures = [...observation, ...retention].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, failures.map((error) => String(error)).join('\n'));
  });
}
