import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { sequenceViewMemoryKey } from '../../apps/desktop/src/features/sequence/view-state/sequence-view-state';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

async function selectMapPlacement(
  page: Page,
  placement: 'left' | 'right' | 'top' | 'bottom'
): Promise<void> {
  const axis = placement === 'left' || placement === 'right' ? 'horizontal' : 'vertical';
  const button = page.locator(`[data-testid="sequence-map-placement-${axis}"]`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const active = (await button.getAttribute('data-active')) === 'true';
    const icon = await button
      .locator('svg[data-sidebar-view-icon]')
      .getAttribute('data-sidebar-view-icon');
    if (active && icon === `placement-${placement}`) return;
    await button.click();
    await page
      .waitForFunction(
        ({
          axisName,
          prevActive,
          prevIcon,
        }: {
          axisName: string;
          prevActive: boolean;
          prevIcon: string | null;
        }) => {
          const el = document.querySelector(`[data-testid="sequence-map-placement-${axisName}"]`);
          if (!el) return false;
          const nextActive = el.getAttribute('data-active') === 'true';
          const nextIcon = el
            .querySelector('svg[data-sidebar-view-icon]')
            ?.getAttribute('data-sidebar-view-icon');
          return nextActive !== prevActive || nextIcon !== prevIcon;
        },
        { axisName: axis, prevActive: active, prevIcon: icon },
        { timeout: 2000 }
      )
      .catch(() => waitForPaintFlush(page, 2));
  }
  throw new Error(`could not drive split placement to ${placement}`);
}

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1156-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1156-puc19';

function puc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  return withSequenceTab(
    withSequenceFile(
      {},
      {
        documentId: DOCUMENT_ID,
        sourcePath: MOCK_PATH,
        sequence,
        fileContent: text,
      }
    ),
    { documentId: DOCUMENT_ID, sourcePath: MOCK_PATH, label: 'pUC19.gb' }
  );
}

async function clearViewMemory(page: Page): Promise<void> {
  await page.evaluate((key) => localStorage.removeItem(key), sequenceViewMemoryKey(DOCUMENT_ID));
}

async function seedLegacyOneDMemory(page: Page): Promise<void> {
  await page.evaluate(
    (key) => localStorage.setItem(key, JSON.stringify({ canvasMode: '1d' })),
    sequenceViewMemoryKey(DOCUMENT_ID)
  );
}

async function viewerHeights(page: Page): Promise<{ sequence: number; map: number }> {
  return page.evaluate(() => {
    const sequence = document.querySelector('[data-testid="sequence-viewer-container"]');
    const map = document.querySelector('[data-testid="sequence-minimap"]');
    return {
      sequence: sequence?.getBoundingClientRect().height ?? -1,
      map: map?.getBoundingClientRect().height ?? -1,
    };
  });
}

async function retiredZoomBoxReport(page: Page): Promise<{
  overlayCount: number;
  cursorHidden: boolean;
}> {
  return page.evaluate(() => {
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const interactive = map?.querySelector<HTMLElement>('canvas, svg');
    const overlayCount = map
      ? Array.from(map.querySelectorAll<HTMLElement>('div')).filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return (
            style.position === 'absolute' &&
            style.pointerEvents === 'none' &&
            rect.width >= 140 &&
            rect.width <= 160 &&
            rect.height >= 140 &&
            rect.height <= 160
          );
        }).length
      : 0;

    return {
      overlayCount,
      cursorHidden: interactive ? getComputedStyle(interactive).cursor === 'none' : false,
    };
  });
}

async function surfacePaneMetrics(page: Page): Promise<{
  sequenceWidth: number;
  mapWidth: number;
  mapCanvasWidth: number;
}> {
  return page.evaluate(() => {
    const sequence = document.querySelector<HTMLElement>(
      '[data-testid="sequence-viewer-container"]'
    );
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const mapCanvas = map?.querySelector<HTMLCanvasElement>('canvas');
    return {
      sequenceWidth: sequence?.getBoundingClientRect().width ?? -1,
      mapWidth: map?.getBoundingClientRect().width ?? -1,
      mapCanvasWidth: mapCanvas?.clientWidth ?? -1,
    };
  });
}

