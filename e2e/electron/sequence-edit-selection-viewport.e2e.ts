// @electron-lane linux
import type { Page } from '@playwright/test';
import { basename } from 'path';
import { expect, test, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

const linearTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-edit-selection-viewport-linear',
      fixture: 'linearReference',
    });
    await use(ws);
    ws.cleanup();
  },
});

async function openFixtureFile(page: Page, workspace: TestWorkspace): Promise<void> {
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 15_000,
  });
}

async function waitForSelectionBridge(page: Page, path: string): Promise<void> {
  await page.waitForFunction(
    (p) => {
      const w = window as unknown as {
        __test?: {
          sequenceSelection?: Record<
            string,
            { getSelection?: () => unknown; setSelection?: (selection: unknown) => void }
          >;
          workspaceSelection?: Record<string, { selection: unknown }>;
          workspaceViewer?: { scrollToBp?: (bp: number) => void };
        };
      };
      const selectionKeys = Object.keys(w.__test?.sequenceSelection ?? {});
      return (
        (typeof w.__test?.sequenceSelection?.[p]?.setSelection === 'function' ||
          selectionKeys.length > 0) &&
        typeof w.__test?.workspaceViewer?.scrollToBp === 'function'
      );
    },
    path,
    { timeout: 30_000 }
  );
}

async function setSelection(page: Page, path: string, selection: RangeSelection): Promise<void> {
  await page.evaluate(
    ({ p, s }) => {
      const bridges = (
        window as unknown as {
          __test: {
            sequenceSelection: Record<
              string,
              { setSelection: (selection: RangeSelection) => void }
            >;
          };
        }
      ).__test.sequenceSelection;
      const bridge = bridges[p] ?? bridges[Object.keys(bridges)[0]];
      if (!bridge) throw new Error(`Missing sequence selection bridge for ${p}`);
      bridge.setSelection(s);
    },
    { p: path, s: selection }
  );
  await expect
    .poll(() => currentSelection(page, path), { timeout: 5_000 })
    .toMatchObject(selection);
}

async function currentSelection(page: Page, path: string): Promise<unknown> {
  return page.evaluate((p) => {
    const w = window as unknown as {
      __test?: { workspaceSelection?: Record<string, { selection: unknown }> };
    };
    const selections = w.__test?.workspaceSelection ?? {};
    return selections[p]?.selection ?? selections[Object.keys(selections)[0]]?.selection ?? null;
  }, path);
}

async function anchorViewport(page: Page, centerBp: number): Promise<number> {
  await page.evaluate((bp) => {
    const w = window as unknown as {
      __test: { workspaceViewer: { scrollToBp: (bp: number) => void } };
    };
    w.__test.workspaceViewer.scrollToBp(bp);
  }, centerBp);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  await expect
    .poll(() => viewportCenterDelta(page, centerBp), { timeout: 5_000 })
    .toBeLessThan(1_500);

  const center = await viewportCenter(page);
  if (center == null) throw new Error('Viewport center bridge did not report a center');
  return center;
}

async function viewportCenter(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: { workspaceViewer?: { getLastViewportCenterBp?: () => number | null } };
    };
    return w.__test?.workspaceViewer?.getLastViewportCenterBp?.() ?? null;
  });
}

async function viewportCenterDelta(page: Page, expectedCenter: number): Promise<number> {
  const center = await viewportCenter(page);
  return center == null ? Number.POSITIVE_INFINITY : Math.abs(center - expectedCenter);
}

