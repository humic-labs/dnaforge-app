// @electron-lane linux
import { expect, test } from './electron-fixtures';
import type { Page } from '@playwright/test';
import {
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  createUnindexedBamFixture,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import {
  isPositiveCoverageAndExactReads,
  readImportedBamLane,
  readPileupTruth,
} from './custom-reference-import/pileup-payload';
import { waitForViewerAlive } from './indexed-view/harness';

const CUTOFF = 80;
const READ_START = 8200;
const SAMPLES = [
  { name: 'DNA-condition-A', reads: 12, kind: 'DNA' },
  { name: 'RNA-condition-A', reads: 36, kind: 'RNA' },
  { name: 'DNA-condition-B', reads: 24, kind: 'DNA' },
  { name: 'RNA-condition-B', reads: 72, kind: 'RNA' },
] satisfies ReadonlyArray<{ name: string; reads: number; kind: 'RNA' | 'DNA' }>;

type Sample = (typeof SAMPLES)[number] & { bamPath: string };

async function laneFor(page: Page, bamPath: string) {
  let lane = await readImportedBamLane(page, bamPath);
  await expect
    .poll(
      async () => {
        lane = await readImportedBamLane(page, bamPath);
        return lane !== null;
      },
      { timeout: 60000, message: `waiting for admitted source ${bamPath}` }
    )
    .toBe(true);
  if (!lane) throw new Error(`Missing admitted source ${bamPath}`);
  return lane;
}

async function expectComparison(page: Page, samples: readonly Sample[], contigOffset: number) {
  const lanes = await Promise.all(samples.map((sample) => laneFor(page, sample.bamPath)));
  expect(new Set(lanes.map((lane) => lane.assemblyId)).size).toBe(1);
  expect(new Set(lanes.map((lane) => lane.trackId)).size).toBe(4);
  await expect
    .poll(
      async () => {
        const truth = await Promise.all(lanes.map((lane) => readPileupTruth(page, lane.trackId)));
        return truth.every(
          (value, index) =>
            isPositiveCoverageAndExactReads(
              value,
              samples[index].reads * (samples[index].kind === 'RNA' ? 2 : 1)
            ) &&
            value.coverageSignalMaxDepth === samples[index].reads &&
            value.visibleReadSampleCount > 0
        );
      },
      {
        timeout: 60000,
        message:
          'four independently sourced RNA/DNA tracks must paint their exact controlled read depths at the same fragment',
      }
    )
    .toBe(true);
  const truth = await Promise.all(lanes.map((lane) => readPileupTruth(page, lane.trackId)));
  const depths = truth.map((value) => value.coverageSignalMaxDepth);
  expect(depths).toEqual([12, 36, 24, 72]);
  expect(depths[1] / depths[0]).toBe(3);
  expect(depths[3] / depths[2]).toBe(3);
  const intronStart = contigOffset + READ_START - 1 + 128;
  const intronEnd = intronStart + 128;
  for (const [index, sample] of samples.entries()) {
    const diagnostic = truth[index].forensics.diagnostic;
    if (
      !diagnostic ||
      typeof diagnostic !== 'object' ||
      !('visibleReadSamples' in diagnostic) ||
      !Array.isArray(diagnostic.visibleReadSamples)
    ) {
      throw new Error('Presented alignment-block samples are unavailable');
    }
    const blocks = diagnostic.visibleReadSamples.flatMap((block: unknown) => {
      if (
        !block ||
        typeof block !== 'object' ||
        !('start' in block) ||
        !('end' in block) ||
        typeof block.start !== 'number' ||
        typeof block.end !== 'number'
      )
        return [];
      return [{ start: block.start, end: block.end }];
    });
    expect(blocks.length).toBeGreaterThan(0);
    if (sample.kind === 'RNA') {
      expect(blocks.every((block) => block.end <= intronStart || block.start >= intronEnd)).toBe(
        true
      );
    } else {
      expect(blocks.some((block) => block.start < intronStart && block.end > intronEnd)).toBe(true);
    }
  }
  expect(truth[1].coverageSignalNonzeroBinCount).toBeLessThan(
    truth[0].coverageSignalNonzeroBinCount
  );
  expect(truth[3].coverageSignalNonzeroBinCount).toBeLessThan(
    truth[2].coverageSignalNonzeroBinCount
  );
  const bands = truth
    .map((value) => value.bounds)
    .sort((a, b) => (a?.topPx ?? 0) - (b?.topPx ?? 0));
  for (let index = 1; index < bands.length; index++) {
    const previous = bands[index - 1];
    const current = bands[index];
    if (!previous || !current) throw new Error('A comparison track has no presented band');
    expect(current.topPx).toBeGreaterThanOrEqual(previous.topPx + previous.heightPx);
  }
  return lanes;
}

test('compare RNA and DNA on one fragment with an exact shared cutoff and restore the saved comparison', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(240000);
  const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
  const samples = SAMPLES.map((sample) => ({
    ...sample,
    ...createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: sample.name,
      fileStem: sample.name,
      contigs: reference.contigs,
      readContig: reference.contigs[1].sourceSeqId,
      readStartBp: READ_START,
      readStartStepBp: 0,
      readCount: sample.reads,
      readLengthBp: sample.kind === 'RNA' ? 256 : 384,
      readCigar: sample.kind === 'RNA' ? '128M128N128M' : '384M',
    }),
  }));
  await electronApp.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows()[0];
    if (!owner) throw new Error('Comparison test window missing');
    owner.setContentSize(1680, 1200);
  });
  await page.evaluate(
    'window.__webglExposeForTests = true; window.__dnaforgeExposePileupRows = true;'
  );
  await installOpenDialogQueue(electronApp, [
    [reference.zipPath],
    samples.map((sample) => sample.bamPath),
  ]);
  try {
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await library.getByTestId('reference-import-custom').click();
    await page
      .getByRole('dialog', { name: 'Add reference' })
      .getByTestId('reference-import-browse')
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 60000 });
    expect(await waitForViewerAlive(page, 60000)).toBe(true);
    await page.getByTestId('track-gutter-add').first().click();
    const addData = page.getByRole('dialog', { name: 'Add data' });
    await addData.getByRole('tab', { name: 'Files' }).click();
    await addData.getByTestId('add-data-files-choose').click();
    for (const sample of samples) await laneFor(page, sample.bamPath);
    await addData.getByRole('button', { name: 'Close data picker' }).click();
    await expect(addData).toHaveCount(0);
    for (const sample of samples) {
      const lane = await laneFor(page, sample.bamPath);
      const settings = page.getByRole('button', {
        name: new RegExp(`^Open settings for .*${sample.name}\\.bam$`),
      });
      const settingsLabel = await settings.getAttribute('aria-label');
      if (!settingsLabel) throw new Error('Track settings label missing');
      const label = settingsLabel.slice('Open settings for '.length);
      await settings.click();
      const panel = page.getByTestId(`track-settings-form-${lane.trackId}`);
      await panel.getByLabel(`Track height for ${label}`, { exact: true }).fill('176');
      await panel.getByLabel(`Track height for ${label}`, { exact: true }).press('Enter');
      await panel.getByLabel(`Read row height for ${label}`, { exact: true }).fill('1');
      await panel.getByLabel(`Read row height for ${label}`, { exact: true }).press('Enter');
      await panel.getByLabel(`Maximum read rows for ${label}`, { exact: true }).fill('200');
      await panel.getByLabel(`Maximum read rows for ${label}`, { exact: true }).press('Enter');
      const exactCutoff = panel.getByRole('spinbutton', {
        name: `Exact coverage cutoff for ${label}`,
        exact: true,
      });
      await exactCutoff.fill(String(CUTOFF));
      await exactCutoff.press('Enter');
      await expect(
        panel.getByRole('slider', { name: `Coverage cutoff for ${label}`, exact: true })
      ).toHaveAttribute('aria-valuetext', /^Manual cutoff 80×;/u);
      await page.getByRole('button', { name: `Close settings for ${label}`, exact: true }).click();
    }
    const start = reference.contigs[0].lengthBp + READ_START - 51;
    await page.getByLabel('Window size').selectOption('500', { force: true });
    await page.getByLabel('Go to coordinate').fill(String(start + 1));
    await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
    const lanes = await expectComparison(page, samples, reference.contigs[0].lengthBp);
    const viewName = 'RNA and DNA condition comparison';
    await page.getByRole('button', { name: 'Save view', exact: true }).click();
    await page.getByRole('textbox', { name: 'Track view name' }).fill(viewName);
    await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
    const saved = await page.evaluate(() => window.electronAPI.trackViews.list());
    expect(saved.errors).toEqual([]);
    const view = saved.views.find((entry) => entry.document.name === viewName);
    if (!view) throw new Error('Saved RNA/DNA comparison missing');
    expect(view.document.bamTracks.map((track) => track.trackId)).toEqual(
      lanes.map((lane) => lane.trackId)
    );
    expect(view.document.bamTracks.map((track) => track.coverageCutoffDepth)).toEqual([
      CUTOFF,
      CUTOFF,
      CUTOFF,
      CUTOFF,
    ]);
    expect(view.document.bamTracks.map((track) => track.source.bamPath)).toEqual(
      samples.map((sample) => sample.bamPath)
    );
    const tab = page.locator('[role="tab"][aria-selected="true"]').filter({ hasText: viewName });
    await tab.getByRole('button', { name: /^Close /u }).click();
    await expect(tab).toHaveCount(0);
    await page.getByTestId('reference-picker-open').click();
    await library.getByTestId(`saved-track-view-${view.document.id}`).click();
    await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(viewName);
    const restoredLanes = await expectComparison(page, samples, reference.contigs[0].lengthBp);
    expect(restoredLanes.map((lane) => lane.trackId)).toEqual(lanes.map((lane) => lane.trackId));
    for (const lane of restoredLanes) {
      const row = page.getByRole('button', {
        name: new RegExp(
          `^Open settings for .*${samples.find((sample) => sample.bamPath === lane.bamPath)?.name}\\.bam$`
        ),
      });
      const settingsLabel = await row.getAttribute('aria-label');
      if (!settingsLabel) throw new Error('Restored settings label missing');
      const label = settingsLabel.slice('Open settings for '.length);
      await row.click();
      await expect(
        page.getByRole('spinbutton', { name: `Exact coverage cutoff for ${label}`, exact: true })
      ).toHaveValue(String(CUTOFF));
      await page.getByRole('button', { name: `Close settings for ${label}`, exact: true }).click();
    }
  } finally {
    await restoreOpenDialog(electronApp);
  }
});