async function sidebarControlGeometryReport(page: Page): Promise<{
  viewTop: number;
  viewBottom: number;
  visibilityTop: number;
  visibilityBottom: number;
  displayTop: number;
  displayBottom: number;
  toolsTop: number;
  toolsBottom: number;
  placementTop: number | null;
  placementBottom: number | null;
}> {
  return page.evaluate(() => {
    const rect = (selector: string) =>
      document.querySelector<HTMLElement>(selector)?.getBoundingClientRect() ?? null;
    const view = rect('[data-testid="sequence-toolbar-view-section"]');
    const visibility = rect(
      '[data-testid="sequence-toolbar-view-section"] [data-testid="sequence-renderer-visibility-toggle"]'
    );
    const display = rect('[data-testid="sequence-toolbar-display-section"]');
    const tools = rect('[data-testid="sequence-toolbar-tools-section"]');
    const placement = rect(
      '[data-testid="sequence-toolbar-view-section"] [data-testid="sequence-map-placement-horizontal"]'
    );
    return {
      viewTop: view?.top ?? -1,
      viewBottom: view?.bottom ?? -1,
      visibilityTop: visibility?.top ?? -1,
      visibilityBottom: visibility?.bottom ?? -1,
      displayTop: display?.top ?? -1,
      displayBottom: display?.bottom ?? -1,
      toolsTop: tools?.top ?? -1,
      toolsBottom: tools?.bottom ?? -1,
      placementTop: placement?.top ?? null,
      placementBottom: placement?.bottom ?? null,
    };
  });
}

async function surfaceLayoutOrientation(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-testid="sequence-map-surface-layout"]')?.dataset
        .layoutOrientation ?? null
  );
}

async function surfaceMapPlacement(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-testid="sequence-map-surface-layout"]')?.dataset
        .mapPlacement ?? null
  );
}

async function readTabViewState(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate((documentId) => {
    type CanvasTab = { type?: string; entityId?: string; viewState?: Record<string, unknown> };
    type CanvasPanel = { tabs?: CanvasTab[] };
    type CanvasStore = { panels?: Record<string, CanvasPanel> };
    const bridge = (window as unknown as RendererTestWindow).__test;
    const store = bridge?.getCanvasStore?.();
    for (const panel of Object.values(store?.panels ?? {})) {
      const tab = panel.tabs?.find(
        (candidate) => candidate.type === 'sequence' && candidate.entityId === documentId
      );
      if (tab) return tab.viewState ?? null;
    }
    return null;
  }, DOCUMENT_ID);
}

async function openPuc19(
  page: Page,
  applyScenario: (scenario: AppScenario) => Promise<void>
): Promise<void> {
  await applyScenario(puc19Scenario());
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-testid="sequence-wrap-mode"]')).toBeVisible({
    timeout: 10000,
  });
}

async function setTopologySliderValue(page: Page, value: number): Promise<void> {
  const slider = page.locator('[data-testid="sequence-map-topology-slider"]');
  const box = await slider.boundingBox();
  expect(box, 'topology slider must be measurable').not.toBeNull();
  const normalized = Math.max(0, Math.min(100, value)) / 100;
  const targetY = box!.y + Math.max(1, Math.min(box!.height - 1, normalized * box!.height));
  await page.mouse.click(box!.x + box!.width / 2, targetY);
}

