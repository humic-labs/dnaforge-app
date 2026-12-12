import { expect, type Locator, type Page } from '@playwright/test';

export async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { ...box!, right: box!.x + box!.width };
}

export function expectClose(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
}

export async function expectSplitHistoryLayout(
  page: Page,
  side: 'left' | 'right',
  viewportWidth: number
) {
  const panel = page.locator(`[data-testid="panel-${side}"][data-panel-focused]`);
  const neighbor = page.locator(
    `[data-testid="panel-${side === 'left' ? 'right' : 'left'}"][data-panel-focused]`
  );
  const root = panel.locator('[data-chat-drop-zone]');
  const composer = root.getByTestId('chat-composer');
  await root.getByTestId('ai-input').click();
  await expect(panel).toHaveAttribute('data-panel-focused', 'true');
  await expect(neighbor).toHaveAttribute('data-panel-focused', 'false');
  const before = await bounds(root);
  const beforePanel = await bounds(panel);
  const beforeNeighbor = await bounds(neighbor);
  const beforeComposer = await bounds(composer);
  expect(before.width).toBeLessThan(583);

  const launcher = await bounds(page.getByTestId('ai-history-launcher'));
  await page.mouse.move(launcher.x + 16, launcher.y + 16);
  const history = page.getByTestId('ai-history-panel');
  await expect(history).toHaveAttribute('data-history-mode', 'floating');
  const floating = await bounds(history);
  expectClose(floating.width, Math.min(320, viewportWidth - 16 - floating.x));
  expect(floating.x).toBeGreaterThanOrEqual(16);
  expect(floating.right).toBeLessThanOrEqual(viewportWidth - 16);
  const hoveredComposer = await bounds(composer);
  expectClose(hoveredComposer.x, beforeComposer.x);
  expectClose(hoveredComposer.width, beforeComposer.width);

  await page.mouse.click(launcher.x + 16, launcher.y + 16);
  await expect(history).toHaveAttribute('data-history-mode', 'pinned');
  await expect(root).toHaveAttribute('data-history-pinned', 'true');
  await expect.poll(async () => (await bounds(root)).width).toBeCloseTo(583, 0);
  const pinned = await bounds(history);
  const pinnedComposer = await bounds(composer);
  expectClose(pinned.width, 320);
  expectClose(pinnedComposer.x - pinned.right, 16);
  expect(pinnedComposer.width).toBeGreaterThanOrEqual(224);
  expect(pinned.right).toBeLessThanOrEqual((await bounds(panel)).right);
  expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
  if (side === 'left') {
    const x = Math.min(pinned.right - 4, before.right + 20);
    expect(x).toBeGreaterThan(before.right);
    expect(
      await history.evaluate(
        (el, point) => el.contains(document.elementFromPoint(point.x, point.y)),
        { x, y: pinned.y + 30 }
      )
    ).toBe(true);
  }

  await page.getByTestId('ai-history-button').click();
  await expect(root).not.toHaveAttribute('data-history-pinned', 'true');
  await page.mouse.move(side === 'left' ? viewportWidth - 10 : 16, 700);
  await expect.poll(async () => (await bounds(root)).width).toBeCloseTo(before.width, 0);
  const restoredPanel = await bounds(panel);
  const restoredComposer = await bounds(composer);
  expectClose(restoredPanel.width, beforePanel.width);
  expectClose((await bounds(neighbor)).width, beforeNeighbor.width);
  expectClose(restoredComposer.width, beforeComposer.width);
  expectClose(restoredComposer.x - restoredPanel.x, beforeComposer.x - beforePanel.x);
  expectClose(
    restoredComposer.x,
    Math.min(beforeComposer.x, viewportWidth - 16 - beforeComposer.width)
  );
}
