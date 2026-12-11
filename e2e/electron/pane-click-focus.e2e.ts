// @electron-lane linux
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { useCanvasStore } from '../../apps/desktop/src/features/canvas/store';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const FILES = ['left-one.txt', 'left-two.txt', 'right-one.txt', 'right-two.txt'];

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'pane-click-focus', fixture: 'codePlaintext' });
    for (const name of FILES) {
      writeFileSync(join(workspace.dir, name), `Pane focus document: ${name}\n`);
    }
    await use(workspace);
    workspace.cleanup();
  },
});

type CanvasWindow = Window & {
  __canvasStore: typeof useCanvasStore;
  __scenarios: { applyScenarioDev: (scenario: AppScenario) => void | Promise<void> };
};

function pane(page: Page, panelId: string) {
  return page.locator(`[data-testid="panel-${panelId}"][data-panel-focused]`);
}

async function setupPanes(
  page: Page,
  workspace: TestWorkspace,
  direction: 'vertical' | 'horizontal'
) {
  await page.waitForFunction(
    () => typeof (window as CanvasWindow).__scenarios?.applyScenarioDev === 'function'
  );
  return page.evaluate(
    async ({ paths, direction }) => {
      const app = window as CanvasWindow;
      await app.__scenarios.applyScenarioDev({
        canvas: {
          tabs: paths.map(({ path, label }) => ({ type: 'text', entityId: path, label })),
        },
      });
      const store = app.__canvasStore.getState();
      const tabs = store.panels.main.tabs.map((tab) => tab.id);
      const right = store.splitPanel('main', direction);
      store.moveTab('main', right, tabs[2]);
      store.moveTab('main', right, tabs[3]);
      store.setActiveTab('main', tabs[1]);
      store.setActiveTab(right, tabs[3]);
      store.focusPanel('main');
      return { left: 'main', right, tabs };
    },
    { paths: FILES.map((label) => ({ path: join(workspace.dir, label), label })), direction }
  );
}

for (const direction of ['vertical', 'horizontal'] as const) {
  test(`content clicks route both tab shortcuts to the latest pane (${direction} split)`, async ({
    page,
    workspace,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /Panel|TabPortal|TextViewer|CodeEditor/i.test(message.text())
      ) {
        errors.push(message.text());
      }
    });
    const { left, right, tabs } = await setupPanes(page, workspace, direction);
    const leftPane = pane(page, left);
    const rightPane = pane(page, right);
    const rightEditor = rightPane.locator('.cm-content');

    await expect(leftPane.locator('.cm-content')).toContainText('left-two.txt');
    await expect(rightEditor).toContainText('right-two.txt');
    await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');

    await rightEditor.click();
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(rightEditor).toBeFocused();
    await page.keyboard.press('Control+Tab');
    await expect(rightPane.getByTestId(`tab-${tabs[2]}`)).toHaveAttribute('aria-selected', 'true');
    await expect(rightPane.locator('.cm-content')).toContainText('right-one.txt');
    await expect(leftPane.getByTestId(`tab-${tabs[1]}`)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Shift+Tab');
    await expect(rightPane.getByTestId(`tab-${tabs[3]}`)).toHaveAttribute('aria-selected', 'true');
    await expect(rightPane.locator('.cm-content')).toContainText('right-two.txt');

    await leftPane.getByTestId('text-editor-status').click();
    await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');
    await page.keyboard.press('Control+Shift+Tab');
    await expect(leftPane.getByTestId(`tab-${tabs[0]}`)).toHaveAttribute('aria-selected', 'true');
    await expect(leftPane.locator('.cm-content')).toContainText('left-one.txt');
    await expect(rightPane.getByTestId(`tab-${tabs[3]}`)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Tab');
    await expect(leftPane.getByTestId(`tab-${tabs[1]}`)).toHaveAttribute('aria-selected', 'true');

    await rightPane.locator('button[title="Toggle word wrap"]').click();
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await page.keyboard.press('Control+Tab');
    await expect(rightPane.getByTestId(`tab-${tabs[2]}`)).toHaveAttribute('aria-selected', 'true');
    await expect(leftPane.getByTestId(`tab-${tabs[1]}`)).toHaveAttribute('aria-selected', 'true');

    const leftEditor = leftPane.locator('.cm-content');
    await leftEditor.click();
    await expect(leftEditor).toBeFocused();
    await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('Editing still works after pane focus');
    await expect(leftEditor).toHaveText('Editing still works after pane focus');
    await expect(rightPane.locator('.cm-content')).toContainText('right-one.txt');
    await expect(page.getByTestId('text-editor')).toHaveCount(2);
    expect(errors).toEqual([]);
  });
}

test('clicking empty pane space takes focus and leaves the other pane tabs unchanged', async ({
  page,
  workspace,
}) => {
  const { left, right, tabs } = await setupPanes(page, workspace, 'vertical');
  const emptyPanel = await page.evaluate(() => {
    const store = (window as CanvasWindow).__canvasStore.getState();
    const empty = store.splitPanel('main', 'horizontal');
    store.focusPanel('main');
    return empty;
  });
  const emptyPane = pane(page, emptyPanel);
  await emptyPane.locator('[data-panel-content]').click({ position: { x: 8, y: 8 } });
  await expect(emptyPane).toHaveAttribute('data-panel-focused', 'true');
  await page.keyboard.press('Control+Tab');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(pane(page, left).getByTestId(`tab-${tabs[1]}`)).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(pane(page, right).getByTestId(`tab-${tabs[3]}`)).toHaveAttribute(
    'aria-selected',
    'true'
  );
});
