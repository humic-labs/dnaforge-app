import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { TestWorkspace } from '../fixtures/git-workspace';
import { fileTreeItemByName } from '../electron-fixtures';
import { TextEditorTab } from '../../page-objects/components/TextEditorTab';
import {
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  createUnindexedBamFixture,
} from '../custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from '../custom-reference-import/native-open-dialog';
import { readImportedBamLane } from '../custom-reference-import/pileup-payload';
import type { SavedTrackView } from '../../../apps/desktop/src/shared/track-view';

export const foregroundNotes = 'Foreground notes.txt';
export const trackQuitOwner = ['sequence', 'track-view-session.ts'] as const;

export async function openSavedTrackView(page: Page, id: string) {
  if (!(await page.getByRole('region', { name: 'Reference genome library' }).isVisible()))
    await page.getByTestId('reference-picker-open').click();
  await page.getByTestId(`saved-track-view-${id}`).click();
  await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
    'data-coordinate-ready',
    'true',
    { timeout: 60_000 }
  );
}

export const trackQuitCases = ['first-save', 'conflict'] as const;
export async function prepareTrackJourney(
  mode: (typeof trackQuitCases)[number],
  {
    page,
    electronApp,
    workspace,
  }: { page: Page; electronApp: ElectronApplication; workspace: TestWorkspace }
) {
  const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
  const bam = createUnindexedBamFixture({
    workspaceRoot: workspace.dir,
    directoryName: 'alignments',
    fileStem: 'Local-reads',
    contigs: reference.contigs,
    readContig: reference.contigs[0].sourceSeqId,
    readStartBp: 8500,
    readCount: 12,
    readLengthBp: 36,
  });
  const title = 'Local coverage before quit';
  const previousIds = await page.evaluate(async () =>
    (await window.electronAPI.trackViews.list()).views.map((v) => v.document.id)
  );
  await installOpenDialogQueue(electronApp, [[reference.zipPath], [bam.bamPath]]);
  let base: SavedTrackView | undefined;
  try {
    await page.getByTestId('reference-picker-open').click();
    await page.getByTestId('reference-import-custom').click();
    await page.getByTestId('reference-import-browse').click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 120_000 }
    );
    if (mode === 'conflict') {
      await page.getByRole('button', { name: 'Save view', exact: true }).click();
      const naming = page.getByTestId('track-view-save-dialog');
      await naming.getByRole('textbox', { name: 'Track view name' }).fill(title);
      await naming.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(naming).toHaveCount(0);
      base = await page.evaluate(
        async (title) =>
          (await window.electronAPI.trackViews.list()).views.find((v) => v.document.name === title),
        title
      );
      if (!base) throw new Error('Initial named view was not written');
    }
    await page.getByTestId('track-gutter-add').first().click();
    const picker = page.getByRole('dialog', { name: 'Add data' });
    await picker.getByTestId('add-data-files-tab').click();
    await picker.getByTestId('add-data-files-choose').click();
    await expect
      .poll(() => readImportedBamLane(page, bam.bamPath), { timeout: 90_000 })
      .not.toBeNull();
    await picker.getByRole('button', { name: 'Close data picker' }).click();
  } finally {
    await restoreOpenDialog(electronApp);
  }
  const initialLane = await readImportedBamLane(page, bam.bamPath);
  if (!initialLane?.generationKey || !initialLane.indexPath)
    throw new Error('Local BAM import did not produce a source generation and index');
  expect(existsSync(initialLane.indexPath)).toBe(true);
  let external: SavedTrackView | undefined;
  if (base) {
    const tab = page.locator('[role="tab"][aria-selected="true"]');
    await tab.getByRole('button', { name: /^Close / }).click();
    await page
      .getByRole('dialog', { name: 'Do you want to save changes?' })
      .getByRole('button', { name: "Don't Save", exact: true })
      .click();
    const published = await page.evaluate(
      async ({ base, lane, label }) =>
        window.electronAPI.trackViews.save({
          document: {
            ...base.document,
            scope: {
              kind: 'locus',
              chrom: base.document.reference.chromosomes[0].chrom,
              start: 7500,
              end: 28000,
            },
            viewport: { start0: 7500, end0: 17500 },
            bamTracks: [
              {
                trackId: lane.trackId,
                label,
                visible: true,
                coverageCutoffDepth: 80,
                source: {
                  bamPath: lane.bamPath,
                  indexPath: lane.indexPath,
                  generation: JSON.parse(lane.generationKey!),
                },
              },
            ],
          },
          expectedRevision: base.revision,
        }),
      { base, lane: initialLane, label: basename(bam.bamPath) }
    );
    expect(published.document.bamTracks[0].admittedSource).toBeUndefined();
    await openSavedTrackView(page, published.document.id);
    await expect
      .poll(() => readImportedBamLane(page, bam.bamPath))
      .toMatchObject({ trackId: initialLane.trackId });
    external = await page.evaluate(
      async (view) =>
        window.electronAPI.trackViews.save({
          document: {
            ...view.document,
            bamTracks: view.document.bamTracks.map((t) => ({ ...t, coverageCutoffDepth: 25 })),
          },
          expectedRevision: view.revision,
        }),
      published
    );
    expect(external.revision).not.toBe(published.revision);
  }
  const settings = (p: Page) =>
    p.locator(
      `button[data-testid^="track-gutter-settings-"][data-testid$=":${initialLane.trackId}"]`
    );
  const cutoffInput = (p: Page) =>
    p.getByRole('spinbutton', { name: /^Exact coverage cutoff for / });
  await settings(page).click();
  const cutoff = cutoffInput(page);
  await cutoff.fill('37');
  await cutoff.press('Enter');
  await expect(cutoff).toHaveValue('37');
  await page.getByLabel('Window size').selectOption('10000', { force: true });
  const coordinate = page.getByLabel('Go to coordinate');
  await coordinate.fill('8001');
  await coordinate.press('Enter');
  await expect(page.getByTestId('indexed-genome-live-range')).toContainText('8,001–');
  const displayedRange = await page.getByTestId('indexed-genome-live-range').innerText();
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  await fileTreeItemByName(page, foregroundNotes).dblclick();
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveAttribute(
    'data-tab-label',
    foregroundNotes
  );
  if (mode === 'first-save') {
    await new TextEditorTab(page).setContent('Foreground and background edits saved together');
  }
  return async (next: Page) => {
    if (mode === 'first-save')
      expect(readFileSync(join(workspace.dir, foregroundNotes), 'utf8')).toBe(
        'Foreground and background edits saved together'
      );
    const library = await next.evaluate(() => window.electronAPI.trackViews.list());
    expect(library.errors).toEqual([]);
    const added = library.views.filter((v) => !previousIds.includes(v.document.id));
    expect(added).toHaveLength(external ? 2 : 1);
    if (external) {
      expect(added.find((v) => v.document.id === external.document.id)).toMatchObject({
        path: external.path,
        revision: external.revision,
        document: external.document,
      });
    }
    const saved = added.find((v) => v.document.id !== external?.document.id);
    if (!saved) throw new Error('Missing saved view');
    const document = JSON.parse(readFileSync(saved.path, 'utf8'));
    expect(document.bamTracks).toEqual([
      expect.objectContaining({
        trackId: initialLane.trackId,
        coverageCutoffDepth: 37,
        source: expect.objectContaining({
          bamPath: bam.bamPath,
          indexPath: initialLane.indexPath,
          generation: JSON.parse(initialLane.generationKey!),
        }),
      }),
    ]);
    expect(document.viewport.start0).toBe(8000);
    if (external) expect(document.scope).toEqual(external.document.scope);
    await openSavedTrackView(next, saved.document.id);
    await expect(next.getByTestId('indexed-genome-live-range')).toHaveText(displayedRange);
    await expect
      .poll(() =>
        next.evaluate((id) => {
          const canvas = window.__test!.getCanvasStore();
          const tab = Object.values(canvas.panels)
            .flatMap((panel) => panel.tabs)
            .find((tab) => tab.entityId === id);
          return tab?.indexedGenome?.scope;
        }, saved.document.id)
      )
      .toEqual(document.scope);
    await expect
      .poll(() => readImportedBamLane(next, bam.bamPath))
      .toMatchObject({
        trackId: initialLane.trackId,
        bamPath: bam.bamPath,
        indexPath: initialLane.indexPath,
      });
    await settings(next).click();
    await expect(cutoffInput(next)).toHaveValue('37');
  };
}
