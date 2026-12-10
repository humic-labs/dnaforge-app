// @electron-lane linux
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { parseAb1 } from '@waypoint/sequence-utils';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';

const fileName = 'clean-fwd-pPCY505.ab1';
const fixturePath = join(__dirname, '../../test-fixtures/sanger', fileName);
const savedBases = parseAb1(readFileSync(fixturePath), fileName).sequence;
const firstStart = 100;
const secondStart = 500;
const queryA = savedBases.slice(firstStart, firstStart + 18).toUpperCase();
const queryB = savedBases.slice(secondStart, secondStart + 18).toUpperCase();
const inactiveCases = [
  { kind: 'invalid', query: '??', status: 'Invalid pattern' },
  { kind: 'short', query: 'A', status: 'type 2+ chars' },
  { kind: 'zero-hit', query: 'TTTTTTTTTTTTTTTTTT', status: 'No matches' },
] as const;
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const path = join(workspace.dir, fileName);
    copyFileSync(fixturePath, path);
    workspace.files.push(path);
    await use(workspace);
  },
});
test.use({ sidecarOwnership: 'electron' });

type ReadRenderer = {
  getCurrentPathMapper: () => {
    viewStartBp: number;
    viewEndBp: number;
    pixelsPerBp: number;
    bpLeftX: (position: number) => number;
  } | null;
  getTrackDiagnostics: (lane: string) => {
    kind: string | null;
    paintCount: number;
    channelStrokes: number;
    baseGlyphs: number;
    visibleStart: number;
    visibleEnd: number;
  } | null;
};

async function readDestination(page: Page, laneId: string, position: number) {
  return page.evaluate(
    ({ laneId, position }) => {
      const renderer = (
        window as Window & {
          __webglRendererByProduct?: { indexed?: ReadRenderer };
        }
      ).__webglRendererByProduct?.indexed;
      const path = renderer?.getCurrentPathMapper();
      const lane = renderer?.getTrackDiagnostics(laneId);
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="shared-sequence-read-viewer"] [data-testid="indexed-genome-webgl-map"] canvas'
      );
      if (!path || !lane || !canvas) throw new Error('The actual Sanger read renderer is absent');
      return {
        start: path.viewStartBp,
        end: path.viewEndBp,
        pixelsPerBp: path.pixelsPerBp,
        firstBaseX: path.bpLeftX(position),
        lastBaseX: path.bpLeftX(position + 18),
        physicalWidth: canvas.clientWidth,
        performanceNowMs: performance.now(),
        lane,
      };
    },
    { laneId, position }
  );
}

