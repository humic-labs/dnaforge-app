import { test, expect } from './harness-fixtures';
import type { Page } from '@playwright/test';

interface HarnessLane {
  id: string;
  type: string;
  y: number;
  height: number;
  visible: boolean;
  headerWidth: number;
}

interface HarnessLayout {
  columnCount: number;
  pxPerColumn: number;
  lodTier: 'wide' | 'medium' | 'close';
  totalHeight: number;
  viewportHeight: number;
  viewportWidth: number;
  scrollTop: number;
  leftGutterWidth: number;
  columnGridLeft: number;
  visibleColumnRange: { start: number; end: number };
  lanes: HarnessLane[];
  visibleLanes: HarnessLane[];
  requiresVerticalScroll: boolean;
}

async function openMultiLaneHarness(page: Page, query: string): Promise<HarnessLayout> {
  await page.goto(`/?harness=multilane&${query}`);
  await page.waitForSelector('[data-testid="multi-lane-harness"]', { timeout: 10000 });
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __multiLaneHarness?: { layout?: unknown } };
      return Boolean(w.__multiLaneHarness?.layout);
    },
    null,
    { timeout: 10000 }
  );
  return readLayout(page);
}

function readLayout(page: Page): Promise<HarnessLayout> {
  return page.evaluate(() => {
    const w = window as unknown as { __multiLaneHarness?: { layout?: HarnessLayout } };
    if (!w.__multiLaneHarness?.layout) throw new Error('layout snapshot missing');
    return w.__multiLaneHarness.layout;
  });
}

function setScrollTop(page: Page, value: number): Promise<void> {
  return page.evaluate((top) => {
    const w = window as unknown as { __multiLaneHarness: { setScrollTop: (n: number) => void } };
    w.__multiLaneHarness.setScrollTop(top);
  }, value);
}

function setPxPerColumn(page: Page, value: number): Promise<void> {
  return page.evaluate((px) => {
    const w = window as unknown as { __multiLaneHarness: { setPxPerColumn: (n: number) => void } };
    w.__multiLaneHarness.setPxPerColumn(px);
  }, value);
}

test.describe('multi-lane primitive (P1)', () => {
  test('mounts three lanes in input order with shared column range', async ({ page }) => {
    const layout = await openMultiLaneHarness(page, 'lanes=30,50,40&cols=1000&px=4');

    expect(layout.lanes.map((l) => l.id)).toEqual(['lane-0', 'lane-1', 'lane-2']);
    expect(layout.lanes.map((l) => l.height)).toEqual([30, 50, 40]);
    expect(layout.lanes[0].y).toBe(0);
    expect(layout.lanes[1].y).toBe(30);
    expect(layout.lanes[2].y).toBe(80);

    const visibleRange = layout.visibleColumnRange;
    expect(visibleRange.start).toBeGreaterThanOrEqual(0);
    expect(visibleRange.end).toBeGreaterThan(visibleRange.start);

    expect(layout.lodTier).toBe('medium');
  });

  test('reserves a fixed left gutter wide enough for the widest header', async ({ page }) => {
    const layout = await openMultiLaneHarness(page, 'lanes=30,30,30&cols=200&px=2&gutter=80');

    expect(layout.leftGutterWidth).toBe(120);
    expect(layout.columnGridLeft).toBeGreaterThan(layout.leftGutterWidth);
  });

  test('exposes vertical scroll when total lane height exceeds viewport', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 400 });
    const layout = await openMultiLaneHarness(page, 'lanes=300,300,300&cols=100&px=2');
    expect(layout.totalHeight).toBe(900);
    expect(layout.requiresVerticalScroll).toBe(true);
  });

  test('vertical scroll culls lanes that move out of view', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 400 });
    await openMultiLaneHarness(page, 'lanes=300,300,300&cols=100&px=2');
    await setScrollTop(page, 320);

    const after = await readLayout(page);
    expect(after.scrollTop).toBe(320);
    expect(after.visibleLanes.map((l) => l.id)).not.toContain('lane-0');
    expect(after.visibleLanes.map((l) => l.id)).toContain('lane-1');
  });

  test('LOD tier follows pxPerColumn', async ({ page }) => {
    await openMultiLaneHarness(page, 'lanes=30,30&cols=2000&px=4');
    let layout = await readLayout(page);
    expect(layout.lodTier).toBe('medium');

    await setPxPerColumn(page, 0.5);
    await page.waitForFunction(() => {
      const w = window as unknown as { __multiLaneHarness?: { layout?: { lodTier: string } } };
      return w.__multiLaneHarness?.layout?.lodTier === 'wide';
    });
    layout = await readLayout(page);
    expect(layout.lodTier).toBe('wide');

    await setPxPerColumn(page, 12);
    await page.waitForFunction(() => {
      const w = window as unknown as { __multiLaneHarness?: { layout?: { lodTier: string } } };
      return w.__multiLaneHarness?.layout?.lodTier === 'close';
    });
    layout = await readLayout(page);
    expect(layout.lodTier).toBe('close');
  });
});
