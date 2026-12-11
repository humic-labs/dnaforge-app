// @electron-lane linux
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { useSequenceStore } from '../../apps/desktop/src/features/sequence/public/store';
import { test, expect, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';

test.use({ sidecarOwnership: 'electron' });

type SequenceStore = ReturnType<typeof useSequenceStore.getState>;
type StoreProbe = {
  getSequenceStore: () => SequenceStore;
};

async function sourceSnapshot(page: Page, documentId: string) {
  return page.evaluate((id) => {
    const bridge = (window as Window & { __test?: StoreProbe }).__test;
    if (!bridge) throw new Error('The actual document store bridge is absent');
    const store = bridge.getSequenceStore();
    const working = store.sequences[id];
    const draft = store.drafts[id];
    if (!working || !draft) throw new Error('The owned document or editor draft is absent');
    return {
      working: working.sequence,
      draft: draft.sequence,
      dirty: store.dirtyPaths[id] === true,
    };
  }, documentId);
}

async function viewportSnapshot(page: Page) {
  return page.evaluate(() => {
    const probe = window as Window & {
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
    };
    const diagnostics = probe.__sequenceViewerDiagnostics;
    if (!diagnostics) throw new Error('The active Wrap renderer has no actual viewport readback');
    const anchor = diagnostics.viewportAnchor();
    const viewport = document.querySelector(
      '[data-testid="sequence-viewer-container"] [data-testid="sequence-scroll-container"]'
    );
    if (!viewport) throw new Error('The physical Wrap scroll container is absent');
    return {
      ...anchor,
      physicalScrollTop: viewport.scrollTop,
      currentMatchVisible: diagnostics
        .layoutGeometry()
        .rows.some(
          (row) =>
            row.startPos <= 0 &&
            row.endPos >= 18 &&
            row.paintedBackground.y >= anchor.scrollTop &&
            row.paintedBackground.y + row.paintedBackground.height <=
              anchor.scrollTop + anchor.height
        ),
    };
  });
}

test('Find follows the unsaved editor draft and retires its matches on discard', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const motif = 'AACCGTATCGGTCAGTCA';
  const reverseMotif = 'TGACTGACCGATACGGTT';
  const diskBefore = readFileSync(workspace.gbFile);
  const saved = parseGenBankFull(diskBefore.toString('utf8')).sequence;
  expect(saved.toUpperCase()).not.toContain(motif);
  expect(saved.toUpperCase()).not.toContain(reverseMotif);
  await page.setViewportSize({ width: 1200, height: 800 });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  expect((await sourceSnapshot(page, documentId)).working).toBe(saved);
  await viewer.click({ position: { x: 24, y: 24 } });
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+f`);
  const search = page.getByRole('search', { name: 'Find in sequence' });
  const input = search.getByLabel('Search pattern');
  const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
  await input.fill(motif);
  await expect(search).toHaveAttribute('aria-busy', 'false');
  await expect(rows).toHaveCount(0);
  await search.getByRole('button', { name: 'Close find bar', exact: true }).click();

  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await viewer.click({ position: { x: 24, y: 24 } });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    const bridge = (window as Window & { __test?: StoreProbe }).__test;
    if (!bridge) throw new Error('The actual document store bridge is absent');
    bridge.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type(motif);
  await expect
    .poll(() => sourceSnapshot(page, documentId))
    .toEqual({
      working: motif + saved,
      draft: motif + saved,
      dirty: true,
    });
  expect(readFileSync(workspace.gbFile)).toEqual(diskBefore);
  await page.keyboard.press(`${modifier}+f`);
  await expect(input).toBeVisible();
  const clockStart = new Date('2026-01-01T00:00:00.000Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  try {
    await input.fill(motif);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText('1 → 18', { exact: true })).toBeVisible();
    await rows.first().click();
    await page.clock.runFor(350);
    const acknowledgedDraft = await viewportSnapshot(page);
    expect(acknowledgedDraft.currentMatchVisible).toBe(true);
    expect(acknowledgedDraft.ackMatchesDisplayedLayout).toBe(true);
    expect(acknowledgedDraft.presentationPending).toBe(false);

    await page.getByTestId('edit-mode-discard-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
    await expect
      .poll(() => sourceSnapshot(page, documentId))
      .toEqual({
        working: saved,
        draft: saved,
        dirty: false,
      });
    await expect(input).toHaveValue(motif);
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    await expect(
      search.getByRole('button', { name: 'Previous match', exact: true })
    ).toBeDisabled();
    const discarded = await viewportSnapshot(page);
    await input.press('Enter');
    await page.clock.runFor(80);
    const pending = await viewportSnapshot(page);
    expect(Math.abs(pending.physicalScrollTop - discarded.physicalScrollTop)).toBeLessThanOrEqual(
      0.5
    );
    await page.clock.runFor(70);
    await expect(search).toHaveAttribute('aria-busy', 'false');
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    const current = await viewportSnapshot(page);
    expect(Math.abs(current.physicalScrollTop - discarded.physicalScrollTop)).toBeLessThanOrEqual(
      0.5
    );
    expect(readFileSync(workspace.gbFile)).toEqual(diskBefore);
    const runtime = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      appPath: app.getAppPath(),
      executable: process.execPath,
    }));
    await info.attach('actual-draft-discard-search-authority', {
      body: Buffer.from(
        JSON.stringify(
          {
            runtime,
            acknowledgedDraft,
            discarded,
            pending,
            current,
            savedFileSha256: createHash('sha256').update(diskBefore).digest('hex'),
            savedLength: saved.length,
            draftLength: saved.length + motif.length,
            savedAndDiscardedMatches: 0,
            draftMatches: 1,
            nativeDiscardWithoutSave: true,
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.clock.resume();
  }
});
