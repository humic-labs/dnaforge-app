// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import type { ElectronApplication } from '@playwright/test';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

async function clickMenuItemByLabel(
  electronApp: ElectronApplication,
  label: string
): Promise<void> {
  await electronApp.evaluate(({ Menu }, lbl) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('No application menu set');
    const stack = [...menu.items];
    while (stack.length) {
      const item = stack.shift()!;
      if (item.label === lbl) {
        item.click();
        return;
      }
      if (item.submenu) stack.push(...item.submenu.items);
    }
    throw new Error(`Menu item not found: ${lbl}`);
  }, label);
}

type CanvasProbe = {
  entities: string[];
  activeEntity: string | null;
};

async function readFocusedPanel(page: import('@playwright/test').Page): Promise<CanvasProbe> {
  return page.evaluate(() => {
    const store = (
      window as unknown as { __canvasStore: { getState: () => unknown } }
    ).__canvasStore.getState() as {
      panels: Record<
        string,
        { tabs: { id: string; entityId: string }[]; activeTabId: string | null }
      >;
      focusedPanelId: string;
    };
    const panel = store.panels[store.focusedPanelId];
    const active = panel.tabs.find((t) => t.id === panel.activeTabId) ?? null;
    return { entities: panel.tabs.map((t) => t.entityId), activeEntity: active?.entityId ?? null };
  });
}

const tabLocator = '[role="tab"][data-tab-id]';

