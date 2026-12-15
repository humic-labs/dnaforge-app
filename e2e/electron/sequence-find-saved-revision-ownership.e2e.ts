// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { useSequenceStore } from '../../apps/desktop/src/features/sequence/public/store';
import type { Page } from '@playwright/test';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';

const MOTIF = 'AACCGTATCGGTCAGTCA';
const SOURCE_LENGTH = 9000;
const sourceCases = [
  { start: 7000, fill: 'C' },
  { start: 1000, fill: 'T' },
] as const;
function sourceBases(source: { start: number; fill: string }) {
  return (
    source.fill.repeat(source.start) +
    MOTIF +
    source.fill.repeat(SOURCE_LENGTH - source.start - MOTIF.length)
  );
}
function sourceGenBank(source: { start: number; fill: string }) {
  return `LOCUS       FIND_REVISION          9000 bp    DNA     linear SYN 01-JAN-2000\nDEFINITION  Synthetic same-file saved-revision ownership fixture.\nACCESSION   .\nVERSION     .\nFEATURES             Location/Qualifiers\nORIGIN\n        1 ${sourceBases(source).toLowerCase()}\n//\n`;
}
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const path = join(workspace.dir, 'find-saved-revision.gb');
    writeFileSync(path, sourceGenBank(sourceCases[0]), { flag: 'wx' });
    workspace.files.push(path);
    await use(workspace);
  },
});
test.use({ sidecarOwnership: 'electron' });

type SequenceStore = ReturnType<typeof useSequenceStore.getState>;
type NativeProbe = {
  getSequenceStore: () => SequenceStore;
  resolveSequenceDocumentIdForSource: (path: string) => Promise<string | null>;
  getLoadedSequences: () => {
    activeDocumentId: string | null;
    sequences: Array<{ documentId: string; length: number; circular: boolean; dirty: boolean }>;
  };
};
async function sourceIdentity(page: Page, path: string, expected: string) {
  return page.evaluate(
    async ({ path, expected }) => {
      const runtime = window as Window & {
        __test?: NativeProbe;
        __sequenceViewerDiagnostics?: { assemblyDisplay: () => { sequence?: string } };
      };
      if (!runtime.__test || !runtime.__sequenceViewerDiagnostics)
        throw new Error('Actual source authority/readback is absent');
      const documentId = await runtime.__test.resolveSequenceDocumentIdForSource(path);
      const loaded = runtime.__test.getLoadedSequences();
      const source = loaded.sequences.find((sequence) => sequence.documentId === documentId);
      if (!documentId) throw new Error('The actual file document identity is absent');
      const store = runtime.__test.getSequenceStore();
      return {
        documentId,
        active: documentId !== null && loaded.activeDocumentId === documentId,
        length: source?.length,
        circular: source?.circular,
        dirty: source?.dirty,
        version: store.getVersion(documentId),
        savedVersion: store.savedVersions[documentId],
        workingSourceExact: store.sequences[documentId]?.sequence === expected,
        savedSourceExact: store.savedSequences[documentId]?.sequence === expected,
        displayedSourceExact:
          runtime.__sequenceViewerDiagnostics.assemblyDisplay().sequence === expected,
      };
    },
    { path, expected }
  );
}
async function sourceViewport(page: Page, start: number) {
  return page.evaluate((start) => {
    const diagnostics = (
      window as Window & {
        __sequenceViewerDiagnostics?: {
          viewportAnchor: () => {
            scrollTop: number;
            height: number;
            ackMatchesDisplayedLayout: boolean;
            presentationPending: boolean;
          };
          layoutGeometry: () => {
            rows: Array<{
              startPos: number;
              endPos: number;
              paintedBackground: { y: number; height: number };
            }>;
          };
        };
      }
    ).__sequenceViewerDiagnostics;
    const physical = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="sequence-scroll-container"]')
    ).find((element) => element.getBoundingClientRect().height > 0);
    if (!diagnostics || !physical) throw new Error('Actual current Wrap viewport is absent');
    const visibleRows = diagnostics
      .layoutGeometry()
      .rows.filter(
        (row) =>
          row.paintedBackground.y >= physical.scrollTop &&
          row.paintedBackground.y + row.paintedBackground.height <=
            physical.scrollTop + physical.clientHeight
      );
    const coverage = Array.from({ length: 18 }, (_, index) => ({
      position: start + index,
      visible: visibleRows.some(
        (row) => row.startPos <= start + index && row.endPos > start + index
      ),
    }));
    return {
      ...diagnostics.viewportAnchor(),
      physicalScrollTop: physical.scrollTop,
      physicalHeight: physical.clientHeight,
      visibleRows,
      coverage,
      currentMatchVisible: coverage.every((base) => base.visible),
    };
  }, start);
}

