// @electron-lane macos-gpu
import {
  scrollWrapToPosition,
  wrapNucleotidePoint,
  wrapNucleotidePoints,
} from '../helpers/wrap-viewer';
import { waitForStable } from '../helpers/wait-for-settled';
import { resolve } from 'node:path';

import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import { ensurePlaywrightFfmpegInstalled } from './playwright-ffmpeg';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-create-primer-viewport-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    const videoDir = process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;
    try {
      if (videoDir) ensurePlaywrightFfmpegInstalled();
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
        ...(videoDir
          ? {
              recordVideo: {
                dir: videoDir,
                size: { width: 1280, height: 800 },
              },
            }
          : {}),
      });
      await use(app);
    } finally {
      const video = videoDir ? app?.windows()[0]?.video() : null;
      await cleanupWebGLElectron(app, userData);
      if (video) {
        await testInfo.attach('native-window', {
          path: await video.path(),
          contentType: 'video/webm',
        });
      }
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

const MG1655_PATH = process.env.WAYPOINT_MG1655_PATH ?? fixturePath('mg1655Complete');
const TARGET_CENTER_BP = 2_000_000;
const TARGET_SELECTION: RangeSelection = {
  kind: 'range',
  start: TARGET_CENTER_BP - 13,
  end: TARGET_CENTER_BP + 10,
};
const VIEWPORT_STABILITY_TOLERANCE_BP = 2_000;
const PBR322_PATH = resolve(
  'apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences/plasmids/pBR322/pBR322.gb'
);

async function openPbr322(page: Page): Promise<{ documentId: string }> {
  await openEditableSequenceFixture(page, PBR322_PATH);
  const documentId = await page.evaluate(
    () =>
      (window as unknown as DesktopTestWindow).__test.getLoadedSequences().activeDocumentId as
        | string
        | null
  );
  if (!documentId) throw new Error('pBR322 did not open');
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  return { documentId };
}

interface ContextMenuClickPoint {
  x: number;
  y: number;
}

interface CanvasViewportAnchor {
  scrollTop: number;
  height: number;
  topBp: number | null;
  centerBp: number | null;
  virtualRowCount: number | null;
  circularBufferViewportHeight: number;
  layoutVersion: number | null;
  coordinateMode: string | null;
}

async function capturePrimerView(page: Page, info: TestInfo, name: string): Promise<void> {
  if (!process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR) return;
  await info.attach(name, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
}

async function openMG1655In2D(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await openEditableSequenceFixture(page, MG1655_PATH);

  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 60_000,
  });
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics
        ?.scrollToBiologicalPosition === 'function' &&
      typeof (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics
        ?.viewportAnchor === 'function',
    null,
    { timeout: 30_000 }
  );
}

async function setHighlightedRange(page: Page, selection: RangeSelection): Promise<void> {
  await page.evaluate(
    ({ path, selection }) => {
      const bridges = (window as unknown as DesktopTestWindow).__test?.sequenceSelection ?? {};
      const bridge = bridges[path] ?? bridges[Object.keys(bridges)[0]];
      if (!bridge) throw new Error(`Missing sequence selection bridge for ${path}`);
      bridge.setSelection(selection);
    },
    { path: MG1655_PATH, selection }
  );
  await expect
    .poll(
      () =>
        page.evaluate((path) => {
          const selections =
            (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
          return selections[path]?.selection ?? selections[Object.keys(selections)[0]]?.selection;
        }, MG1655_PATH),
      { timeout: 5_000 }
    )
    .toMatchObject(selection);
}

async function scrollCanvasToCenterBp(page: Page, centerBp: number): Promise<void> {
  await page.evaluate((bp) => {
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      bp,
      { animate: false }
    );
  }, centerBp);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect
    .poll(
      async () => {
        const anchor = await readCanvasViewportAnchor(page);
        return anchor.centerBp == null
          ? Number.POSITIVE_INFINITY
          : Math.abs(anchor.centerBp - (centerBp - 1));
      },
      { timeout: 5_000 }
    )
    .toBeLessThanOrEqual(VIEWPORT_STABILITY_TOLERANCE_BP);
}

async function readCanvasViewportAnchor(page: Page): Promise<CanvasViewportAnchor> {
  return page.evaluate(() => {
    const anchor = (
      window as unknown as DesktopTestWindow
    ).__sequenceViewerDiagnostics?.viewportAnchor?.();
    if (!anchor) throw new Error('Missing sequenceViewerDiagnostics viewport anchor bridge');
    return anchor as unknown as CanvasViewportAnchor;
  });
}

