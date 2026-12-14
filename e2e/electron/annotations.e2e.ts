// @electron-lane linux
import { test, expect, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import { readFileSync } from 'fs';
import { basename } from 'path';
import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

type CanvasContentReport = {
  annotationLineCount: number;
  cdsLineCount: number;
  lodLevel: string;
  zoomLevel?: number;
  totalAnnotations: number;
  totalCdsLanes: number;
  totalDraftAnnotations: number;
  totalDraftCds: number;
};

async function documentIdForSource(page: Page, path: string): Promise<string> {
  return resolveSequenceDocumentId(page, path, 'registered');
}

async function currentCanvasSelection(
  page: Page
): Promise<{ start: number; end: number; wraps?: boolean } | null> {
  return page.evaluate(() => {
    const map = (window as unknown as DesktopTestWindow).__test?.canvasInteraction ?? {};
    const path = Object.keys(map)[0];
    return path ? (map[path]?.canvasSelection ?? null) : null;
  });
}

async function seedCanvasSelection(
  page: Page,
  path: string
): Promise<{ start: number; end: number }> {
  const documentId = await documentIdForSource(page, path);
  const selection = { start: 12, end: 45 };
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    (p) => {
      const bridges = (window as unknown as DesktopTestWindow).__test?.sequenceSelection ?? {};
      return Boolean(bridges[p] ?? bridges[Object.keys(bridges)[0]]);
    },
    documentId,
    { timeout: 30_000 }
  );
  await page.evaluate(
    ({ p, selection }) => {
      const bridges = (window as unknown as DesktopTestWindow).__test.sequenceSelection;
      const bridge = bridges[p] ?? bridges[Object.keys(bridges)[0]];
      if (!bridge) throw new Error(`Missing sequence selection bridge for ${p}`);
      bridge.setSelection({ kind: 'range', ...selection });
    },
    { p: documentId, selection }
  );

  await expect
    .poll(() => currentCanvasSelection(page), { timeout: 5_000 })
    .toEqual(expect.objectContaining(selection));
  return selection;
}

function sequenceContextMenu(page: Page) {
  return page.getByTestId('sequence-context-menu');
}

function addAnnotationMenuItem(page: Page) {
  return sequenceContextMenu(page).locator('[data-menu-item-id="add-annotation"]');
}

async function menuItemIds(page: Page): Promise<string[]> {
  return sequenceContextMenu(page)
    .locator('[data-menu-item-id]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-menu-item-id') ?? ''));
}

async function openAddAnnotationContextMenu(
  page: Page,
  point: { x: number; y: number }
): Promise<void> {
  if (await addAnnotationMenuItem(page).isVisible()) return;
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const positions = [
    point,
    { x: point.x - 6, y: point.y },
    { x: point.x + 6, y: point.y },
    { x: point.x, y: point.y - 8 },
    { x: point.x, y: point.y + 8 },
  ];
  let lastItems: string[] = [];
  for (const position of positions) {
    await canvas.click({ button: 'right', position, force: true });
    await sequenceContextMenu(page)
      .waitFor({ state: 'visible', timeout: 1_000 })
      .catch(() => undefined);
    lastItems = await menuItemIds(page);
    if (await addAnnotationMenuItem(page).isVisible()) return;
    await page.keyboard.press('Escape').catch(() => undefined);
  }
  throw new Error(
    `Could not open a context menu containing Add Annotation. Last menu: ${JSON.stringify(
      lastItems
    )}`
  );
}