test('@evidence visible controls drive sequence/map layout and map shape', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await clearViewMemory(desktopPage);
  await openPuc19(desktopPage, applyScenario);

  await expect(
    desktopPage.locator('[data-testid="sequence-renderer-visibility-toggle"]')
  ).toBeVisible();
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-horizontal"]')
  ).toBeVisible();
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-horizontal"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-vertical"]')
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(desktopPage.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(desktopPage.locator('[data-testid="sequence-minimap-shape-control"]')).toBeVisible();
  await expect(desktopPage.locator('[data-testid="sequence-view-mode-1d"]')).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await expect(desktopPage.getByTestId('sequence-view-mode-tracks')).toHaveCount(0);

  await expect.poll(async () => (await viewerHeights(desktopPage)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(desktopPage)).map).toBeGreaterThan(100);

  await desktopPage.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
  await expect(
    desktopPage.locator('[data-testid="sequence-renderer-visibility-sequence"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() =>
      desktopPage.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type')
    )
    .toBe('hidden');
  await expect(desktopPage.locator('[data-testid="sequence-map-placement-toggle"]')).toHaveCount(0);
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-horizontal"]')
  ).toBeVisible();
  await expect.poll(async () => (await viewerHeights(desktopPage)).map).toBe(0);
  const sequenceOnlySidebar = await sidebarControlGeometryReport(desktopPage);
  expect(sequenceOnlySidebar.displayTop).toBeGreaterThan(0);
  expect(sequenceOnlySidebar.toolsTop).toBeGreaterThan(sequenceOnlySidebar.displayTop);
  expect(
    sequenceOnlySidebar.viewTop,
    'the View selector itself should live below the ordinary toolbar controls'
  ).toBeGreaterThanOrEqual(sequenceOnlySidebar.toolsBottom - 1);
  expect(
    sequenceOnlySidebar.viewTop - sequenceOnlySidebar.toolsBottom,
    'the View selector should sit immediately below Tools, not at the bottom of the sidebar'
  ).toBeLessThanOrEqual(2);

  await desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]').click();
  await expect(
    desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await viewerHeights(desktopPage)).sequence).toBe(0);
  await expect.poll(async () => (await viewerHeights(desktopPage)).map).toBeGreaterThan(300);

  await desktopPage.locator('[data-testid="sequence-map-placement-vertical"]').click();
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-horizontal"]')
  ).toBeVisible();
  const splitSidebar = await sidebarControlGeometryReport(desktopPage);
  expect(
    Math.abs(splitSidebar.displayTop - sequenceOnlySidebar.displayTop),
    'entering Split must not push the Display controls down'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.displayBottom - sequenceOnlySidebar.displayBottom),
    'entering Split must not resize the Display controls'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.toolsTop - sequenceOnlySidebar.toolsTop),
    'entering Split must not push the Tools controls down'
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(splitSidebar.toolsBottom - sequenceOnlySidebar.toolsBottom),
    'entering Split must not resize the Tools controls'
  ).toBeLessThanOrEqual(1);
  expect(
    splitSidebar.viewTop,
    'the whole View section should sit below Tools'
  ).toBeGreaterThanOrEqual(splitSidebar.toolsBottom - 1);
  expect(
    splitSidebar.viewTop - splitSidebar.toolsBottom,
    'the whole View section should be directly below Tools'
  ).toBeLessThanOrEqual(2);
  expect(
    splitSidebar.visibilityTop,
    'the Sequence/Map/Split selector should be part of the View section'
  ).toBeGreaterThanOrEqual(splitSidebar.toolsBottom - 1);
  expect(
    splitSidebar.placementTop,
    'split placement controls should be present in the View section'
  ).not.toBeNull();
  expect(splitSidebar.placementBottom).not.toBeNull();
  expect(
    splitSidebar.placementTop!,
    'placement buttons must sit INSIDE the view-mode row, not in a sub-row below it'
  ).toBeGreaterThanOrEqual(splitSidebar.visibilityTop - 1);
  expect(
    splitSidebar.placementBottom!,
    'placement buttons must sit INSIDE the view-mode row, not in a sub-row below it'
  ).toBeLessThanOrEqual(splitSidebar.visibilityBottom + 1);
  expect(
    Math.abs(splitSidebar.viewBottom - sequenceOnlySidebar.viewBottom),
    'entering Split must not grow the View section — there is no split sub-view'
  ).toBeLessThanOrEqual(1);
  await expect.poll(async () => (await viewerHeights(desktopPage)).sequence).toBeGreaterThan(100);
  await expect.poll(async () => (await viewerHeights(desktopPage)).map).toBeGreaterThan(100);

  await setTopologySliderValue(desktopPage, 100);
  await expect
    .poll(() =>
      desktopPage.locator('[data-testid="sequence-minimap"]').getAttribute('data-map-shape')
    )
    .toBe('linear');
  await expect
    .poll(() =>
      desktopPage.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type')
    )
    .toBe('webgl');

  const tabState = await readTabViewState(desktopPage);
  expect(tabState?.sequenceRendererVisibility).toBe('both');
  expect(tabState?.sequenceMapShape).toBe('linear');
  expect(tabState?.sequenceMapPlacement ?? 'bottom').toBe('bottom');
});