async function activeSequenceDocumentId(page: Page): Promise<string> {
  const documentId = await page
    .locator('[data-testid="sequence-loaded"]:visible')
    .getAttribute('data-document-id');
  if (!documentId) throw new Error('The active sequence has no native document identity');
  return documentId;
}

async function currentWorkspaceSelection(
  page: Page,
  documentId: string
): Promise<RangeSelection | null> {
  return page.evaluate((id) => {
    const selections = (window as unknown as DesktopTestWindow).__test?.workspaceSelection ?? {};
    if (!selections[id]) throw new Error(`Missing workspace selection bridge for ${id}`);
    return selections[id].selection ?? null;
  }, documentId);
}

async function dragSelectVisibleCanvasRange(
  page: Page,
  documentId: string
): Promise<RangeSelection> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const [start, end] = await wrapNucleotidePoints(page, [
    TARGET_CENTER_BP - 10,
    TARGET_CENTER_BP + 10,
  ]);
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Missing 2D sequence canvas bounding box');
  if (!start || !end) throw new Error('The visible nucleotide drag endpoints are missing');
  await page.mouse.move(box.x + start.x, box.y + start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + end.x, box.y + end.y, { steps: 8 });
  } finally {
    await page.mouse.up();
  }
  await expect
    .poll(() => currentWorkspaceSelection(page, documentId), { timeout: 1_000 })
    .toMatchObject({ kind: 'range' });
  const selected = await currentWorkspaceSelection(page, documentId);
  if (selected?.kind !== 'range') throw new Error('The nucleotide drag did not commit a range');
  return selected;
}

async function contextMenuClickPointForBp(page: Page, bp: number): Promise<ContextMenuClickPoint> {
  return wrapNucleotidePoint(page, bp);
}

async function menuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return menus.flatMap((el) =>
      Array.from(el.querySelectorAll('button')).map((button) => button.textContent?.trim() ?? '')
    );
  });
}

async function openCreatePrimerMenu(page: Page): Promise<void> {
  const pointer = page.getByTestId('sequence-canvas-interactive');
  const primaryPoint = await contextMenuClickPointForBp(page, TARGET_CENTER_BP);
  const points = [
    primaryPoint,
    { x: primaryPoint.x - 6, y: primaryPoint.y },
    { x: primaryPoint.x + 6, y: primaryPoint.y },
    { x: primaryPoint.x, y: primaryPoint.y - 8 },
    { x: primaryPoint.x, y: primaryPoint.y + 8 },
  ];
  let lastLabels: string[] = [];
  for (const position of points) {
    await pointer.click({ button: 'right', position, force: true });
    await expect
      .poll(() => menuLabels(page), { timeout: 500, intervals: [50, 100] })
      .not.toEqual([])
      .catch(() => undefined);
    lastLabels = await menuLabels(page);
    if (lastLabels.includes('Create Forward Primer →')) return;
    await page.keyboard.press('Escape').catch(() => undefined);
  }
  throw new Error(
    `Create Forward Primer menu item not found. Last menu: ${JSON.stringify(lastLabels)}`
  );
}

async function clickCreateForwardPrimer(page: Page): Promise<void> {
  const handle = await page.evaluateHandle(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    for (const menu of menus) {
      for (const button of Array.from(menu.querySelectorAll('button'))) {
        if ((button.textContent ?? '').trim() === 'Create Forward Primer →') return button;
      }
    }
    return null;
  });
  const element = handle.asElement();
  if (!element) throw new Error('Create Forward Primer menu item not found');
  await element.dispatchEvent('mousedown');
}