async function dragSelectVisibleCanvasRange(page: Page): Promise<{
  selection: { start: number; end: number; wraps?: boolean };
  rightClickPoint: { x: number; y: number };
}> {
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing 2D sequence canvas bounding box');

  const centerY = Math.max(24, Math.floor(box.height / 2));
  const yCandidates = [
    centerY,
    centerY - 40,
    centerY + 40,
    60,
    90,
    120,
    Math.max(24, Math.floor(box.height * 0.35)),
    Math.max(24, Math.floor(box.height * 0.65)),
  ].filter((y) => y > 4 && y < box.height - 4);
  const xStart = Math.max(40, Math.floor(box.width * 0.35));
  const xEnd = Math.min(box.width - 40, xStart + 180);

  for (const y of yCandidates) {
    await page.keyboard.press('Escape').catch(() => undefined);
    await canvas.dragTo(canvas, {
      sourcePosition: { x: xStart, y },
      targetPosition: { x: xEnd, y },
      force: true,
    });
    const selectionBox: { current: { start: number; end: number; wraps?: boolean } | null } = {
      current: null,
    };
    await expect
      .poll(
        async () => {
          const candidate = await currentCanvasSelection(page);
          if (
            candidate &&
            Number.isFinite(candidate.start) &&
            Number.isFinite(candidate.end) &&
            !candidate.wraps
          ) {
            selectionBox.current = candidate;
            return true;
          }
          return false;
        },
        { timeout: 1_000, intervals: [50, 100] }
      )
      .toBe(true)
      .catch(() => undefined);
    const selection = selectionBox.current;
    if (selection) {
      const rightClickPoint = { x: Math.round((xStart + xEnd) / 2), y };
      await canvas.click({ button: 'right', position: rightClickPoint, force: true });
      await expect(sequenceContextMenu(page)).toBeVisible({ timeout: 1_000 });
      const selectedAtMenu = await currentCanvasSelection(page);
      if (
        (await addAnnotationMenuItem(page).isVisible()) &&
        selectedAtMenu?.start === selection.start &&
        selectedAtMenu.end === selection.end &&
        !selectedAtMenu.wraps
      ) {
        return { selection, rightClickPoint };
      }
    }
  }

  throw new Error('Could not create a visible 2D canvas range selection');
}

async function currentAnnotationDraft(
  page: Page,
  path: string
): Promise<{
  draft: { name: string; start: number; end: number; type: string } | null;
  preview: {
    name: string;
    start: number;
    end: number;
    type: string;
    qualifiers?: { source?: string[] };
  } | null;
} | null> {
  const documentId = await documentIdForSource(page, path);
  return page.evaluate((p) => {
    return (window as unknown as DesktopTestWindow).__test?.getAnnotationDraft?.(p) ?? null;
  }, documentId);
}

async function currentCanvasContentReport(page: Page): Promise<CanvasContentReport | null> {
  return page.evaluate(() => {
    return (
      (window as unknown as { __canvasContentReport?: CanvasContentReport })
        .__canvasContentReport ?? null
    );
  });
}

async function latestCanvasContentReport(page: Page): Promise<CanvasContentReport> {
  await expect
    .poll(async () => Boolean(await currentCanvasContentReport(page)), { timeout: 5_000 })
    .toBe(true);
  const report = await currentCanvasContentReport(page);
  if (!report) throw new Error('Missing canvas content report');
  return report;
}

async function ensureDetailCanvasReport(page: Page): Promise<CanvasContentReport> {
  const zoomIn = page.getByTestId('toolbar-zoom-in');
  let report = await latestCanvasContentReport(page);
  for (let i = 0; i < 20 && report.lodLevel !== 'detail'; i++) {
    const prevZoom = report.zoomLevel;
    await zoomIn.click();
    await page
      .waitForFunction(
        (prev) => {
          const next = (window as unknown as DesktopTestWindow).__canvasContentReport;
          return Boolean(next && (next.lodLevel === 'detail' || next.zoomLevel !== prev));
        },
        prevZoom,
        { timeout: 1_000 }
      )
      .catch(() => waitForPaintFlush(page, 2));
    report = await latestCanvasContentReport(page);
  }
  expect(report.lodLevel, `expected detail LOD, got ${JSON.stringify(report)}`).toBe('detail');
  return report;
}

async function clickAddAnnotationMenuItem(page: Page): Promise<void> {
  await addAnnotationMenuItem(page).click();
}