test('Find follows a clean saved revision in the same open document and its current Wrap destination', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const first = sourceCases[0];
  const second = sourceCases[1];
  const source = await waitForPackagedSequence(
    workspace.dir,
    join(workspace.dir, 'find-saved-revision.gb')
  );
  const sourcePath = source.product;
  const firstBytes = Buffer.from(sourceGenBank(first));
  const secondBytes = Buffer.from(sourceGenBank(second));
  expect(firstBytes.byteLength).toBe(secondBytes.byteLength);
  expect(readFileSync(sourcePath).equals(firstBytes)).toBe(true);
  const snapshots: Array<Record<string, unknown>> = [];
  await page.setViewportSize({ width: 1200, height: 800 });
  await fileTreeItemByName(page, 'find-saved-revision.gb').dblclick();
  await expect(page.locator('[data-testid="sequence-viewer-container"]:visible')).toBeVisible();
  await expect
    .poll(() => sourceIdentity(page, source.packageRoot, sourceBases(first).toLowerCase()))
    .toMatchObject({
      active: true,
      length: SOURCE_LENGTH,
      circular: false,
      dirty: false,
      workingSourceExact: true,
      savedSourceExact: true,
      displayedSourceExact: true,
    });
  const firstIdentity = await sourceIdentity(
    page,
    source.packageRoot,
    sourceBases(first).toLowerCase()
  );
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator('[data-testid="sequence-viewer-container"]:visible')
    .click({ position: { x: 24, y: 24 } });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  const shell = page.locator('[data-testid="findbar-shell"]:visible');
  const search = shell.getByRole('search', { name: 'Find in sequence' });
  const input = search.getByLabel('Search pattern');
  const rows = shell.getByTestId('findbar-aa-result-row');
  await expect(input).toBeVisible();
  const clockStart = new Date('2026-01-01T00:00:00.000Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  try {
    const initial = await sourceViewport(page, first.start);
    snapshots.push({ phase: 'first-initial', ...initial });
    await input.fill(MOTIF);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText('7001 → 7018', { exact: true })).toBeVisible();
    await page.clock.runFor(32);
    const inFlight = await sourceViewport(page, first.start);
    snapshots.push({ phase: 'first-in-flight', ...inFlight });
    await page.clock.runFor(16);
    const moving = await sourceViewport(page, first.start);
    snapshots.push({ phase: 'first-moving', ...moving });
    expect(inFlight.scrollTop).toBeGreaterThan(initial.scrollTop);
    expect(Math.abs(moving.scrollTop - inFlight.scrollTop)).toBeGreaterThan(0.5);

    writeFileSync(sourcePath, secondBytes, { flag: 'r+' });
    await expect
      .poll(() => sourceIdentity(page, source.packageRoot, sourceBases(second).toLowerCase()))
      .toMatchObject({
        documentId: firstIdentity.documentId,
        active: true,
        length: SOURCE_LENGTH,
        circular: false,
        dirty: false,
        workingSourceExact: true,
        savedSourceExact: true,
        displayedSourceExact: true,
      });
    const secondIdentity = await sourceIdentity(
      page,
      source.packageRoot,
      sourceBases(second).toLowerCase()
    );
    snapshots.push({ phase: 'saved-revision-identity', firstIdentity, secondIdentity });
    expect(secondIdentity.documentId).toBe(firstIdentity.documentId);
    expect(secondIdentity.version).toBeGreaterThan(firstIdentity.version);
    expect(secondIdentity.savedVersion).toBe(secondIdentity.version);
    await expect(rows.getByText('7001 → 7018', { exact: true })).toHaveCount(0);
    await expect(input).toBeVisible();
    await expect(search.getByLabel('Search mode: DNA bases')).toBeVisible();
    if ((await input.inputValue()) !== MOTIF) await input.fill(MOTIF);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText('1001 → 1018', { exact: true })).toBeVisible();
    await rows.first().click();
    await page.clock.runFor(350);
    const current = await sourceViewport(page, second.start);
    snapshots.push({ phase: 'saved-revision-current', ...current });
    expect(current.currentMatchVisible).toBe(true);
    expect(current.ackMatchesDisplayedLayout).toBe(true);
    expect(current.presentationPending).toBe(false);
    expect(Math.abs(current.scrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(0.5);
    await page.clock.runFor(80);
    const stable = await sourceViewport(page, second.start);
    snapshots.push({ phase: 'saved-revision-stable', ...stable });
    expect(Math.abs(stable.physicalScrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(0.5);
    expect(stable.currentMatchVisible).toBe(true);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText('1001 → 1018', { exact: true })).toBeVisible();
    const finalIdentity = await sourceIdentity(
      page,
      source.packageRoot,
      sourceBases(second).toLowerCase()
    );
    snapshots.push({ phase: 'saved-revision-final-identity', ...finalIdentity });
    expect(finalIdentity).toMatchObject({
      documentId: firstIdentity.documentId,
      active: true,
      dirty: false,
      workingSourceExact: true,
      savedSourceExact: true,
      displayedSourceExact: true,
    });
    expect(finalIdentity.version).toBeGreaterThanOrEqual(secondIdentity.version);
    expect(finalIdentity.savedVersion).toBe(finalIdentity.version);
    expect(readFileSync(sourcePath).equals(secondBytes)).toBe(true);
    snapshots.push({
      phase: 'owned-disk-revision',
      beforeSha256: createHash('sha256').update(firstBytes).digest('hex'),
      afterSha256: createHash('sha256').update(secondBytes).digest('hex'),
      sizeBytes: secondBytes.byteLength,
    });
  } finally {
    await page.clock.resume();
    const runtime = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      appPath: app.getAppPath(),
      executable: process.execPath,
    }));
    await info.attach('actual-saved-revision-find-ownership', {
      body: Buffer.from(
        JSON.stringify(
          {
            runtime,
            snapshots,
            scope:
              'One owned same-length native saved-file revision, actual clean reload and final current Wrap destination; not every transient frame, dirty-file conflict, Sanger, cloud sync or whole-parent qualification',
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  }
});
