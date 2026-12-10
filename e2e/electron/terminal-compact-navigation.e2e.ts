// @electron-lane linux
import { workspaceTerminalTabs, terminalLauncher } from './helpers/terminal-navigation';
import { test, expect } from './electron-fixtures';
import { navigationStyleClasses } from './fixtures/terminal-navigation-style-source.cjs';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

const journey = workspaceTerminalTabs
  ? 'compact conversation navigation preserves the active workspace terminal'
  : 'terminal navigation uses the shared compact metrics and immediate move-to-tab action';

test(journey, async ({ page, workspace }) => {
  const {
    UI_NAVIGATION_ROW_CLASS,
    UI_NAVIGATION_PRIMARY_CLASS,
    UI_NAVIGATION_TEXT_CLASS,
    UI_NAVIGATION_LINE_CLASS,
    UI_NAVIGATION_TITLE_CLASS,
    UI_NAVIGATION_DETAIL_CLASS,
  } = navigationStyleClasses(ELECTRON_APPLICATION_ROOT);
  const failures: string[] = [];
  page.on('pageerror', (error) => {
    if (/terminal|navigation|tooltip/i.test(error.message)) failures.push(error.message);
  });
  await terminalLauncher(page).click();
  const sessions = () => page.evaluate(() => window.electronAPI.terminal!.list());
  await expect.poll(async () => (await sessions()).length).toBe(1);
  const original = (await sessions())[0]!;
  const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${original.id}"]`);
  await expect(pane).toBeVisible();
  if (workspaceTerminalTabs) {
    await page.evaluate(async (workspacePath) => {
      const conversationId = crypto.randomUUID();
      const now = Date.now();
      await window.electronAPI.db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at, pinned) VALUES (?, ?, ?, ?, ?, ?)',
        [conversationId, 'Compact row fixture', workspacePath, now, now, 0]
      );
      await window.electronAPI.db.execute(
        'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
        [crypto.randomUUID(), conversationId, 'user', 'Compact navigation fixture message', now]
      );
    }, workspace.dir);
    await page.getByTestId('ai-tools-button').click();
  }
  const sidebar = page.getByTestId(
    workspaceTerminalTabs ? 'ai-conversations-sidebar' : 'terminal-sidebar'
  );
  const row = workspaceTerminalTabs
    ? sidebar.getByTestId('ai-conversation-row').filter({ hasText: 'Compact row fixture' })
    : sidebar.locator('[data-ui-navigation-row]').first();
  await expect(row).toBeVisible();
  const metrics = await row.evaluate(
    (element, classes) => {
      const host = document.createElement('div');
      host.className = classes.row;
      host.style.visibility = 'hidden';
      const primary = document.createElement('button');
      primary.className = classes.primary;
      const text = document.createElement('span');
      text.className = classes.text;
      const line = document.createElement('span');
      line.className = classes.line;
      const title = document.createElement('span');
      title.className = classes.title;
      title.textContent = 'Canonical compact navigation';
      const detail = document.createElement('span');
      detail.className = classes.detail;
      detail.textContent = '/canonical/workspace';
      line.append(title);
      text.append(line, detail);
      primary.append(text);
      host.append(primary);
      document.body.append(host);
      const actual = getComputedStyle(element);
      const reference = getComputedStyle(host);
      const list = element.closest('[data-ui-navigation-list]')!;
      const result = {
        height: element.getBoundingClientRect().height,
        canonicalHeight: host.getBoundingClientRect().height,
        width: element.getBoundingClientRect().width,
        listWidth: list.getBoundingClientRect().width,
        padding: actual.padding,
        canonicalPadding: reference.padding,
        fontSize: actual.fontSize,
        canonicalFontSize: reference.fontSize,
        detailWhiteSpace: getComputedStyle(element.querySelector('[data-ui-navigation-detail]')!)
          .whiteSpace,
        oldHorizontalClass: element.classList.contains('dnaforge-terminal-tab-row'),
      };
      host.remove();
      return result;
    },
    {
      row: UI_NAVIGATION_ROW_CLASS,
      primary: UI_NAVIGATION_PRIMARY_CLASS,
      text: UI_NAVIGATION_TEXT_CLASS,
      line: UI_NAVIGATION_LINE_CLASS,
      title: UI_NAVIGATION_TITLE_CLASS,
      detail: UI_NAVIGATION_DETAIL_CLASS,
    }
  );
  expect(metrics.height).toBe(metrics.canonicalHeight);
  expect(metrics.padding).toBe(metrics.canonicalPadding);
  expect(metrics.fontSize).toBe(metrics.canonicalFontSize);
  expect(metrics.height).toBeLessThan(79);
  expect(Math.abs(metrics.width - metrics.listWidth)).toBeLessThanOrEqual(1);
  expect(metrics.detailWhiteSpace).toBe('nowrap');
  expect(metrics.oldHorizontalClass).toBe(false);
  const actionLabel = workspaceTerminalTabs ? 'Refresh history' : 'Move terminal to tab';
  const action = (workspaceTerminalTabs ? sidebar : row).getByRole('button', {
    name: actionLabel,
    exact: true,
  });
  if (workspaceTerminalTabs)
    await sidebar.getByText('Recent conversations', { exact: true }).click();
  else await pane.click();
  const beforeHover = await action.evaluate((button) => getComputedStyle(button).backgroundColor);
  await action.hover();
  await expect(page.getByRole('tooltip', { name: actionLabel, exact: true })).toBeVisible();
  await expect
    .poll(() => action.evaluate((button) => getComputedStyle(button).backgroundColor))
    .not.toBe(beforeHover);
  await expect(action).toHaveAttribute('aria-describedby', /.+/);
  await test.info().attach('shared-compact-navigation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('shared-navigation-metrics', {
    body: JSON.stringify(metrics),
    contentType: 'application/json',
  });
  await action.click();
  if (workspaceTerminalTabs) {
    await row
      .getByRole('button', { name: 'Open recent conversation: Compact row fixture', exact: true })
      .click();
    await expect(page.getByTestId('full-chat-view').filter({ visible: true })).toBeVisible();
    await page.locator('[data-tab-bar] [role=tab][data-tab-type=terminal]').click();
  }
  await expect(page.getByTestId('terminal-editor').filter({ visible: true })).toBeVisible();
  await expect(pane).toBeVisible();
  await expect
    .poll(async () => (await sessions()).find((session) => session.id === original.id)?.pid)
    .toBe(original.pid);
  expect(failures).toEqual([]);
});
