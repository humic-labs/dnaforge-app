// @electron-lane linux
import { readElectronRuntime } from './helpers/electron-application-paths';
import {
  pauseFindClock,
  openWrapFind,
  genbankBases,
  waitForFindViewport,
  readFindViewport,
} from './helpers/sequence-find-navigation';
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

test.use({ sidecarOwnership: 'electron' });

for (const theme of ['light', 'dark']) {
  test(`Find replacement owns its pending and resolved results, ${theme}`, async ({
    page,
    workspace,
    electronApp,
  }) => {
    const queryA = genbankBases(workspace.gbFile, 1, 18);
    const queryB = genbankBases(workspace.gbFile, 1001, 1018);
    await page.setViewportSize({ width: 1200, height: 800 });
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    const viewer = page.getByTestId('sequence-viewer-container');
    await expect(viewer).toBeVisible();
    const themeToggle = page.getByRole('button', {
      name: `Switch to ${theme} mode`,
      exact: true,
    });
    if (await themeToggle.isVisible()) await themeToggle.click();
    await expect(page.locator('html')).toHaveClass(
      theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/
    );
    await page.evaluate(() => document.fonts.ready);
    await viewer.click({ position: { x: 24, y: 24 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    const search = page.getByRole('search', { name: 'Find in sequence' });
    const input = search.getByLabel('Search pattern');
    const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
    await expect(input).toBeVisible();
    await expect(search.getByLabel('Search mode: DNA bases')).toBeVisible();

    const runtime = await readElectronRuntime(electronApp);
    await test.info().attach('actual-find-runtime', {
      body: Buffer.from(JSON.stringify({ runtime, queryA, queryB, theme })),
      contentType: 'application/json',
    });

    await pauseFindClock(page);
    await input.fill(queryA);
    await page.clock.runFor(182);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1\s*→\s*18/);

    await input.fill(queryB);
    await page.clock.runFor(32);
    await input.press('Enter');
    await expect(input).toHaveValue(queryB);
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    await expect(
      search.getByRole('button', { name: 'Previous match', exact: true })
    ).toBeDisabled();

    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1001\s*→\s*1018/);
    await page.clock.resume();
    await rows.first().click();
  });
}

test('Find replacement retires an in-flight Wrap navigation before the next query resolves', async ({
  page,
  workspace,
  electronApp,
}) => {
  const queryA = genbankBases(workspace.gbFile, 1, 18);
  const queryB = genbankBases(workspace.gbFile, 1001, 1018);
  const { search, input, rows } = await openWrapFind(page, workspace.gbFile);
  await waitForFindViewport(page);
  const viewport = () => readFindViewport(page);
  const runtime = await readElectronRuntime(electronApp);
  await pauseFindClock(page);
  try {
    const initial = await viewport();
    await input.fill(queryB);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1001\s*→\s*1018/);
    await page.clock.runFor(32);
    const inFlight = await viewport();
    await test.info().attach('actual-find-initial-motion', {
      body: Buffer.from(JSON.stringify({ runtime, initial, inFlight })),
      contentType: 'application/json',
    });
    expect(inFlight.scrollTop).toBeGreaterThan(initial.scrollTop);
    await page.clock.runFor(16);
    const moving = await viewport();
    expect(Math.abs(moving.scrollTop - inFlight.scrollTop)).toBeGreaterThan(0.5);

    await input.fill(queryA);
    await page.clock.runFor(16);
    const revoked = await viewport();
    await input.press('Enter');
    await page.clock.runFor(80);
    const stillPending = await viewport();
    await test.info().attach('actual-find-revoked-navigation', {
      body: Buffer.from(
        JSON.stringify({ runtime, initial, inFlight, moving, revoked, stillPending })
      ),
      contentType: 'application/json',
    });
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    expect(Math.abs(stillPending.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);

    await page.clock.runFor(54);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1\s*→\s*18/);
    await rows.first().click();
    await page.clock.runFor(350);
    const acknowledged = await viewport();
    expect(acknowledged.currentMatchVisible).toBe(true);
    expect(acknowledged.ackMatchesDisplayedLayout).toBe(true);
    expect(acknowledged.presentationPending).toBe(false);
    await test.info().attach('actual-find-current-viewport', {
      body: Buffer.from(JSON.stringify({ runtime, acknowledged })),
      contentType: 'application/json',
    });
  } finally {
    await page.clock.resume();
  }
});

test('Find close and reopen retire an in-flight Wrap navigation before fresh results', async ({
  page,
  workspace,
  electronApp,
}) => {
  const queryA = genbankBases(workspace.gbFile, 1, 18);
  const queryB = genbankBases(workspace.gbFile, 1001, 1018);
  const { search, input, rows, shortcut } = await openWrapFind(page, workspace.gbFile);
  const viewport = () =>
    page.evaluate(() => {
      const state = window as typeof window & {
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
      const diagnostics = state.__sequenceViewerDiagnostics;
      if (!diagnostics || typeof diagnostics.viewportAnchor !== 'function') {
        throw new Error('Wrap viewport is unavailable');
      }
      const physical = document
        .querySelector('[data-testid="sequence-viewer-container"]')
        ?.querySelector('[data-testid="sequence-scroll-container"]');
      if (!(physical instanceof HTMLElement)) throw new Error('Wrap scroll container is absent');
      const anchor = diagnostics.viewportAnchor();
      return {
        ...anchor,
        physicalScrollTop: physical.scrollTop,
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
  await expect.poll(() => viewport().then((value) => value.height)).toBeGreaterThan(0);
  const runtime = await readElectronRuntime(electronApp);
  await pauseFindClock(page);
  try {
    const initial = await viewport();
    await input.fill(queryB);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1001\s*→\s*1018/);
    await page.clock.runFor(32);
    const inFlight = await viewport();
    expect(inFlight.physicalScrollTop).toBeGreaterThan(initial.physicalScrollTop);
    await page.clock.runFor(16);
    const moving = await viewport();
    expect(Math.abs(moving.physicalScrollTop - inFlight.physicalScrollTop)).toBeGreaterThan(0.5);

    await search.getByRole('button', { name: 'Close find bar', exact: true }).click();
    await expect(search).toHaveCount(0);
    await page.clock.runFor(16);
    const closed = await viewport();
    await page.clock.runFor(80);
    const retired = await viewport();
    expect(Math.abs(retired.physicalScrollTop - closed.physicalScrollTop)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(retired.scrollTop - closed.scrollTop)).toBeLessThanOrEqual(0.5);

    await page.keyboard.press(shortcut);
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(rows).toHaveCount(0);
    await input.fill(queryA);
    await page.clock.runFor(32);
    await input.press('Enter');
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    await expect(
      search.getByRole('button', { name: 'Previous match', exact: true })
    ).toBeDisabled();
    const reopenedPending = await viewport();
    expect(
      Math.abs(reopenedPending.physicalScrollTop - retired.physicalScrollTop)
    ).toBeLessThanOrEqual(0.5);
    await page.clock.runFor(118);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1\s*→\s*18/);
    await rows.first().click();
    await page.clock.runFor(350);
    const acknowledged = await viewport();
    expect(acknowledged.currentMatchVisible).toBe(true);
    expect(acknowledged.ackMatchesDisplayedLayout).toBe(true);
    expect(acknowledged.presentationPending).toBe(false);
    await test.info().attach('actual-find-close-reopen-ownership', {
      body: Buffer.from(
        JSON.stringify({
          runtime,
          initial,
          inFlight,
          moving,
          closed,
          retired,
          reopenedPending,
          acknowledged,
        })
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.clock.resume();
  }
});
