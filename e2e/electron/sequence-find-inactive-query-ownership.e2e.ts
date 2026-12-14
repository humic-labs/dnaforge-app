// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';

const MOTIF = 'AACCGTATCGGTCAGTCA';
const RECOVERY_MOTIF = 'GGCATCCGCTTACAGACA';
const SOURCE_LENGTH = 30000;
const OLD_START = 27000;
const CURRENT_START = 1000;
const inactiveCases = [
  { kind: 'invalid', query: '??', status: 'Invalid pattern' },
  { kind: 'short', query: 'A', status: 'type 2+ chars' },
  { kind: 'broad', query: 'NN', status: 'Too many matches' },
  { kind: 'zero-hit', query: 'TTTTTTTTTTTTTTTTTT', status: 'No matches' },
] as const;
function sourceBases() {
  return (
    'C'.repeat(CURRENT_START) +
    RECOVERY_MOTIF +
    'C'.repeat(OLD_START - CURRENT_START - RECOVERY_MOTIF.length) +
    MOTIF +
    'C'.repeat(SOURCE_LENGTH - OLD_START - MOTIF.length)
  );
}
function sourceGenBank() {
  return `LOCUS       FIND_INACTIVE       30000 bp    DNA     linear SYN 01-JAN-2000\nDEFINITION  Synthetic inactive-query ownership fixture.\nACCESSION   .\nVERSION     .\nFEATURES             Location/Qualifiers\nORIGIN\n        1 ${sourceBases().toLowerCase()}\n//\n`;
}
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const path = join(workspace.dir, 'find-inactive-query.gb');
    writeFileSync(path, sourceGenBank(), { flag: 'wx' });
    workspace.files.push(path);
    await use(workspace);
  },
});
test.use({ sidecarOwnership: 'electron' });

type NativeProbe = {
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
      return {
        documentId,
        active: documentId !== null && loaded.activeDocumentId === documentId,
        length: source?.length,
        circular: source?.circular,
        dirty: source?.dirty,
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

for (const inactive of inactiveCases) {
  test(`Find ${inactive.kind} query retires in-flight Wrap navigation and permits a fresh result`, async ({
    page,
    workspace,
    electronApp,
  }, info) => {
    const source = await waitForPackagedSequence(
      workspace.dir,
      join(workspace.dir, 'find-inactive-query.gb')
    );
    const sourcePath = source.product;
    const diskBefore = readFileSync(sourcePath);
    const snapshots: Array<Record<string, unknown>> = [];
    await page.setViewportSize({ width: 1200, height: 800 });
    await fileTreeItemByName(page, 'find-inactive-query.gb').dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]:visible')).toBeVisible();
    await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
    await expect
      .poll(() => sourceIdentity(page, source.packageRoot, sourceBases().toLowerCase()))
      .toMatchObject({
        active: true,
        length: SOURCE_LENGTH,
        circular: false,
        dirty: false,
        displayedSourceExact: true,
      });
    const identity = await sourceIdentity(page, source.packageRoot, sourceBases().toLowerCase());
    snapshots.push({ phase: 'source-identity', ...identity });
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
      const initial = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'initial', ...initial });
      await input.fill(MOTIF);
      await page.clock.runFor(150);
      await expect(rows).toHaveCount(1);
      await expect(rows.first().getByText('27001 → 27018', { exact: true })).toBeVisible();
      await page.clock.runFor(32);
      const inFlight = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'in-flight', ...inFlight });
      await page.clock.runFor(16);
      const moving = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'moving', ...moving });
      expect(inFlight.physicalScrollTop).toBeGreaterThan(initial.physicalScrollTop);
      expect(Math.abs(moving.physicalScrollTop - inFlight.physicalScrollTop)).toBeGreaterThan(0.5);

      await input.fill(inactive.query);
      await page.clock.runFor(16);
      const revoked = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'revoked', ...revoked });
      await input.press('Enter');
      await page.clock.runFor(80);
      const pending = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'inactive-pending', ...pending });
      await expect(input).toHaveValue(inactive.query);
      await expect(rows).toHaveCount(0);
      await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
      await expect(
        search.getByRole('button', { name: 'Previous match', exact: true })
      ).toBeDisabled();
      expect(Math.abs(pending.physicalScrollTop - revoked.physicalScrollTop)).toBeLessThanOrEqual(
        0.5
      );
      expect(Math.abs(pending.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);

      await page.clock.runFor(54);
      await expect(search.getByText(inactive.status, { exact: true })).toBeVisible();
      await input.press('Shift+Enter');
      await page.clock.runFor(350);
      const settled = await sourceViewport(page, OLD_START);
      snapshots.push({ phase: 'inactive-settled', ...settled });
      await expect(rows).toHaveCount(0);
      await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
      await expect(
        search.getByRole('button', { name: 'Previous match', exact: true })
      ).toBeDisabled();
      expect(Math.abs(settled.physicalScrollTop - revoked.physicalScrollTop)).toBeLessThanOrEqual(
        0.5
      );
      expect(Math.abs(settled.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);
      expect(settled.ackMatchesDisplayedLayout).toBe(true);
      expect(settled.presentationPending).toBe(false);

      await input.fill(RECOVERY_MOTIF);
      await page.clock.runFor(150);
      await expect(rows).toHaveCount(1);
      await expect(rows.first().getByText('1001 → 1018', { exact: true })).toBeVisible();
      await rows.first().click();
      await page.clock.runFor(350);
      const current = await sourceViewport(page, CURRENT_START);
      snapshots.push({ phase: 'current-recovery', ...current });
      expect(current.currentMatchVisible).toBe(true);
      expect(current.ackMatchesDisplayedLayout).toBe(true);
      expect(current.presentationPending).toBe(false);
      expect(Math.abs(current.scrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(0.5);
      await page.clock.runFor(80);
      const stable = await sourceViewport(page, CURRENT_START);
      snapshots.push({ phase: 'current-stable', ...stable });
      expect(stable.currentMatchVisible).toBe(true);
      expect(Math.abs(stable.physicalScrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(
        0.5
      );
      expect(readFileSync(sourcePath).equals(diskBefore)).toBe(true);
    } finally {
      await page.clock.resume();
      const runtime = await electronApp.evaluate(({ app }) => ({
        version: app.getVersion(),
        appPath: app.getAppPath(),
        executable: process.execPath,
      }));
      await info.attach('actual-inactive-query-find-ownership', {
        body: Buffer.from(
          JSON.stringify(
            {
              runtime,
              inactive,
              sourceSha256: createHash('sha256').update(diskBefore).digest('hex'),
              snapshots,
              scope:
                'One owned native Wrap inactive-query transition and valid recovery; no pixel-level highlight, every transient frame, Sanger, release or whole-parent qualification',
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
    }
  });
}