for (const inactive of inactiveCases) {
  test(`Sanger read Find ${inactive.kind} input deactivates navigation and permits a fresh result`, async ({
    page,
    workspace,
    electronApp,
  }, info) => {
    expect(queryA).toMatch(/^[ACGT]{18}$/);
    expect(queryB).toMatch(/^[ACGT]{18}$/);
    expect(queryA).not.toBe(queryB);
    const ownedPath = join(workspace.dir, fileName);
    const originalBytes = readFileSync(ownedPath);
    await page.setViewportSize({ width: 1200, height: 800 });
    const clockStart = new Date('2026-01-01T00:00:00.000Z');
    await page.clock.install({ time: clockStart });
    await page.evaluate(() => {
      (window as Window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await fileTreeItemByName(page, fileName).dblclick();
    const readViewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(readViewer).toBeVisible();
    const laneId = (await readViewer.getAttribute('data-read-lane-ids'))?.split(',')[0];
    if (!laneId || !laneId.startsWith('sanger-direct-')) {
      throw new Error('The active document does not own a native Sanger lane');
    }
    await expect
      .poll(() =>
        page.evaluate(async (path) => {
          const bridge = (
            window as Window & {
              __test?: {
                resolveSequenceDocumentIdForSource: (path: string) => Promise<string | null>;
                getLoadedSequences: () => {
                  activeDocumentId: string | null;
                  sequences: Array<{ documentId: string; length: number; dirty: boolean }>;
                };
              };
            }
          ).__test;
          if (!bridge) throw new Error('Actual native document authority is absent');
          const id = await bridge.resolveSequenceDocumentIdForSource(path);
          const state = bridge.getLoadedSequences();
          return (
            id !== null &&
            state.activeDocumentId === id &&
            state.sequences.some(
              (sequence) => sequence.documentId === id && sequence.length > 518 && !sequence.dirty
            )
          );
        }, ownedPath)
      )
      .toBe(true);
    await page.getByRole('slider', { name: 'Zoom', exact: true }).fill('100');
    await expect
      .poll(async () => (await readDestination(page, laneId, firstStart)).pixelsPerBp)
      .toBeGreaterThanOrEqual(7);
    await readViewer.click({ position: { x: 24, y: 24 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    const search = page.getByRole('search', { name: 'Find in sequence' });
    const input = search.getByLabel('Search pattern');
    const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
    await expect(input).toBeVisible();
    await expect(search.getByLabel('Search mode: DNA bases')).toBeVisible();
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
    const snapshots: Array<Record<string, unknown>> = [];
    try {
      const ready = await readDestination(page, laneId, firstStart);
      snapshots.push({ phase: 'navigation-ready', ...ready });
      await input.fill(queryA);
      await page.clock.runFor(150);
      await expect(rows).toHaveCount(1);
      await expect(rows.first().getByText('101 → 118', { exact: true })).toBeVisible();
      await rows.first().click();
      await page.clock.runFor(350);
      const first = await readDestination(page, laneId, firstStart);
      snapshots.push({ phase: 'first-current', ...first });
      expect(first.performanceNowMs).toBeGreaterThan(ready.performanceNowMs);
      expect(first.lane.paintCount).toBeGreaterThan(ready.lane.paintCount);
      expect(first.firstBaseX).toBeGreaterThanOrEqual(0);
      expect(first.lastBaseX).toBeLessThanOrEqual(first.physicalWidth);
      expect(first.lane.kind).toBe('sanger');
      expect(first.lane.baseGlyphs).toBeGreaterThan(0);

      await input.fill(inactive.query);
      await page.clock.runFor(32);
      await input.press('Enter');
      await expect(rows).toHaveCount(0);
      await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
      await expect(
        search.getByRole('button', { name: 'Previous match', exact: true })
      ).toBeDisabled();
      const pending = await readDestination(page, laneId, firstStart);
      snapshots.push({ phase: 'inactive-pending', ...pending });
      expect(Math.abs((pending.start - first.start) * first.pixelsPerBp)).toBeLessThanOrEqual(0.5);
      expect(Math.abs((pending.end - first.end) * first.pixelsPerBp)).toBeLessThanOrEqual(0.5);

      await page.clock.runFor(118);
      await expect(search.getByText(inactive.status, { exact: true })).toBeVisible();
      await input.press('Shift+Enter');
      await page.clock.runFor(350);
      const settled = await readDestination(page, laneId, firstStart);
      snapshots.push({ phase: 'inactive-settled', ...settled });
      await expect(input).toHaveValue(inactive.query);
      await expect(rows).toHaveCount(0);
      await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
      await expect(
        search.getByRole('button', { name: 'Previous match', exact: true })
      ).toBeDisabled();
      expect(Math.abs((settled.start - first.start) * first.pixelsPerBp)).toBeLessThanOrEqual(0.5);
      expect(Math.abs((settled.end - first.end) * first.pixelsPerBp)).toBeLessThanOrEqual(0.5);
      expect(settled.performanceNowMs).toBeGreaterThan(first.performanceNowMs);
      expect(settled.lane.kind).toBe('sanger');
      expect(settled.lane.baseGlyphs).toBeGreaterThan(0);

      await input.fill(queryB);
      await page.clock.runFor(150);
      await expect(rows).toHaveCount(1);
      await expect(rows.first().getByText('501 → 518', { exact: true })).toBeVisible();
      await rows.first().click();
      await page.clock.runFor(350);
      const current = await readDestination(page, laneId, secondStart);
      snapshots.push({ phase: 'recovery-current', ...current });
      expect(current.start).toBeGreaterThan(first.end);
      expect(current.firstBaseX).toBeGreaterThanOrEqual(0);
      expect(current.lastBaseX).toBeLessThanOrEqual(current.physicalWidth);
      expect(current.lane.kind).toBe('sanger');
      expect(current.lane.baseGlyphs).toBeGreaterThan(0);
      expect(current.lane.paintCount).toBeGreaterThan(first.lane.paintCount);
      expect(current.performanceNowMs).toBeGreaterThan(settled.performanceNowMs);
      await page.clock.runFor(80);
      const stable = await readDestination(page, laneId, secondStart);
      snapshots.push({ phase: 'recovery-stable', ...stable });
      expect(Math.abs((stable.start - current.start) * current.pixelsPerBp)).toBeLessThanOrEqual(
        0.5
      );
      expect(Math.abs((stable.end - current.end) * current.pixelsPerBp)).toBeLessThanOrEqual(0.5);
      expect(stable.firstBaseX).toBeGreaterThanOrEqual(0);
      expect(stable.lastBaseX).toBeLessThanOrEqual(stable.physicalWidth);
    } finally {
      await page.clock.resume();
      const runtime = await electronApp.evaluate(({ app }) => ({
        version: app.getVersion(),
        appPath: app.getAppPath(),
        executable: process.execPath,
      }));
      await info.attach(`actual-sanger-${inactive.kind}-find-ownership`, {
        body: Buffer.from(
          JSON.stringify(
            {
              runtime,
              laneId,
              inactive,
              sourceSha256: createHash('sha256').update(originalBytes).digest('hex'),
              snapshots,
              scope:
                'One native Sanger inactive-query state and valid read-viewport recovery; no animated-camera oracle, pixel highlight, AppKit motion,120Hz, assembly Tracks, scientific usefulness, release or whole-parent qualification',
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
    }
    expect(readFileSync(ownedPath).equals(originalBytes)).toBe(true);
  });
}
