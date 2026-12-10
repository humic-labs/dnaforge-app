// @electron-lane linux
import type { Locator, Page } from '@playwright/test';
import { workspaceTerminalTabs } from './helpers/terminal-navigation';
import { expect, fileTreeItemByName, test } from './electron-fixtures';

const sessionText = (pane: Locator) =>
  pane.evaluate(
    (element) =>
      (element as HTMLElement & { __terminalReadBuffer?: () => string }).__terminalReadBuffer?.() ??
      ''
  );

if (!workspaceTerminalTabs) {
  test('terminal column moves a live shell into a regular tab and back without replacing it', async ({
    page,
  }) => {
    const failures: string[] = [];
    page.on('pageerror', (error) => {
      if (/terminal|xterm/i.test(error.message)) failures.push(error.message);
    });
    await page.getByTestId('terminal-toggle').click();
    const column = page.getByTestId('terminal-sidebar');
    await expect(column).toBeVisible();
    await expect(column.getByRole('tablist')).toHaveAttribute('aria-orientation', 'vertical');
    const sessions = () => page.evaluate(() => window.electronAPI.terminal!.list());
    await expect.poll(async () => (await sessions()).length).toBe(1);
    const first = (await sessions())[0]!;
    const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${first.id}"]`);
    await expect(pane).toBeVisible();
    await expect(column.locator(`[data-terminal-tab-id="${first.id}"]`)).toContainText(first.cwd);
    await expect.poll(async () => (await sessions())[0]?.integration).toBe(true);
    await pane.locator('textarea').pressSequentially("printf 'SIDEBAR_%s\\n' 'PRESERVED'");
    await pane.locator('textarea').press('Enter');
    const read = () =>
      pane.evaluate((element) => {
        const probe = element as HTMLElement & { __terminalReadBuffer?: () => string };
        return probe.__terminalReadBuffer?.() ?? '';
      });
    await expect.poll(read).toContain('SIDEBAR_PRESERVED');
    await pane.locator('textarea').pressSequentially('pending_sidebar_input');
    await column.getByRole('button', { name: 'New terminal', exact: true }).click();
    await expect.poll(async () => (await sessions()).length).toBe(2);
    await expect(column.getByRole('tab')).toHaveCount(2);
    const row = column.locator(`[data-terminal-tab-id="${first.id}"]`);
    await row.getByRole('tab').click();
    await expect(pane).toBeVisible();
    await expect.poll(read).toContain('pending_sidebar_input');
    await test.info().attach('terminal-column-before-move', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await row.getByRole('button', { name: 'Move terminal to tab', exact: true }).click();
    await expect(page.getByTestId('terminal-editor')).toBeVisible();
    await expect(column).toBeHidden();
    await expect(pane).toBeVisible();
    await expect.poll(read).toContain('SIDEBAR_PRESERVED');
    await expect.poll(read).toContain('pending_sidebar_input');
    await expect
      .poll(async () => (await sessions()).find((s) => s.id === first.id)?.pid)
      .toBe(first.pid);
    await page.getByTestId('terminal-toggle').click();
    await expect(column).toBeVisible();
    await expect(column.getByRole('tab')).toHaveCount(1);
    await expect(column.locator(`[data-terminal-tab-id="${first.id}"]`)).toHaveCount(0);
    await page.getByRole('button', { name: /^Explorer/ }).click();
    await expect(pane).toBeVisible();
    await page.getByRole('button', { name: 'Terminal actions', exact: true }).click();
    await page.getByRole('button', { name: 'Move terminal to panel', exact: true }).click();
    await expect(column).toBeVisible();
    await expect(column.getByRole('tab')).toHaveCount(2);
    await expect(pane).toBeVisible();
    await expect.poll(read).toContain('pending_sidebar_input');
    await expect
      .poll(async () => (await sessions()).find((s) => s.id === first.id)?.pid)
      .toBe(first.pid);
    await page.reload();
    await expect(column).toBeVisible();
    await expect(column.getByRole('tab')).toHaveCount(2);
    await expect(pane).toBeVisible();
    await expect.poll(read).toContain('SIDEBAR_PRESERVED');
    await expect.poll(read).toContain('pending_sidebar_input');
    await expect
      .poll(async () => (await sessions()).find((s) => s.id === first.id)?.pid)
      .toBe(first.pid);
    await expect(
      page.locator('.dnaforge-terminal-parent > .dnaforge-terminal-dock[data-open="true"]')
    ).toHaveCount(0);
    expect(failures).toEqual([]);
    await test.info().attach('terminal-column-after-return', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await test.info().attach('native-terminal-identities', {
      body: JSON.stringify({ original: first, returned: await sessions() }),
      contentType: 'application/json',
    });
  });

  test('grouped and standalone terminal tabs switch beside the open document and survive drag in both directions', async ({ page }, info) => {
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    await fileTreeItemByName(page, 'pUC19.gb').dblclick();
    const viewer = page.getByTestId('sequence-viewer-container');
    await expect(viewer).toBeVisible();
    const docTab = page
      .locator('[data-tab-type="sequence"][aria-selected="true"]')
      .filter({ hasText: 'pUC19' });
    await expect(docTab).toBeVisible();
    const docId = await docTab.getAttribute('data-tab-id');
    const bar = page
      .locator('[data-tab-bar]')
      .filter({ has: page.locator(`[data-tab-id="${docId}"]`) });
    const column = page.getByTestId('terminal-sidebar');
    const native = () => page.evaluate(() => window.electronAPI.terminal!.list());
    const row = (id: string) => column.locator(`[data-terminal-tab-id="${id}"]`);
    const shell = (id: string) =>
      page.locator(`[data-testid="terminal-pane"][data-terminal-id="${id}"]`);
    const shot = (name: string) =>
      page.screenshot().then((body) => info.attach(name, { body, contentType: 'image/png' }));
    await page.getByTestId('terminal-toggle').click();
    await expect(column).toBeVisible();
    await expect.poll(async () => (await native()).length).toBe(1);
    const [first] = await native();
    const pane = shell(first!.id);
    await expect(pane).toBeVisible();
    await expect.poll(async () => (await native())[0]?.integration).toBe(true);
    const input = pane.locator('textarea');
    await input.pressSequentially("printf 'WORKSTREAM_%s\\n' 'RUNNING'");
    await input.press('Enter');
    await expect.poll(() => sessionText(pane)).toContain('WORKSTREAM_RUNNING');
    await input.pressSequentially("printf 'RETURNED_%s\\n' 'SHELL'");
    if (!source) {
      await expect(viewer).toBeHidden();
      await page.getByRole('button', { name: /^Explorer/ }).click();
      await expect(viewer).toBeVisible();
      await expect(docTab).toHaveAttribute('data-tab-id', docId!);
      await page.getByTestId('terminal-toggle').click();
      await expect(pane).toBeVisible();
      await input.press('Enter');
      await expect.poll(() => sessionText(pane)).toContain('RETURNED_SHELL');
      expect((await native()).find((session) => session.id === first!.id)?.pid).toBe(first!.pid);
      expect(failures).toEqual([]);
      return;
    }
    await shot('terminal-next-to-document');
    const visibleGeometry = async () => {
      const [left, middle, right] = await Promise.all([
        column.boundingBox(),
        pane.boundingBox(),
        viewer.boundingBox(),
      ]);
      if (!left || !middle || !right) return false;
      return (
        left.x + left.width <= middle.x + 1 &&
        middle.x + middle.width <= right.x + 1 &&
        Math.min(left.y + left.height, middle.y + middle.height, right.y + right.height) >
          Math.max(left.y, middle.y, right.y)
      );
    };
    await expect
      .poll(visibleGeometry, {
        message: 'Terminal list, active live shell and sequence document are visible left to right',
      })
      .toBe(true);
    await expect(docTab).toHaveAttribute('data-tab-id', docId!);
    await column.getByRole('button', { name: 'New terminal', exact: true }).click();
    await expect.poll(async () => (await native()).length).toBe(2);
    const second = (await native()).find((s) => s.id !== first!.id)!;
    await expect(shell(second.id)).toBeVisible();
    await expect(pane).toBeHidden();
    await column.getByRole('button', { name: 'New terminal group', exact: true }).click();
    const name = column.getByRole('textbox', { name: 'Group name' });
    await name.fill('Session group');
    await name.press('Enter');
    const group = column.getByRole('button', { name: 'Session group', exact: true });
    await row(first!.id).dragTo(group);
    await expect(
      column
        .locator('[data-terminal-list-group-id]')
        .locator(`[data-terminal-tab-id="${first!.id}"]`)
    ).toBeVisible();
    await row(first!.id).getByRole('tab').click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await group.click();
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await expect(row(first!.id)).toBeHidden();
    await expect(row(second.id)).toBeVisible();
    await expect.poll(visibleGeometry).toBe(true);
    await expect.poll(() => sessionText(pane)).toContain('WORKSTREAM_RUNNING');
    await shot('collapsed-list-with-live-shell');
    await group.click();
    await row(first!.id).dragTo(bar);
    await expect(page.getByTestId('terminal-editor').getByTestId('terminal-pane')).toHaveAttribute(
      'data-terminal-id',
      first!.id
    );
    await expect(row(first!.id)).toHaveCount(0);
    await expect(row(second.id)).toBeVisible();
    await expect.poll(() => sessionText(pane)).toContain('WORKSTREAM_RUNNING');
    await shot('live-shell-in-document-tab');
    const tabBounds = await bar.locator('[data-tab-type="terminal"]').boundingBox();
    const columnBounds = await column.boundingBox();
    expect(tabBounds).not.toBeNull();
    expect(columnBounds).not.toBeNull();
    const x = tabBounds!.x + tabBounds!.width / 2;
    const y = tabBounds!.y + tabBounds!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 12, y, { steps: 3 });
      await expect(page.locator('body')).toHaveCSS('cursor', 'grabbing');
      await page.mouse.move(
        columnBounds!.x + columnBounds!.width / 2,
        columnBounds!.y + columnBounds!.height / 2,
        { steps: 12 }
      );
    } finally {
      await page.mouse.up();
    }
    await expect(row(first!.id)).toBeVisible();
    await expect(pane).toBeVisible();
    await expect.poll(visibleGeometry).toBe(true);
    await expect(docTab).toHaveAttribute('data-tab-id', docId!);
    await input.press('Enter');
    await expect.poll(() => sessionText(pane)).toContain('RETURNED_SHELL');
    const originalPids = [first!, second].map((s) => [s.id, s.pid]).sort();
    const finalPids = async () => (await native()).map((s) => [s.id, s.pid]).sort();
    await expect.poll(finalPids).toEqual(originalPids);
    await shot('returned-shell-and-document');
    await info.attach('native-session-continuity', {
      body: JSON.stringify({ documentTabId: docId, originalPids, finalPids: await finalPids() }),
      contentType: 'application/json',
    });
    expect(failures).toEqual([]);
  });
} else {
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
}