test.describe('Create primer viewport stability', () => {
  test('pBR322 backward drag from position 1 excludes base 1', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    });
    const opened = await openPbr322(page);

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics?.assemblyDisplay()
              .lines?.length ?? 0
        )
      )
      .toBeGreaterThan(0);
    await waitForStable(
      page,
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .layoutVersion
    );
    await scrollWrapToPosition(page, 1);

    const points = await (async () => {
      await expect
        .poll(() =>
          page.evaluate(() => {
            const diagnostics = (window as unknown as DesktopTestWindow)
              .__sequenceViewerDiagnostics;
            const center = diagnostics.viewportAnchor().centerBp;
            const length = diagnostics.assemblyDisplay().sequence.length;

            return center == null ? Infinity : Math.min(center, length - center);
          })
        )
        .toBeLessThanOrEqual(1);
      return wrapNucleotidePoints(page, [1, 4357]);
    })().finally(async () => {
      const viewport = await page.evaluate(() => {
        const w = window as unknown as DesktopTestWindow;
        const canvas = document.querySelector('[data-testid="sequence-canvas-interactive"]');
        const scroll = document.querySelector('[data-testid="sequence-scroll-container"]');
        const drawn = w.__canvasLastDrawnRows;
        return {
          anchor: w.__sequenceViewerDiagnostics?.viewportAnchor(),
          window: { width: innerWidth, height: innerHeight, devicePixelRatio },
          canvas: canvas?.getBoundingClientRect().toJSON(),
          scroll: scroll && { top: scroll.scrollTop, height: scroll.clientHeight },
          drawn,
          currentRows: drawn && w.__canvasRowOracle?.(drawn.rows.map((row: any) => row.lineIndex)),
        };
      });
      await test.info().attach('circular-origin-viewport', {
        body: JSON.stringify(viewport, null, 2),
        contentType: 'application/json',
      });
    });
    const gesture = await page.evaluate(([start, end]) => {
      const canvas = document.querySelector('[data-testid="sequence-canvas-interactive"]')!;
      const rect = canvas.getBoundingClientRect();
      const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
      const drawn = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows;
      const dnaY = (point: { x: number; y: number }) => {
        const row = drawn.rows.find(
          (row: any) => point.y >= row.viewportYStart && point.y < row.viewportYEnd
        );
        if (!row) throw new Error('Pointer does not belong to a painted row');
        return row.absoluteSequenceY - drawn.scrollTop + 8;
      };
      const startY = dnaY(start);
      const endY = dnaY(end);
      const hit = (x: number) => diagnostics.hitTargetAt(rect.left + x, rect.top + startY);
      if (hit(start.x)?.position !== 0) throw new Error('First base DNA band missed');
      if (diagnostics.hitTargetAt(rect.left + end.x, rect.top + endY)?.position !== 4356)
        throw new Error('Last five bases DNA band missed');

      let firstRight = start.x;
      while (hit(firstRight + 0.25)?.position === 0) firstRight += 0.25;
      let secondRight = firstRight + 0.25;
      while (hit(secondRight + 0.25)?.position === 1) secondRight += 0.25;
      const startX = firstRight - (secondRight - firstRight) + 0.5;
      return {
        start: { x: rect.left + startX, y: rect.top + startY },
        end: { x: rect.left + end.x, y: rect.top + endY },
      };
    }, points);
    await page.mouse.move(gesture.start.x, gesture.start.y);
    await page.mouse.down();
    await expect
      .poll(() =>
        page.evaluate(
          (id) => (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection,
          opened.documentId
        )
      )
      .toEqual({ kind: 'cursor', position: 0 });
    await page.mouse.move(gesture.end.x, gesture.end.y, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(
          (id) => (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection,
          opened.documentId
        )
      )
      .toEqual({ kind: 'range', start: 4356, end: 4360 });
    expect(errors).toEqual([]);
  });

  for (const [direction, command] of [
    ['Forward', 'Create Forward Primer →'],
    ['Reverse', 'Create Reverse Primer ←'],
  ]) {
    test(`pBR322 ${direction} primer keeps the selected nucleotide at its screen Y`, async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.evaluate(() => {
        (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
      });
      const opened = await openPbr322(page);

      await page.evaluate((id) => {
        (window as unknown as DesktopTestWindow).__test.getCanvasStore().updateTabByEntityId(id, {
          label: 'PBR322 Follow-up.gb',
        });
      }, opened.documentId);
      await expect(page.getByTestId('sequence-info-path')).toHaveText('PBR322 Follow-up');
      await expect(page.getByTestId('sequence-info-path')).toHaveAttribute(
        'title',
        'PBR322 Follow-up'
      );
      await page.waitForFunction(
        () => !!(window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics
      );
      await page.evaluate(() => {
        (
          window as unknown as DesktopTestWindow
        ).__sequenceViewerDiagnostics.scrollToBiologicalPosition(400, {
          animate: false,
        });
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const center = (
              window as unknown as DesktopTestWindow
            ).__sequenceViewerDiagnostics.viewportAnchor().centerBp;
            return center == null ? Infinity : Math.abs(center - 399);
          })
        )
        .toBeLessThan(60);
      const start = await wrapNucleotidePoint(page, 327);
      const end = await wrapNucleotidePoint(page, 361);
      const previousBase = await wrapNucleotidePoint(page, 326);
      const dragStart = await page.evaluate((point) => {
        const rect = document
          .querySelector('[data-testid="sequence-canvas-interactive"]')!
          .getBoundingClientRect();
        const hit = (x: number) =>
          (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.hitTargetAt(
            rect.left + x,
            rect.top + point.y
          );
        let right = point.x;
        while (hit(right + 0.25)?.position === 325) right += 0.25;
        return { x: right - 0.5, y: point.y };
      }, previousBase);
      const canvas = page.getByTestId('sequence-canvas-interactive');
      const box = await canvas.boundingBox();
      if (!box) throw new Error('Canvas missing');

      await page.mouse.move(box.x + dragStart.x, box.y + dragStart.y);
      await page.mouse.down();
      await page.mouse.move(box.x + end.x, box.y + end.y, { steps: 8 });
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection,
            opened.documentId
          )
        )
        .toMatchObject({ kind: 'range', start: 326, end: 360 });

      const selectedScreenY = () =>
        page.evaluate(() => {
          const drawn = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows;
          const anchor = (
            window as unknown as DesktopTestWindow
          ).__sequenceViewerDiagnostics.viewportAnchor();
          if (!drawn || Math.abs(drawn.scrollTop - anchor.scrollTop) > 0.5) return null;
          const rows = drawn.rows.filter(
            (row: any) =>
              (row.startPos <= row.endPos
                ? 326 >= row.startPos && 326 < row.endPos
                : 326 >= row.startPos || 326 < row.endPos) &&
              row.absoluteSequenceY >= drawn.scrollTop &&
              row.absoluteSequenceY < drawn.scrollTop + drawn.height
          );
          const row = rows[0];
          if (!row || !Number.isFinite(row.absoluteSequenceY)) return null;
          const current = (window as unknown as DesktopTestWindow).__canvasRowOracle([
            row.lineIndex,
          ])[0];
          if (
            current?.absoluteSequenceY !== row.absoluteSequenceY ||
            current?.startPos !== row.startPos
          )
            return null;
          return row.absoluteSequenceY - drawn.scrollTop;
        });
      await expect.poll(selectedScreenY).not.toBeNull();
      const before = (await selectedScreenY())!;
      expect(Math.abs(before - box.height / 2)).toBeGreaterThan(60);
      await canvas.click({ button: 'right', position: start });
      const action = page
        .getByRole('menu', { name: 'Sequence actions' })
        .getByRole('menuitem', { name: command, exact: true });
      await expect(action).toBeVisible();
      await capturePrimerView(page, info, 'before-primer-command');
      await action.click();
      await expect(page.getByTestId('primer-creation-form')).toBeVisible();
      await expect.poll(selectedScreenY).not.toBeNull();
      let after: number | null = null;
      await expect
        .poll(async () => {
          after = await selectedScreenY();
          return after === null ? Number.POSITIVE_INFINITY : Math.abs(after - before);
        })
        .toBeLessThanOrEqual(2);
      await expect
        .poll(() =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.workspaceSelection[id]?.selection,
            opened.documentId
          )
        )
        .toMatchObject({ kind: 'range', start: 326, end: 360 });
      expect(errors).toEqual([]);
      await info.attach('native-primer-screen-y', {
        body: JSON.stringify({
          documentId: opened.documentId,
          command,
          before,
          after,
          selection: await currentWorkspaceSelection(page, opened.documentId),
        }),
        contentType: 'application/json',
      });
      await capturePrimerView(page, info, 'after-primer-command');
    });
  }

  test('MG1655 Binding site settles after a distant jump with Scroll sync on', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openMG1655In2D(page);
    await scrollCanvasToCenterBp(page, TARGET_CENTER_BP);
    await setHighlightedRange(page, TARGET_SELECTION);
    await openCreatePrimerMenu(page);
    await clickCreateForwardPrimer(page);
    await expect(page.getByTestId('primer-goto-binding')).toBeVisible();
    const sync = page.getByTestId('webgl-sync-lock-toggle');
    if ((await sync.getAttribute('title'))?.includes('OFF')) await sync.click();
    await expect(sync).toHaveAttribute('title', /ON/);

    await scrollCanvasToCenterBp(page, TARGET_CENTER_BP + 200_000);
    await page.getByTestId('primer-goto-binding').click();

    await expect
      .poll(async () => {
        const center = await page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .centerBp
        );
        return center == null ? Infinity : Math.abs(center - TARGET_SELECTION.start);
      })
      .toBeLessThan(200);
    await waitForStable(
      page,
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .centerBp
    );
    const centers: number[] = [];
    const start = Date.now();
    while (Date.now() - start < 2500) {
      if (Date.now() - start > 900) {
        const center = await page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .centerBp
        );
        if (center != null) centers.push(center);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    expect(centers.length).toBeGreaterThan(5);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    expect(Math.abs(centers.at(-1)! - TARGET_SELECTION.start)).toBeLessThan(200);
    expect(errors).toEqual([]);
  });

  test('N10 capture: MG1655 highlighted-range Create Forward Primer preserves Wrap viewport center', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openMG1655In2D(page);
    await scrollCanvasToCenterBp(page, TARGET_CENTER_BP);
    await setHighlightedRange(page, TARGET_SELECTION);
    const before = await readCanvasViewportAnchor(page);

    await openCreatePrimerMenu(page);
    await clickCreateForwardPrimer(page);

    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('primer-creation-form')).toBeVisible({ timeout: 10_000 });
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    const after = await readCanvasViewportAnchor(page);
    if (before.centerBp == null || after.centerBp == null)
      throw new Error('Missing Wrap viewport center');
    const delta = Math.abs(after.centerBp - before.centerBp);

    expect(
      delta,
      [
        `Create Forward Primer moved the Wrap viewport by ${delta} bp`,
        `before=${JSON.stringify(before)}`,
        `after=${JSON.stringify(after)}`,
      ].join('\n')
    ).toBeLessThanOrEqual(VIEWPORT_STABILITY_TOLERANCE_BP);
  });

  test('N10 capture: MG1655 canvas drag-selection Create Forward Primer preserves 2D viewport center', async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
    });
    await openMG1655In2D(page);
    await scrollCanvasToCenterBp(page, TARGET_CENTER_BP);
    const documentId = await activeSequenceDocumentId(page);
    const selection = await dragSelectVisibleCanvasRange(page, documentId);
    const selectedMidpoint = Math.floor((selection.start + selection.end) / 2);
    const rightClickPoint = await wrapNucleotidePoint(page, selectedMidpoint + 1);
    const before = await readCanvasViewportAnchor(page);

    const canvas = page.getByTestId('sequence-canvas-interactive');
    const pointerHit = await canvas.evaluate((element, point) => {
      const rect = element.getBoundingClientRect();
      const hit = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics?.hitTargetAt(
        rect.left + point.x,
        rect.top + point.y
      );
      return { type: hit?.type, position: hit?.position };
    }, rightClickPoint);
    expect(pointerHit).toEqual({
      type: 'nucleotide',
      position: selectedMidpoint,
    });
    await canvas.click({ button: 'right', position: rightClickPoint });
    const menu = page.getByRole('menu', { name: 'Sequence actions' });
    const action = menu.getByRole('menuitem', {
      name: 'Create Forward Primer →',
      exact: true,
    });
    await expect(action).toBeVisible({ timeout: 5_000 });
    const afterContextMenu = await currentWorkspaceSelection(page, documentId);
    await info.attach('native-primer-drag-context', {
      body: JSON.stringify({
        documentId,
        before: selection,
        after: afterContextMenu,
        rightClickPoint,
        pointerHit,
        menuLabels: await menu.getByRole('menuitem').allTextContents(),
      }),
      contentType: 'application/json',
    });
    expect(afterContextMenu).toEqual(selection);
    await capturePrimerView(page, info, 'before-primer-command');
    await action.click();

    await expect(page.getByTestId('primers-drawer')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId('primer-creation-form')).toBeVisible({
      timeout: 10_000,
    });
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    const after = await readCanvasViewportAnchor(page);
    if (before.centerBp == null || after.centerBp == null) {
      throw new Error(
        `Missing 2D viewport center. before=${JSON.stringify(before)} after=${JSON.stringify(after)}`
      );
    }
    const delta = Math.abs(after.centerBp - before.centerBp);
    await info.attach('native-primer-viewport-center', {
      body: JSON.stringify({ documentId, before, after, delta }),
      contentType: 'application/json',
    });
    await capturePrimerView(page, info, 'after-primer-command');

    expect(
      delta,
      [
        `Create Forward Primer moved the 2D canvas viewport by ${delta} bp`,
        `selection=${JSON.stringify(selection)}`,
        `rightClickPoint=${JSON.stringify(rightClickPoint)}`,
        `before=${JSON.stringify(before)}`,
        `after=${JSON.stringify(after)}`,
      ].join('\n')
    ).toBeLessThanOrEqual(VIEWPORT_STABILITY_TOLERANCE_BP);
  });
});