test.describe('Annotation editing', () => {
  test.beforeEach(async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
  });

  test('annotation drawer opens and shows annotations', async ({ page }) => {
    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({ timeout: 5000 });

    await expect(page.locator('[data-testid^="annotation-row-"]').first()).toBeVisible({
      timeout: 5000,
    });
  });

  test('edit annotation name via edit form', async ({ page }) => {
    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid^="annotation-row-"]').first()).toBeVisible({
      timeout: 5000,
    });

    await page.click('[data-testid="edit-icon-1"]');
    await expect(page.locator('[data-testid="annotation-edit-form"]')).toBeVisible({
      timeout: 5000,
    });

    const nameInput = page.locator('[data-testid="edit-name-input"]');
    await nameInput.clear();
    await nameInput.fill('E2E-Renamed-Feature');

    await page.click('[data-testid="edit-save-button"]');
    await expect(page.locator('[data-testid="annotation-edit-form"]')).not.toBeVisible({
      timeout: 5000,
    });

    await expect(
      page.locator('[data-testid="annotation-row-1"]').locator('text=E2E-Renamed-Feature')
    ).toBeVisible({ timeout: 5000 });
  });

  test('delete annotation removes it from list and disk', async ({ page, workspace }) => {
    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid^="annotation-row-"]').first()).toBeVisible({
      timeout: 5000,
    });

    const countBefore = await page.locator('[data-testid^="annotation-row-"]').count();
    expect(countBefore).toBeGreaterThan(0);

    const contentBefore = readFileSync(workspace.gbFile, 'utf8');

    await page.click('[data-testid="edit-icon-0"]');
    await expect(page.locator('[data-testid="annotation-edit-form"]')).toBeVisible({
      timeout: 5000,
    });

    await page.click('[data-testid="edit-delete-button"]');

    await expect(page.locator('[data-testid^="annotation-row-"]')).toHaveCount(countBefore - 1, {
      timeout: 5000,
    });

    const documentId = await documentIdForSource(page, workspace.gbFile);
    await page.evaluate(async (path) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as unknown as DesktopTestWindow).__test?.saveSequence?.(path);
    }, documentId);
    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8') !== contentBefore, { timeout: 15_000 })
      .toBe(true);
  });

  test('add annotation via drawer button persists to disk', async ({ page, workspace }) => {
    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid^="annotation-row-"]').first()).toBeVisible({
      timeout: 5000,
    });
    const countBefore = await page.locator('[data-testid^="annotation-row-"]').count();

    await page.click('[data-testid="add-annotation-button"]');
    await expect(page.locator('[data-testid="annotation-add-form"]')).toBeVisible({
      timeout: 5000,
    });
    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeHidden();

    await expect(page.locator('[data-testid="add-save-button"]')).toBeDisabled();

    await page.locator('[data-testid="add-name-input"]').fill('E2E-Added-Feature');
    await page.locator('[data-testid="add-start-input"]').fill('100');
    await page.locator('[data-testid="add-end-input"]').fill('500');

    await expect(page.locator('[data-testid="add-save-button"]')).toBeEnabled();
    await page.click('[data-testid="add-save-button"]');

    await expect(page.locator('[data-testid="annotation-add-form"]')).not.toBeVisible({
      timeout: 5000,
    });
    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeVisible();
    await expect(page.locator('[data-testid^="annotation-row-"]')).toHaveCount(countBefore + 1, {
      timeout: 5000,
    });

    await expect(
      page.locator('[data-testid^="annotation-row-"]').filter({ hasText: 'E2E-Added-Feature' })
    ).toBeVisible({ timeout: 5000 });

    const documentId = await documentIdForSource(page, workspace.gbFile);
    await page.evaluate(async (path) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (window as unknown as DesktopTestWindow).__test?.saveSequence?.(path);
    }, documentId);
    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8'), { timeout: 15_000 })
      .toContain('E2E-Added-Feature');
  });

  test('drafts highlighted canvas selection as a live annotation preview', async ({
    page,
    workspace,
  }) => {
    const selection = await seedCanvasSelection(page, workspace.gbFile);
    const expectedStart = Math.min(selection.start, selection.end) + 1;
    const expectedEnd = Math.max(selection.start, selection.end) + 1;

    await page.click('[data-testid="toolbar-auto-annotate"]');
    await expect(page.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({
      timeout: 5000,
    });

    const addButton = page.getByTestId('add-annotation-button');
    await expect(addButton).toHaveAttribute(
      'title',
      new RegExp(`Highlight selection available \\(${expectedStart}\\.\\.${expectedEnd}\\)`)
    );
    await addButton.click();

    const applyButton = page.getByTestId('apply-highlight-boundaries-button');
    await expect(applyButton).toBeVisible({ timeout: 5000 });

    await expect(page.getByTestId('add-start-input')).toHaveValue(String(expectedStart));
    await expect(page.getByTestId('add-end-input')).toHaveValue(String(expectedEnd));

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: {
          type: 'misc_feature',
          name: '',
          start: expectedStart,
          end: expectedEnd,
        },
        preview: {
          type: 'misc_feature',
          name: '',
          start: expectedStart,
          end: expectedEnd,
          qualifiers: { source: ['annotation-draft'] },
        },
      });

    const regularDraftReport = await ensureDetailCanvasReport(page);
    expect(regularDraftReport.totalDraftAnnotations).toBeGreaterThan(0);
    expect(regularDraftReport.totalDraftCds).toBe(0);

    await page.getByTestId('edit-type-input').fill('CDS');

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: {
          type: 'CDS',
          name: '',
          start: expectedStart,
          end: expectedEnd,
        },
        preview: {
          type: 'CDS',
          name: '',
          start: expectedStart,
          end: expectedEnd,
          qualifiers: { source: ['annotation-draft'] },
        },
      });

    await expect
      .poll(
        async () => {
          const report = await currentCanvasContentReport(page);
          return report?.totalDraftCds ?? 0;
        },
        { timeout: 5_000 }
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const report = await currentCanvasContentReport(page);
          return report?.totalDraftAnnotations ?? -1;
        },
        { timeout: 5_000 }
      )
      .toBe(0);

    await page.getByTestId('edit-type-input').fill('misc_feature');

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: {
          type: 'misc_feature',
          name: '',
          start: expectedStart,
          end: expectedEnd,
        },
        preview: {
          type: 'misc_feature',
          name: '',
          start: expectedStart,
          end: expectedEnd,
          qualifiers: { source: ['annotation-draft'] },
        },
      });
    await expect
      .poll(
        async () => {
          const report = await currentCanvasContentReport(page);
          return report
            ? {
                totalDraftAnnotations: report.totalDraftAnnotations,
                totalDraftCds: report.totalDraftCds,
              }
            : null;
        },
        { timeout: 5_000 }
      )
      .toEqual({
        totalDraftAnnotations: regularDraftReport.totalDraftAnnotations,
        totalDraftCds: 0,
      });

    await page.getByTestId('add-name-input').fill('E2E-Live-Draft');
    await page.getByTestId('add-start-input').fill(String(expectedStart + 2));
    await page.getByTestId('add-end-input').fill(String(expectedEnd + 3));

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: {
          type: 'misc_feature',
          name: 'E2E-Live-Draft',
          start: expectedStart + 2,
          end: expectedEnd + 3,
        },
        preview: {
          type: 'misc_feature',
          name: 'E2E-Live-Draft',
          start: expectedStart + 2,
          end: expectedEnd + 3,
          qualifiers: { source: ['annotation-draft'] },
        },
      });

    const documentId = await documentIdForSource(page, workspace.gbFile);
    const persistedBeforeSave = await page.evaluate((path) => {
      const sequence = (window as unknown as DesktopTestWindow).__test.getSequenceStore().sequences[
        path
      ];
      return Boolean(sequence?.annotations?.some((ann: any) => ann.name === 'E2E-Live-Draft'));
    }, documentId);
    expect(persistedBeforeSave).toBe(false);
  });

  test('right-click Add Annotation drafts selection in annotation coordinate register', async ({
    page,
    workspace,
  }) => {
    const { selection, rightClickPoint } = await dragSelectVisibleCanvasRange(page);
    const expectedStart = Math.min(selection.start, selection.end) + 1;
    const expectedEnd = Math.max(selection.start, selection.end) + 1;

    await openAddAnnotationContextMenu(page, rightClickPoint);
    await clickAddAnnotationMenuItem(page);

    await expect(page.getByTestId('annotation-add-form')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('add-annotation-button')).toBeHidden();
    await expect(page.getByTestId('add-start-input')).toHaveValue(String(expectedStart));
    await expect(page.getByTestId('add-end-input')).toHaveValue(String(expectedEnd));

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: {
          type: 'misc_feature',
          start: expectedStart,
          end: expectedEnd,
        },
        preview: {
          type: 'misc_feature',
          start: expectedStart,
          end: expectedEnd,
          qualifiers: { source: ['annotation-draft'] },
        },
      });

    await page.getByTestId('add-cancel-button').click();
    await expect(page.getByTestId('annotation-add-form')).not.toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('add-annotation-button')).toBeVisible();

    await expect
      .poll(() => currentAnnotationDraft(page, workspace.gbFile), { timeout: 5_000 })
      .toMatchObject({
        draft: null,
        preview: null,
      });
  });
});