test('@evidence Command-dragging WebGL map never opens retired zoom square', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await clearViewMemory(desktopPage);
  await openPuc19(desktopPage, applyScenario);

  await desktopPage.locator('[data-testid="sequence-map-placement-vertical"]').click();
  await setTopologySliderValue(desktopPage, 100);
  await expect
    .poll(() =>
      desktopPage.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type')
    )
    .toBe('webgl');

  const mapBox = await desktopPage
    .locator('[data-testid="sequence-minimap"] canvas')
    .first()
    .boundingBox();
  expect(
    mapBox,
    'linear-topology WebGL map canvas must be measurable before modifier drag'
  ).not.toBeNull();
  const startX = mapBox!.x + mapBox!.width * 0.35;
  const y = mapBox!.y + mapBox!.height * 0.5;
  const modifierKey = process.platform === 'darwin' ? 'Meta' : 'Control';

  await desktopPage.mouse.move(startX, y);
  await desktopPage.keyboard.down(modifierKey);
  await desktopPage.mouse.down();
  await desktopPage.mouse.move(startX + mapBox!.width * 0.25, y, { steps: 8 });

  await expect
    .poll(() => retiredZoomBoxReport(desktopPage), {
      message: 'modifier-drag must not restore the deleted map zoom square',
    })
    .toEqual({ overlayCount: 0, cursorHidden: false });

  await desktopPage.mouse.up();
  await desktopPage.keyboard.up(modifierKey);
  await expect
    .poll(() => retiredZoomBoxReport(desktopPage))
    .toEqual({
      overlayCount: 0,
      cursorHidden: false,
    });
});

test('@evidence side-by-side divider resizes map pane and canvas width', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await clearViewMemory(desktopPage);
  await openPuc19(desktopPage, applyScenario);

  await desktopPage.locator('[data-testid="sequence-map-placement-vertical"]').click();
  await expect
    .poll(() =>
      desktopPage.locator('[data-testid="sequence-minimap"]').getAttribute('data-minimap-type')
    )
    .toBe('webgl');

  await selectMapPlacement(desktopPage, 'right');
  await expect(
    desktopPage.locator('[data-testid="sequence-map-placement-horizontal"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => surfaceLayoutOrientation(desktopPage)).toBe('horizontal');
  await expect.poll(() => surfaceMapPlacement(desktopPage)).toBe('right');
  await expect
    .poll(async () => {
      const sizing = await surfacePaneMetrics(desktopPage);
      const totalWidth = sizing.sequenceWidth + sizing.mapWidth;
      return totalWidth > 0 ? Math.abs(sizing.mapWidth / totalWidth - 0.5) : 1;
    })
    .toBeLessThan(0.12);

  await expect(
    desktopPage.locator('[data-testid="sequence-map-side-resize-handle"]')
  ).toBeVisible();
  await expect(desktopPage.locator('[data-testid="sequence-minimap"] canvas').first()).toBeVisible({
    timeout: 10_000,
  });

  const beforeDrag = await surfacePaneMetrics(desktopPage);
  const handleBox = await desktopPage
    .locator('[data-testid="sequence-map-side-resize-handle"]')
    .boundingBox();
  expect(handleBox, 'side-by-side resize handle must be measurable').not.toBeNull();

  await desktopPage.mouse.move(
    handleBox!.x + handleBox!.width / 2,
    handleBox!.y + handleBox!.height / 2
  );
  await desktopPage.mouse.down();
  await desktopPage.mouse.move(
    handleBox!.x + handleBox!.width / 2 - 120,
    handleBox!.y + handleBox!.height / 2,
    { steps: 8 }
  );
  await desktopPage.mouse.up();

  await expect
    .poll(async () => {
      const after = await surfacePaneMetrics(desktopPage);
      return {
        mapGrew: after.mapWidth > beforeDrag.mapWidth + 50,
        sequenceShrank: after.sequenceWidth < beforeDrag.sequenceWidth - 50,
        canvasTracksPane: Math.abs(after.mapCanvasWidth - after.mapWidth) <= 4,
      };
    })
    .toEqual({ mapGrew: true, sequenceShrank: true, canvasTracksPane: true });

  const tabState = await readTabViewState(desktopPage);
  expect(tabState?.sequenceMapLayout).toBe('horizontal');
  expect(tabState?.sequenceMapPlacement).toBe('right');
  await expect
    .poll(async () => typeof (await readTabViewState(desktopPage))?.sequenceMapPaneWidth)
    .toBe('number');
});

test("@evidence E2E-1156 — legacy '1d' view state opens as Wrap without a layout switch", async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);

  await seedLegacyOneDMemory(desktopPage);
  await openPuc19(desktopPage, applyScenario);

  await expect(desktopPage.locator('[data-testid="sequence-view-mode-1d"]')).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
  await expect(desktopPage.locator('[data-testid="sequence-viewer-1d"]')).toHaveCount(0);
  await expect
    .poll(async () => (await readTabViewState(desktopPage))?.sequenceViewMode ?? null)
    .toBe('2d');

  await expect(desktopPage.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
});