test.describe('Close All confirmation', () => {
  test.use({
    workspace: async ({ workspace }, use) => {
      writeFileSync(join(workspace.dir, 'close-all-draft.txt'), 'saved draft\n');
      writeFileSync(join(workspace.dir, 'close-all-active.txt'), 'active document\n');
      await use(workspace);
    },
  });

  test('cancelling Close All restores the active document and preserves the unsaved edit', async ({
    page,
    workspace,
  }) => {
    const dirtyPath = join(workspace.dir, 'close-all-draft.txt');
    await fileTreeItemByName(page, 'close-all-draft.txt').dblclick();
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    await editor.setContent('unsaved draft');
    await editor.expectModified();
    await fileTreeItemByName(page, 'close-all-active.txt').dblclick();
    const activeTab = page.getByRole('tab', { name: /close-all-active\.txt/u });
    const draftTab = page.getByRole('tab', { name: /close-all-draft\.txt/u });
    await expect(activeTab).toHaveAttribute('aria-selected', 'true');

    await activeTab.click({ button: 'right' });
    await page.getByTestId('tab-context-menu').getByRole('menuitem', { name: 'Close All' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Do you want to save changes?' });
    await expect(confirmation).toContainText('close-all-draft.txt');
    await expect(draftTab).toHaveAttribute('aria-selected', 'true');
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(activeTab).toHaveAttribute('aria-selected', 'true');
    await expect(draftTab).toBeVisible();
    await draftTab.click();
    await editor.expectContentContains('unsaved draft');
    expect(readFileSync(dirtyPath, 'utf8')).toBe('saved draft\n');
  });
});

test.describe('Tab management menu accelerators', () => {
  test('New Chat creates a fresh reusable chat tab and focuses its composer', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );

    await page.evaluate(() => {
      (
        window as unknown as { __canvasStore: { getState: () => { reset: () => void } } }
      ).__canvasStore
        .getState()
        .reset();
    });

    await clickMenuItemByLabel(electronApp, 'New Chat');

    const chatTab = page.locator('[data-tab-type="chat"]');
    const input = page.getByTestId('ai-input');
    await expect(chatTab).toHaveCount(1);
    const firstConversationId = (await readFocusedPanel(page)).activeEntity;
    expect(firstConversationId).toBeTruthy();
    await expect(input).toBeFocused();

    await input.fill('Draft from the first chat');
    await clickMenuItemByLabel(electronApp, 'New Chat');

    await expect(chatTab).toHaveCount(1);
    await expect
      .poll(async () => (await readFocusedPanel(page)).activeEntity)
      .not.toBe(firstConversationId);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');

    const freshConversationId = (await readFocusedPanel(page)).activeEntity;
    await page.getByTestId('ai-history-button').click();
    const preservedDraftConversation = page.locator(
      '[data-testid="conversation-item"]:not(:has(button[aria-current="page"]))'
    );
    await expect(preservedDraftConversation).toHaveCount(1);
    await preservedDraftConversation.locator('button').first().click();
    await expect(input).toHaveValue('Draft from the first chat');
    await page.locator(`[data-conversation-id="${freshConversationId}"] button`).first().click();
    await expect(input).toHaveValue('');
  });

  test('Close Tab closes the active tab without quitting; Reopen Closed Tab restores it', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);

    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );

    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => { reset: () => void; openTab: (p: string, t: unknown) => string };
          };
        }
      ).__canvasStore.getState();
      store.reset();
      store.openTab('main', { type: 'page', entityId: 'tab-mgmt-one', label: 'One' });
      store.openTab('main', { type: 'page', entityId: 'tab-mgmt-two', label: 'Two' });
    });

    await expect(page.locator(tabLocator)).toHaveCount(2);
    expect((await readFocusedPanel(page)).activeEntity).toBe('tab-mgmt-two');

    await clickMenuItemByLabel(electronApp, 'Close Tab');

    await expect(page.locator(tabLocator)).toHaveCount(1);
    expect(electronApp.windows().length).toBeGreaterThan(0);
    expect((await readFocusedPanel(page)).entities).toEqual(['tab-mgmt-one']);

    await clickMenuItemByLabel(electronApp, 'Reopen Closed Tab');

    await expect(page.locator(tabLocator)).toHaveCount(2);
    const after = await readFocusedPanel(page);
    expect(after.entities).toContain('tab-mgmt-two');
    expect(after.activeEntity).toBe('tab-mgmt-two');
  });

  test('Close Tab with no tabs open is a no-op (window stays alive)', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);

    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );

    await page.evaluate(() => {
      (
        window as unknown as { __canvasStore: { getState: () => { reset: () => void } } }
      ).__canvasStore
        .getState()
        .reset();
    });

    await expect(page.locator(tabLocator)).toHaveCount(0);

    await clickMenuItemByLabel(electronApp, 'Close Tab');

    expect(electronApp.windows().length).toBeGreaterThan(0);
    await expect(page.locator(tabLocator)).toHaveCount(0);
    await expect(page.locator('[data-testid="files-button"]')).toBeVisible();
  });

  test("Close Tab closes ONLY the focused pane's active tab in a split layout", async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );

    const rightPanelId = await page.evaluate(() => {
      const s = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              reset: () => void;
              openTab: (p: string, t: unknown) => string;
              splitPanel: (p: string, dir: 'vertical' | 'horizontal') => string;
              focusPanel: (p: string) => void;
            };
          };
        }
      ).__canvasStore.getState();
      s.reset();
      s.openTab('main', { type: 'page', entityId: 'left-1', label: 'left-1' });
      s.openTab('main', { type: 'page', entityId: 'left-2', label: 'left-2' });
      const right = s.splitPanel('main', 'vertical');
      s.openTab(right, { type: 'page', entityId: 'right-1', label: 'right-1' });
      s.focusPanel('main');
      return right;
    });
    await expect(page.locator(tabLocator)).toHaveCount(3);

    await clickMenuItemByLabel(electronApp, 'Close Tab');

    await expect(page.locator(tabLocator)).toHaveCount(2);
    const after = await page.evaluate((rightId) => {
      const s = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              panels: Record<string, { tabs: { entityId: string }[] }>;
            };
          };
        }
      ).__canvasStore.getState();
      return {
        leftTabs: (s.panels['main']?.tabs ?? []).map((t) => t.entityId),
        rightTabs: (s.panels[rightId]?.tabs ?? []).map((t) => t.entityId),
      };
    }, rightPanelId);
    expect(after.leftTabs).toEqual(['left-1']);
    expect(after.rightTabs).toEqual(['right-1']);
  });

  test('the × on a DIRTY tab is clickable over the dot, and prompts before closing', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );
    const dirtyPath = join(workspace.dir, 'dirty.txt');
    writeFileSync(dirtyPath, 'saved text\n');

    const dirtyTabId = await page.evaluate((path) => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              reset: () => void;
              openTab: (p: string, t: unknown) => string;
            };
          };
        }
      ).__canvasStore.getState();
      store.reset();
      store.openTab('main', { type: 'page', entityId: 'keep', label: 'keep' });
      return store.openTab('main', { type: 'text', entityId: path, label: 'dirty.txt' });
    }, dirtyPath);
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    await editor.setContent('unsaved edit');
    await editor.expectModified();

    await expect(page.locator(`[data-testid="tab-dirty-${dirtyTabId}"]`)).toHaveCount(1);
    await expect(page.locator(tabLocator)).toHaveCount(2);

    await page.locator(`[data-testid="tab-close-${dirtyTabId}"]`).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: "Don't Save" }).click();

    await expect(page.locator(tabLocator)).toHaveCount(1);
    expect((await readFocusedPanel(page)).entities).toEqual(['keep']);
  });

  test('Close Tab (Cmd-W) on a DIRTY tab prompts to save — never silently discards', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(120_000);
    await page.waitForFunction(
      () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
    );
    const unsavedPath = join(workspace.dir, 'unsaved.txt');
    writeFileSync(unsavedPath, 'saved text\n');

    await page.evaluate((path) => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              reset: () => void;
              openTab: (p: string, t: unknown) => string;
            };
          };
        }
      ).__canvasStore.getState();
      store.reset();
      store.openTab('main', { type: 'text', entityId: path, label: 'unsaved.txt' });
    }, unsavedPath);
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    await editor.setContent('unsaved edit');
    await editor.expectModified();
    await expect(page.locator(tabLocator)).toHaveCount(1);

    await clickMenuItemByLabel(electronApp, 'Close Tab');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator(tabLocator)).toHaveCount(1);

    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator(tabLocator)).toHaveCount(1);
  });
});
