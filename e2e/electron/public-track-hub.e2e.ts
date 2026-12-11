// @electron-lane macos-gpu
import type { Page } from '@playwright/test';
import type { IndexedGenomeDataTrackState } from '../../apps/desktop/src/shared/indexed-genome';
import { expect, test } from './electron-fixtures';
import { openHostedReferenceFromLibrary } from './fixtures/reference-library';

const hub = 'https://example.org/hg38/hub.txt';
const tracks = [
  {
    key: 'hubGenes',
    label: 'Example hub genes',
    format: 'bigbed',
    file: 'genes.bb',
    coordinate: '15000',
  },
  {
    key: 'hubSignal',
    label: 'Example hub signal',
    format: 'bigwig',
    file: 'signal.bw',
    coordinate: '925000',
  },
];

test.use({ sidecarOwnership: 'electron' });

function trackSource(page: Page, label: string) {
  return page.evaluate((label) => {
    type Panel = {
      tabs: Array<{ indexedGenome?: { dataTracks?: IndexedGenomeDataTrackState[] } }>;
    };
    const store = (
      window as unknown as { __canvasStore: { getState(): { panels: Record<string, Panel> } } }
    ).__canvasStore;
    const track = Object.values(store.getState().panels)
      .flatMap((panel) => panel.tabs)
      .flatMap((tab) => tab.indexedGenome?.dataTracks ?? [])
      .find((track) => track.label === label);
    if (!track) return null;
    const { source } = track;
    return {
      id: track.trackId,
      visible: track.visible,
      format: source.formatId,
      input: source.input,
      provenance: source.provenance,
      reference: source.referenceReceipt,
    };
  }, label);
}

test('connecting a catalog hub preserves both signal and gene tracks after reload', async ({
  page,
}, info) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByTestId('reference-picker-open').click();
  const library = page.getByRole('region', { name: 'Reference genome library' });
  await openHostedReferenceFromLibrary(library.getByTestId('reference-hosted-grch38'), {
    timeoutMs: 360_000,
  });
  await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
    'data-coordinate-ready',
    'true',
    { timeout: 120_000 }
  );
  await page.getByTestId('track-gutter-add').click();
  const dialog = page.getByRole('dialog', { name: 'Add data' });
  await dialog.getByTestId('add-track-hubs-toggle').click();
  await dialog.getByLabel('Track hub URL').fill(hub);
  await dialog.getByRole('button', { name: 'Connect hub' }).click();
  await expect(dialog.getByTestId(`ucsc-catalog-source-${hub}`)).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 45_000 }
  );
  for (const track of tracks) {
    const row = dialog.getByTestId(`ucsc-track-result-${track.key}`);
    await expect(row).toContainText(track.label);
    await row.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(row.getByTestId(`ucsc-track-added-${track.key}`)).toBeVisible({ timeout: 60_000 });
  }
  await dialog.getByTestId('add-track-hubs-toggle').click();
  await expect(dialog.getByRole('list', { name: 'Connected track hubs' })).toContainText(hub);
  await dialog.getByRole('button', { name: 'Browse public hubs' }).click();
  await expect(
    dialog
      .getByRole('list', { name: 'Public track hubs' })
      .getByRole('listitem')
      .filter({ hasText: 'Example GRCh38 hub' })
  ).toContainText('Connected');
  await dialog.getByRole('button', { name: 'Close data picker' }).click();

  const inspectTracks = async () => {
    const receipts = [];
    for (const track of tracks) {
      await expect(page.getByRole('checkbox', { name: `Show ${track.label}` })).toBeChecked();
      const source = await trackSource(page, track.label);
      expect(source).toMatchObject({
        visible: true,
        format: track.format,
        input: { kind: 'url', url: new URL(track.file, hub).href },
        provenance: { provider: 'ucsc', sourceKind: 'ucsc-hub', hubUrl: hub, ucscGenome: 'hg38' },
        reference: { status: 'compatible' },
      });
      expect(source!.reference?.checkedContigs).toBeGreaterThan(0);
      await page.getByLabel('Window size').selectOption('50000', { force: true });
      await page.getByLabel('Go to coordinate').fill(track.coordinate);
      await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
      await expect
        .poll(
          () =>
            page.evaluate((id) => {
              const state = (
                window as unknown as {
                  __ucscTrackDebug?: { status: string; recordCounts: Record<string, number> };
                }
              ).__ucscTrackDebug;
              return state?.status === 'ready' ? (state.recordCounts[id] ?? 0) : 0;
            }, source!.id),
          { timeout: 45_000 }
        )
        .toBeGreaterThan(0);
      receipts.push(source);
    }
    return receipts;
  };
  const attached = await inspectTracks();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
  expect(await inspectTracks()).toEqual(attached);
  expect(errors).toEqual([]);
  await info.attach('attached-hub-tracks', {
    contentType: 'application/json',
    body: JSON.stringify(attached),
  });
});
