import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Page } from '@playwright/test';
import { sourceViewport } from './sequence-find-source';
import { expect, fileTreeItemByName } from '../electron-fixtures';

export function genbankBases(path: string, start: number, end: number): string {
  const origin = /^ORIGIN[^\n]*\n([\s\S]*?)^\/\//mu.exec(readFileSync(path, 'utf8'))?.[1] ?? '';
  const bases = origin
    .replace(/[^A-Za-z]/gu, '')
    .toUpperCase()
    .slice(start - 1, end);
  if (bases.length !== end - start + 1) throw new Error(`${path} has no bases ${start}..${end}.`);
  return bases;
}

export async function pauseFindClock(page: Page) {
  const clockStart = new Date('2026-01-01T00:00:00.000Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
}

export async function openWrapFind(page: Page, path: string) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await fileTreeItemByName(page, basename(path)).dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
  await viewer.click({ position: { x: 24, y: 24 } });
  const shortcut = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
  await page.keyboard.press(shortcut);
  const search = page.getByRole('search', { name: 'Find in sequence' });
  const input = search.getByLabel('Search pattern');
  const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
  await expect(input).toBeVisible();
  return { search, input, rows, shortcut };
}

export async function openVisibleSourceFind(page: Page) {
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
  async function observeMotion(
    snapshots: Array<Record<string, unknown>>,
    options: { query: string; start: number; expectedRange: string; phasePrefix: string }
  ) {
    const { query, start, expectedRange, phasePrefix } = options;
    const initial = await sourceViewport(page, start);
    snapshots.push({ phase: `${phasePrefix}initial`, ...initial });
    await input.fill(query);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText(expectedRange, { exact: true })).toBeVisible();
    await page.clock.runFor(32);
    const inFlight = await sourceViewport(page, start);
    snapshots.push({ phase: `${phasePrefix}in-flight`, ...inFlight });
    await page.clock.runFor(16);
    const moving = await sourceViewport(page, start);
    snapshots.push({ phase: `${phasePrefix}moving`, ...moving });
    return { initial, inFlight, moving };
  }
  return { shell, search, input, rows, observeMotion };
}

export async function waitForFindViewport(page: Page) {
  await page.waitForFunction(() => {
    const state = window as typeof window & {
      __sequenceViewerDiagnostics?: { viewportAnchor?: () => unknown };
    };
    return typeof state.__sequenceViewerDiagnostics?.viewportAnchor === 'function';
  });
}

export function readFindViewport(page: Page) {
  return page.evaluate(() => {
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
          row.paintedBackground.y + row.paintedBackground.height <= anchor.scrollTop + anchor.height
      );
    const physicalViewport = document
      .querySelector('[data-testid="sequence-viewer-container"]')
      ?.querySelector('[data-testid="sequence-scroll-container"]');
    const geometry = physicalViewport
      ? {
          physicalScrollTop: physicalViewport.scrollTop,
          physicalHeight: physicalViewport.clientHeight,
          physicalScrollHeight: physicalViewport.scrollHeight,
        }
      : { physicalScrollTop: null, physicalHeight: null, physicalScrollHeight: null };
    return { ...anchor, currentMatchVisible, ...geometry };
  });
}

export async function readRequiredFindViewport(page: Page) {
  const viewport = await readFindViewport(page);
  if (viewport.physicalScrollTop === null)
    throw new Error('The actual Wrap scroll container is absent');
  return viewport;
}
