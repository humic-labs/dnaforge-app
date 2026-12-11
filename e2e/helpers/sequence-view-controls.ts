import { expect, type Page } from '@playwright/test';
import { waitForPaintFlush } from './wait-for-settled';

export async function selectMapPlacement(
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

export async function viewerHeights(page: Page): Promise<{ sequence: number; map: number }> {
  return page.evaluate(() => {
    const sequence = document.querySelector('[data-testid="sequence-viewer-container"]');
    const map = document.querySelector('[data-testid="sequence-minimap"]');
    return {
      sequence: sequence?.getBoundingClientRect().height ?? -1,
      map: map?.getBoundingClientRect().height ?? -1,
    };
  });
}

export async function retiredZoomBoxReport(page: Page): Promise<{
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

export async function surfacePaneMetrics(page: Page): Promise<{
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

export async function sidebarControlGeometryReport(page: Page): Promise<{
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

export async function setTopologySliderValue(page: Page, value: number): Promise<void> {
  const slider = page.locator('[data-testid="sequence-map-topology-slider"]');
  const box = await slider.boundingBox();
  expect(box, 'topology slider must be measurable').not.toBeNull();
  const normalized = Math.max(0, Math.min(100, value)) / 100;
  const targetY = box!.y + Math.max(1, Math.min(box!.height - 1, normalized * box!.height));
  await page.mouse.click(box!.x + box!.width / 2, targetY);
}
