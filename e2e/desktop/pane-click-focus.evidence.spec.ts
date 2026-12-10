import type { useCanvasStore } from '../../apps/desktop/src/features/canvas/store';
import { test, expect } from './scenario-fixtures';

test('@evidence content clicks route both tab shortcuts to the clicked pane', async ({
  desktopPage: page,
  applyScenario,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const labels = ['left-one.txt', 'left-two.txt', 'right-one.txt', 'right-two.txt'];
  const tabs = labels.map((label) => ({
    type: 'text' as const,
    entityId: `/mock/pane-focus/${label}`,
    label,
  }));
  await applyScenario({
    canvas: { tabs },
    files: Object.fromEntries(tabs.map((tab) => [tab.entityId, `Document ${tab.label}\n`])),
  });
  const { right, ids } = await page.evaluate(() => {
    const store = (
      window as Window & { __canvasStore: typeof useCanvasStore }
    ).__canvasStore.getState();
    const ids = store.panels.main.tabs.map((tab) => tab.id);
    const right = store.splitPanel('main', 'vertical');
    store.moveTab('main', right, ids[2]);
    store.moveTab('main', right, ids[3]);
    store.setActiveTab('main', ids[1]);
    store.setActiveTab(right, ids[3]);
    store.focusPanel('main');
    return { right, ids };
  });
  const leftPane = page.locator('[data-testid="panel-main"][data-panel-focused]');
  const rightPane = page.locator(`[data-testid="panel-${right}"][data-panel-focused]`);

  await expect(leftPane.locator('.cm-content')).toContainText('left-two.txt');
  await expect(rightPane.locator('.cm-content')).toContainText('right-two.txt');
  await rightPane.locator('.cm-content').click();
  await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
  await page.keyboard.press('Control+Tab');
  await expect(rightPane.getByTestId(`tab-${ids[2]}`)).toHaveAttribute('aria-selected', 'true');
  await expect(rightPane.locator('.cm-content')).toContainText('right-one.txt');
  await expect(leftPane.getByTestId(`tab-${ids[1]}`)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(rightPane.getByTestId(`tab-${ids[3]}`)).toHaveAttribute('aria-selected', 'true');

  await leftPane.getByTestId('text-editor-status').click();
  await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(leftPane.getByTestId(`tab-${ids[0]}`)).toHaveAttribute('aria-selected', 'true');
  await expect(leftPane.locator('.cm-content')).toContainText('left-one.txt');
  await expect(rightPane.getByTestId(`tab-${ids[3]}`)).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});
