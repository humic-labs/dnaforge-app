// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { SequenceSaveProductCheckpoint } from '../../apps/desktop/src/main/sequence-save-publication-test-seam';
import { test, expect, openSequenceDocument, type Page } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { withSequenceSaveReviewFault } from './helpers/sequence-save-review-fault';

const content = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const sequence = parseGenBankFull(content);
const projectName = 'Native Save feedback';

interface SequenceSaveInterruptionBridge {
  pauseSequenceSaveAfterProductForTest(packageId: string): void;
  getPausedSequenceSaveProductForTest(): SequenceSaveProductCheckpoint | null;
  releaseSequenceSaveAfterProductForTest(): void;
}

async function openManagedDocument(page: Page) {
  const root = '/mock/test/workspace/native-save-feedback';
  const scenario: AppScenario = {
    dev: { scenarioId: `native-save-feedback-${randomUUID()}`, initializeGit: true },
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
  const commits = () =>
    Number(
      execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: managedRoot,
        encoding: 'utf8',
      }).trim()
    );
  return { ...document, root: managedRoot, path, commits, originalCommits: commits() };
}

async function editPrefix(page: Page, documentId: string) {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.type('AT');
  const expected = `AT${sequence.sequence}`;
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

test('native Save reports a written but unverified file and keeps its draft open', async ({
  page,
  electronApp,
}) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await withSequenceSaveReviewFault(
    page,
    electronApp,
    { documentId: document.documentId, sourcePath: document.path, kind: 'write-receipt' },
    async () => {
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(
        page.getByText(
          `${basename(document.path)} was written, but Save could not verify it. Your changes remain open. Try Save again.`,
          { exact: true }
        )
      ).toBeVisible();
      expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
      expect(document.commits()).toBe(document.originalCommits);
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expected,
        dirty: true,
      });
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    }
  );
});
