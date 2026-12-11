// @electron-lane linux
import type { Locator, Page } from '@playwright/test';
import { expect, fileTreeItemByName, test } from './electron-fixtures';

const sessionText = (pane: Locator) =>
  pane.evaluate(
    (element) =>
      (element as HTMLElement & { __terminalReadBuffer?: () => string }).__terminalReadBuffer?.() ??
      ''
  );

const native = (page: Page) => page.evaluate(() => window.electronAPI.terminal!.list());
const tabStrip = (page: Page) => page.locator('[data-tab-bar]');
const terminalTabs = (page: Page) => tabStrip(page).locator('[role=tab][data-tab-type=terminal]');
const pane = (page: Page, id: string) =>
  page.locator(`[data-testid="terminal-pane"][data-terminal-id="${id}"]`);
const openTab = (page: Page) =>
  page
    .getByTestId('activity-bar')
    .getByRole('button', { name: 'New Terminal Tab', exact: true })
    .click();
const sessionIds = async (page: Page) => (await native(page)).map((s) => [s.id, s.pid]).sort();

test('regular terminal tabs own shell sub-tabs and preserve native sessions across document switches and reload', async ({
  page,
}, info) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  await fileTreeItemByName(page, 'pUC19.gb').dblclick();
  const doc = tabStrip(page).locator('[data-tab-type=sequence]').filter({ hasText: 'pUC19' });
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible();
  await openTab(page);
  const tabs = terminalTabs(page);
  await expect(tabs).toHaveCount(1);
  const firstTabId = await tabs.getAttribute('data-tab-id');
  const firstTab = tabStrip(page).locator(`[data-tab-id="${firstTabId}"]`);
  await expect(firstTab).toHaveAttribute('aria-selected', 'true');
  await expect(viewer).toBeHidden();
  await expect(doc).toBeVisible();
  await expect(page.getByTestId('terminal-sidebar')).toHaveCount(0);
  await expect(page.getByTestId('terminal-workspace')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Compare terminal layouts' })).toHaveCount(0);
  await expect.poll(async () => (await native(page)).length).toBe(1);
  const [first] = await native(page);
  const firstPane = pane(page, first!.id);
  await expect(firstPane).toBeVisible();
  await expect.poll(async () => (await native(page))[0]?.integration).toBe(true);
  const input = firstPane.getByRole('textbox', { name: 'Terminal input' });
  await input.pressSequentially("printf 'REGULAR_%s\\n' 'TAB'");
  await input.press('Enter');
  await expect.poll(() => sessionText(firstPane)).toContain('REGULAR_TAB');
  await input.pressSequentially("printf 'DRAFT_%s\\n' 'SURVIVED'");
  const editor = page.getByTestId('terminal-editor').filter({ visible: true });
  await editor.getByRole('button', { name: 'New Shell', exact: true }).click();
  await expect.poll(async () => (await native(page)).length).toBe(2);
  await expect(tabs).toHaveCount(1);
  const second = (await native(page)).find((s) => s.id !== first!.id)!;
  await expect(pane(page, second.id)).toBeVisible();
  await expect(firstPane).toBeHidden();
  await editor.locator(`[data-terminal-tab-id="${first!.id}"] [role=tab]`).click();
  await expect(firstPane).toBeVisible();
  await expect.poll(() => sessionText(firstPane)).toContain('REGULAR_TAB');
  await editor.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect.poll(async () => (await native(page)).length).toBe(3);
  await expect(tabs).toHaveCount(1);
  const split = (await native(page)).find((s) => s.id !== first!.id && s.id !== second.id)!;
  await expect(pane(page, split.id)).toBeVisible();
  await expect(firstPane).toBeVisible();
  await expect(pane(page, second.id)).toBeHidden();
  await info.attach('split-and-shell-tabs', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Control+Shift+Backquote');
  await expect(tabs).toHaveCount(2);
  await expect.poll(async () => (await native(page)).length).toBe(4);
  await expect(firstPane).toBeHidden();
  const all = await sessionIds(page);
  await doc.click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Control+Backquote');
  await expect(tabs).toHaveCount(2);
  await expect(viewer).toBeHidden();
  await firstTab.click();
  await expect(firstPane).toBeVisible();
  await page.reload();
  await expect(tabs).toHaveCount(2);
  await expect(firstTab).toHaveAttribute('aria-selected', 'true');
  await expect(firstPane).toBeVisible();
  await expect(pane(page, split.id)).toBeVisible();
  await expect.poll(() => sessionText(firstPane)).toContain('REGULAR_TAB');
  await expect.poll(() => sessionText(firstPane)).toContain('SURVIVED');
  await input.press('Enter');
  await expect.poll(() => sessionText(firstPane)).toContain('DRAFT_SURVIVED');
  await expect.poll(() => sessionIds(page)).toEqual(all);
  await info.attach('native-session-identities', {
    body: JSON.stringify({ beforeReload: all, afterReload: await sessionIds(page) }),
    contentType: 'application/json',
  });
  expect(failures).toEqual([]);
});

test('a standard canvas split displays the live terminal beside its document', async ({
  page,
}, info) => {
  await fileTreeItemByName(page, 'pUC19.gb').dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible();
  await openTab(page);
  const tab = terminalTabs(page);
  await expect(tab).toHaveCount(1);
  await expect.poll(async () => (await native(page)).length).toBe(1);
  const [first] = await native(page);
  const shell = pane(page, first!.id);
  await expect(shell).toBeVisible();
  const input = shell.getByRole('textbox', { name: 'Terminal input' });
  await input.pressSequentially("printf 'NORMAL_%s\\n' 'SPLIT'");
  await tab.click({ button: 'right' });
  await page
    .getByTestId('tab-context-menu')
    .getByRole('menuitem', { name: 'Split Right', exact: true })
    .click();
  await expect(viewer).toBeVisible();
  await expect(shell).toBeVisible();
  const docBounds = await viewer.boundingBox();
  const shellBounds = await shell.boundingBox();
  expect(shellBounds!.x).toBeGreaterThanOrEqual(docBounds!.x + docBounds!.width - 1);
  await input.press('Enter');
  await expect.poll(() => sessionText(shell)).toContain('NORMAL_SPLIT');
  expect(await sessionIds(page)).toEqual([[first!.id, first!.pid]]);
  await info.attach('ordinary-tab-split', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
