// @electron-lane linux
import { basename } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

function genbankBases(path: string, start: number, end: number): string {
  const origin = /^ORIGIN[^\n]*\n([\s\S]*?)^\/\//mu.exec(readFileSync(path, 'utf8'))?.[1] ?? '';
  const bases = origin
    .replace(/[^A-Za-z]/gu, '')
    .toUpperCase()
    .slice(start - 1, end);
  if (bases.length !== end - start + 1) throw new Error(`${path} has no bases ${start}..${end}.`);
  return bases;
}
test.use({ sidecarOwnership: 'electron' });

test('Find mode replacement retires in-flight Wrap navigation and permits current DNA recovery', async ({
  page,
  workspace,
  electronApp,
}) => {
  const queryA = genbankBases(workspace.gbFile, 1, 18);
  const queryB = genbankBases(workspace.gbFile, 1001, 1018);
  const originalBytes = readFileSync(workspace.gbFile);
  await page.setViewportSize({ width: 1200, height: 800 });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
  await viewer.click({ position: { x: 24, y: 24 } });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  const search = page.getByRole('search', { name: 'Find in sequence' });
  const input = search.getByLabel('Search pattern');
  const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
  await expect(input).toBeVisible();
  await page.waitForFunction(() => {
    const state = window as typeof window & {
      __sequenceViewerDiagnostics?: { viewportAnchor?: () => unknown };
    };
    return typeof state.__sequenceViewerDiagnostics?.viewportAnchor === 'function';
  });
  const viewport = () =>
    page.evaluate(() => {
      const state = window as typeof window & {
        __sequenceViewerDiagnostics?: {
          viewportAnchor: () => {
            scrollTop: number;
            height: number;
            topBp: number | null;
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
      if (!state.__sequenceViewerDiagnostics) throw new Error('Wrap viewport is unavailable');
      const anchor = state.__sequenceViewerDiagnostics.viewportAnchor();
      const currentMatchVisible = state.__sequenceViewerDiagnostics
        .layoutGeometry()
        .rows.some(
          (row) =>
            row.startPos <= 0 &&
            row.endPos >= 18 &&
            row.paintedBackground.y >= anchor.scrollTop &&
            row.paintedBackground.y + row.paintedBackground.height <=
              anchor.scrollTop + anchor.height
        );
      const physicalViewport = document
        .querySelector('[data-testid="sequence-viewer-container"]')
        ?.querySelector('[data-testid="sequence-scroll-container"]');
      if (!physicalViewport) throw new Error('The actual Wrap scroll container is absent');
      return {
        ...anchor,
        currentMatchVisible,
        physicalScrollTop: physicalViewport.scrollTop,
        physicalHeight: physicalViewport.clientHeight,
        physicalScrollHeight: physicalViewport.scrollHeight,
      };
    });
  const runtime = await electronApp.evaluate(({ app }) => ({
    version: app.getVersion(),
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
  const clockStart = new Date('2026-01-01T00:00:00.000Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  try {
    const initial = await viewport();
    await input.fill(queryB);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1001\s*→\s*1018/);
    await page.clock.runFor(32);
    const inFlight = await viewport();
    await test.info().attach('actual-wrap-mode-initial-motion', {
      body: Buffer.from(JSON.stringify({ runtime, initial, inFlight })),
      contentType: 'application/json',
    });
    expect(inFlight.scrollTop).toBeGreaterThan(initial.scrollTop);
    await page.clock.runFor(16);
    const moving = await viewport();
    expect(Math.abs(moving.scrollTop - inFlight.scrollTop)).toBeGreaterThan(0.5);

    await search.getByRole('button', { name: 'Search mode: DNA bases', exact: true }).click();
    await expect(
      search.getByRole('button', { name: 'Search mode: AA and features', exact: true })
    ).toBeVisible();
    await page.clock.runFor(16);
    const revoked = await viewport();
    await input.press('Enter');
    await page.clock.runFor(80);
    const pending = await viewport();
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
    await expect(input).toHaveValue(queryB);
    await expect(search.getByText('No matches', { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await input.press('Shift+Enter');
    await page.clock.runFor(350);
    const settled = await viewport();
    expect(Math.abs(settled.physicalScrollTop - revoked.physicalScrollTop)).toBeLessThanOrEqual(
      0.5
    );
    expect(Math.abs(settled.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);

    await search.getByRole('button', { name: 'Search mode: AA and features', exact: true }).click();
    await expect(
      search.getByRole('button', { name: 'Search mode: DNA bases', exact: true })
    ).toBeVisible();
    await input.fill(queryA);
    await page.clock.runFor(32);
    await input.press('Enter');
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    const recoveryPending = await viewport();
    expect(
      Math.abs(recoveryPending.physicalScrollTop - settled.physicalScrollTop)
    ).toBeLessThanOrEqual(0.5);
    await page.clock.runFor(118);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1\s*→\s*18/);
    await rows.first().click();
    await page.clock.runFor(350);
    const current = await viewport();
    expect(current.currentMatchVisible).toBe(true);
    expect(current.ackMatchesDisplayedLayout).toBe(true);
    expect(current.presentationPending).toBe(false);
    await page.clock.runFor(80);
    const stable = await viewport();
    expect(stable.currentMatchVisible).toBe(true);
    expect(Math.abs(stable.physicalScrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(stable.scrollTop - current.scrollTop)).toBeLessThanOrEqual(0.5);
    await test.info().attach('actual-wrap-find-mode-ownership', {
      body: Buffer.from(
        JSON.stringify({
          runtime,
          sourceSha256: createHash('sha256').update(originalBytes).digest('hex'),
          initial,
          inFlight,
          moving,
          revoked,
          pending,
          settled,
          recoveryPending,
          current,
          stable,
        })
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.clock.resume();
  }
  expect(readFileSync(workspace.gbFile).equals(originalBytes)).toBe(true);
});