async function enterEditModeFrom2DNucleotideRow(
  page: Page,
  selection: RangeSelection
): Promise<void> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas bounding box not found');

  const cx = Math.floor(box.width / 2);
  const cy = Math.floor(box.height / 2);
  const nucleotidePoints = await page.evaluate((selection) => {
    const w = window as unknown as DesktopTestWindow;
    const geometry = w.__sequenceViewerDiagnostics?.layoutGeometry();
    const sc = document.querySelector('[data-testid="sequence-scroll-container"]') as HTMLElement;
    const canvas = document.querySelector(
      '[data-testid="sequence-canvas-interactive"]'
    ) as HTMLCanvasElement;
    if (!geometry || !sc || !canvas) return [];
    const points = [];
    const bp = Math.floor((selection.start + selection.end) / 2);
    for (const row of geometry.rows) {
      const column =
        (((bp - row.startPos) % geometry.summary.seqLength) + geometry.summary.seqLength) %
        geometry.summary.seqLength;
      if (column >= geometry.config.charsPerLine) continue;
      const y = row.paintedTracks.sequenceY - sc.scrollTop + row.paintedSequenceHeight / 2;
      const x = geometry.config.marginLeft + (column + 0.25) * geometry.config.charWidth;
      if (y > 2 && y < canvas.clientHeight - 2 && x > 2 && x < canvas.clientWidth - 2)
        points.push({ x, y });
    }
    return points.sort(
      (a, b) => Math.abs(a.y - canvas.clientHeight / 2) - Math.abs(b.y - canvas.clientHeight / 2)
    );
  }, selection);
  const positions = [
    ...nucleotidePoints,
    { x: cx, y: cy },
    { x: cx, y: cy - 20 },
    { x: cx, y: cy + 20 },
    { x: cx, y: cy - 40 },
    { x: cx, y: cy + 40 },
    { x: cx - 60, y: cy },
    { x: cx + 60, y: cy },
  ];

  for (const position of positions) {
    if (position.x <= 0 || position.x >= box.width) continue;
    if (position.y <= 0 || position.y >= box.height) continue;
    await canvas.click({ button: 'right', position, force: true });

    const editItem = page.getByText('Edit Sequence', { exact: true });
    if (await editItem.isVisible().catch(() => false)) {
      await editItem.click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
      return;
    }

    await page.keyboard.press('Escape');
    await editItem.waitFor({ state: 'hidden', timeout: 1_000 }).catch(() => {});
  }

  throw new Error('Could not find a 2D nucleotide-row context menu item for Edit Sequence');
}

async function expectEditEntryPreservesSelectionAndViewport({
  page,
  workspace,
  selection,
  viewportToleranceBp,
  legacyTracks = false,
}: {
  page: Page;
  workspace: TestWorkspace;
  selection: RangeSelection;
  viewportToleranceBp: number;
  legacyTracks?: boolean;
}): Promise<void> {
  const centerBp = Math.floor((selection.start + selection.end) / 2) + 1;

  if (legacyTracks) {
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await page.evaluate(
      ({ key }) => localStorage.setItem(key, JSON.stringify({ canvasMode: 'tracks' })),
      { key: `waypoint:sequence-view-state:${documentId}` }
    );
  }
  await openFixtureFile(page, workspace);
  if (legacyTracks) {
    await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
      'data-sequence-view-mode',
      '2d'
    );
    await expect(page.getByTestId('sequence-viewer-1d')).toHaveCount(0);
    await expect(page.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
    await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  }
  await waitForSelectionBridge(page, workspace.gbFile);
  await setSelection(page, workspace.gbFile, selection);
  const beforeCenter = await anchorViewport(page, centerBp);

  await enterEditModeFrom2DNucleotideRow(page, selection);

  await expect
    .poll(() => currentSelection(page, workspace.gbFile), { timeout: 5_000 })
    .toMatchObject(selection);
  await expect
    .poll(() => viewportCenterDelta(page, beforeCenter), { timeout: 5_000 })
    .toBeLessThanOrEqual(viewportToleranceBp);
}

test.describe('Sequence edit entry preserves selected range and viewport', () => {
  test('small circular plasmid keeps the selected range when edit mode opens', async ({
    page,
    workspace,
  }) => {
    await expectEditEntryPreservesSelectionAndViewport({
      page,
      workspace,
      selection: { kind: 'range', start: 0, end: 1_000 },
      viewportToleranceBp: 1_000,
    });
  });

  linearTest(
    'long linear reference keeps the selected range and viewport anchor',
    async ({ page, workspace }) => {
      await expectEditEntryPreservesSelectionAndViewport({
        page,
        workspace,
        selection: { kind: 'range', start: 8_500, end: 9_500 },
        viewportToleranceBp: 1_500,
      });
    }
  );

  linearTest(
    'legacy saved Tracks opens in Wrap and preserves selection and viewport through native edit entry',
    async ({ page, workspace }) => {
      await expectEditEntryPreservesSelectionAndViewport({
        page,
        workspace,
        selection: { kind: 'range', start: 8_500, end: 9_500 },
        viewportToleranceBp: 1_500,
        legacyTracks: true,
      });
    }
  );
});
