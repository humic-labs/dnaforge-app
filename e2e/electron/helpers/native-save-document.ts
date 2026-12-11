import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull, type AnnotatedSequence } from '@waypoint/sequence-utils';
import type { ElectronApplication } from '@playwright/test';
import type { AppScenario } from '../../../apps/desktop/src/test/scenarios/types';
import type { SequenceSaveProductCheckpoint } from '../../../apps/desktop/src/main/sequence-save-publication-test-seam';
import { expect, openSequenceDocument, type Page } from '../electron-fixtures';
import { mountedScenarioFolder } from './mounted-scenario-folder';

export async function openNativeSaveDocument(
  page: Page,
  {
    root,
    projectName,
    scenarioPrefix,
    label = 'Source',
    content,
    sequence,
  }: {
    root: string;
    projectName: string;
    scenarioPrefix: string;
    label?: string;
    content: string;
    sequence: AnnotatedSequence;
  }
) {
  const scenario: AppScenario = {
    dev: { scenarioId: `${scenarioPrefix}-${randomUUID()}`, initializeGit: true },
    workspace: { folders: [{ path: root, name: projectName }], selectedPath: `${root}/source.gb` },
    files: { [`${root}/source.gb`]: content },
    sequences: { 'fixture:source': { ...sequence, id: 'fixture:source' } },
    sequenceSources: { 'fixture:source': { sourcePath: `${root}/source.gb`, name: label } },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label,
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

export async function documentState(page: Page, documentId: string) {
  return page.evaluate((id) => {
    const store = window.__test?.getSequenceStore();
    return { sequence: store?.sequences[id]?.sequence, dirty: Boolean(store?.dirtyPaths[id]) };
  }, documentId);
}

export interface SequenceSaveInterruptionBridge {
  pauseSequenceSaveAfterProductForTest(packageId: string): void;
  getPausedSequenceSaveProductForTest(): SequenceSaveProductCheckpoint | null;
  releaseSequenceSaveAfterProductForTest(): void;
}

export async function expectPendingSaveFeedback(
  page: Page,
  electronApp: ElectronApplication,
  document: { documentId: string; path: string },
  expected: string
) {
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
}
