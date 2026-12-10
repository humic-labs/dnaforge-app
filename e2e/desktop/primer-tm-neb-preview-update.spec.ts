import { test, expect, ensureWorkspaceSelected, type Page } from './base-fixtures';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const FIXTURE_PATH = '/mock/test/workspace/e2e1652-primer-tm-target.gb';
const FIXTURE_CONTENT = readFileSync(
  join(process.cwd(), 'test-fixtures', 'sequences', 'circular', 'pUC19.gb'),
  'utf8'
);

type RangeSelection = { kind: 'range'; start: number; end: number };

async function openFixture(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);
  await page.evaluate(
    ({ path, content }) => {
      if (!window.__mockUtils?.setMockFileContent) throw new Error('mockUtils not available');
      window.__mockUtils.setMockFileContent(path, content);
      const openFile = (window as unknown as DesktopTestWindow).__test?.openFile as
        | ((path: string) => string)
        | undefined;
      if (!openFile) throw new Error('window.__test.openFile not available');
      openFile(path);
    },
    { path: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
}

async function selectedRange(page: Page): Promise<RangeSelection | null> {
  return page.evaluate((path) => {
    return ((window as unknown as DesktopTestWindow).__test?.workspaceSelection?.[path]
      ?.selection ?? null) as RangeSelection;
  }, FIXTURE_PATH);
}

async function openPrimerCreationFromDrag(page: Page): Promise<void> {
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing 2D sequence canvas bounding box');
  const xStart = Math.max(40, Math.floor(box.width * 0.28));
  const yCandidates = [
    Math.floor(box.height / 2),
    Math.floor(box.height / 2) - 40,
    Math.floor(box.height / 2) + 40,
    60,
    90,
    120,
  ].filter((y) => y > 4 && y < box.height - 4);
  let contextPoint: { x: number; y: number } | null = null;
  for (const y of yCandidates) {
    for (const dragWidth of [180, 240, 300]) {
      const xEnd = Math.min(box.width - 40, xStart + dragWidth);
      await page.keyboard.press('Escape').catch(() => undefined);
      await canvas.dragTo(canvas, {
        sourcePosition: { x: xStart, y },
        targetPosition: { x: xEnd, y },
        force: true,
      });
      const selection = await selectedRange(page);
      const length =
        selection?.kind === 'range' &&
        Number.isFinite(selection.start) &&
        Number.isFinite(selection.end)
          ? Math.abs(selection.end - selection.start)
          : 0;
      if (length >= 20 && length <= 500) {
        contextPoint = { x: Math.round((xStart + xEnd) / 2), y };
        break;
      }
    }
    if (contextPoint) break;
  }
  if (!contextPoint) throw new Error('Could not create a visible 2D primer range selection');

  const menuPositions = [contextPoint, { x: 220, y: 50 }, { x: 120, y: 50 }];
  for (const position of menuPositions) {
    await canvas.click({ button: 'right', position, force: true });
    const clicked = await page.evaluate(() => {
      const menus = Array.from(document.querySelectorAll('div')).filter((element) => {
        const style = getComputedStyle(element);
        return style.position === 'fixed' && style.zIndex === '10000';
      });
      for (const menu of menus) {
        for (const button of Array.from(menu.querySelectorAll('button'))) {
          if ((button.textContent ?? '').trim() === 'Create Forward Primer →') {
            button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            return true;
          }
        }
      }
      return false;
    });
    if (clicked) return;
    await page.keyboard.press('Escape');
  }
  throw new Error('Create Forward Primer menu item not found for the dragged selection');
}

test('@evidence primer Tm preview flags a genuinely unavailable NEB fetch instead of silently reusing the SantaLucia number', async ({
  desktopPage,
}) => {
  await openFixture(desktopPage);
  await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
    canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
  });
  await openPrimerCreationFromDrag(desktopPage);

  const form = desktopPage.getByTestId('primer-creation-form');
  await expect(form).toBeVisible();

  const tmValue = desktopPage.getByTestId('primer-tm-value');
  await expect(tmValue).toBeVisible();
  const localTm = await tmValue.textContent();

  await expect(desktopPage.getByTestId('primer-tm-neb-unavailable')).toHaveCount(0);

  await desktopPage.getByTestId('primer-tm-model-inline').click();
  await desktopPage.getByTestId('primer-tm-model-inline-option-q5-0').click();

  await expect(desktopPage.getByTestId('primer-tm-neb-unavailable')).toBeVisible();

  await expect(tmValue).toHaveText(localTm ?? '');
});
