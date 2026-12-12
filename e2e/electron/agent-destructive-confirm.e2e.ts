// @electron-lane linux
import { test, expect } from './electron-fixtures';
import type { ElectronApplication } from '@playwright/test';

const CONFIRM_CHANNEL = 'agent:confirm-destructive-file';

async function sendConfirmRequest(
  electronApp: ElectronApplication,
  request: {
    requestId: string;
    toolName: string;
    operation: string;
    resolvedPath: string;
    command?: string;
    conversationId?: string | null;
  }
): Promise<void> {
  await electronApp.evaluate(
    ({ ipcMain, BrowserWindow }, { channel, req }) => {
      (globalThis as Record<string, unknown>).__dnaConfirmReply = undefined;
      const responseChannel = `${channel}:response:${req.requestId}`;
      ipcMain.once(responseChannel, (_event: unknown, response: unknown) => {
        (globalThis as Record<string, unknown>).__dnaConfirmReply = response;
      });
      BrowserWindow.getAllWindows()[0]?.webContents.send(channel, req);
    },
    { channel: CONFIRM_CHANNEL, req: request }
  );
}

async function readReply(electronApp: ElectronApplication): Promise<unknown> {
  return electronApp.evaluate(() => (globalThis as Record<string, unknown>).__dnaConfirmReply);
}

test('destructive-file confirm: DENY routes { allow: false } back to main', async ({
  page,
  electronApp,
}) => {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  const conversationId = await page.evaluate(
    () =>
      (
        window as unknown as { __chatStore: { getState(): { currentConversationId: string } } }
      ).__chatStore.getState().currentConversationId
  );

  await sendConfirmRequest(electronApp, {
    requestId: 'e2e-deny-1',
    toolName: 'Write',
    operation: 'Overwrite file',
    resolvedPath: '/Users/tester/workspace/design.gb',
    conversationId,
  });

  const approval = page.getByTestId('agent-confirm-inline');
  await expect(approval).toBeVisible();
  await expect(page.locator('[data-chat-drop-zone]')).toContainText('design.gb');
  await expect(approval).toContainText(/agent/i);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByTestId('destructive-confirm-dialog')).toHaveCount(0);
  expect(await approval.evaluate((element) => getComputedStyle(element).position)).not.toBe(
    'fixed'
  );

  await page.getByTestId('agent-confirm-deny').click();
  await expect(approval).toBeHidden();
  await expect.poll(() => readReply(electronApp)).toEqual({ allow: false, choice: 'deny' });
});

test('destructive-file confirm: ALLOW routes { allow: true } back to main', async ({
  page,
  electronApp,
}) => {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  const conversationId = await page.evaluate(
    () =>
      (
        window as unknown as { __chatStore: { getState(): { currentConversationId: string } } }
      ).__chatStore.getState().currentConversationId
  );

  await sendConfirmRequest(electronApp, {
    requestId: 'e2e-allow-1',
    toolName: 'Bash',
    operation: 'Run shell command',
    resolvedPath: '/Users/tester/workspace',
    command: 'rm -rf build',
    conversationId,
  });

  const approval = page.getByTestId('agent-confirm-inline');
  await expect(approval).toBeVisible();
  await expect(approval).toContainText('rm -rf build');
  await expect(page.getByTestId('chat-composer')).toBeVisible();

  await page.getByTestId('agent-confirm-allow').click();
  await expect(approval).toBeHidden();
  await expect.poll(() => readReply(electronApp)).toEqual({ allow: true, choice: 'once' });
});

test('destructive-file confirm: closing its last chat denies immediately with an explanation', async ({
  page,
  electronApp,
}) => {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  const owner = await page.evaluate(() => {
    const chatState = (
      window as unknown as {
        __chatStore: { getState(): { currentConversationId: string } };
      }
    ).__chatStore.getState();
    const canvasState = (
      window as unknown as {
        __canvasStore: {
          getState(): {
            panels: Record<
              string,
              { activeTabId: string | null; tabs: Array<{ id: string; type: string }> }
            >;
          };
        };
      }
    ).__canvasStore.getState();
    const chatTab = Object.values(canvasState.panels)
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.type === 'chat');
    if (!chatTab) throw new Error('Expected an open chat tab');
    return { conversationId: chatState.currentConversationId, tabId: chatTab.id };
  });

  await sendConfirmRequest(electronApp, {
    requestId: 'e2e-close-chat-deny',
    toolName: 'Write',
    operation: 'Overwrite file',
    resolvedPath: '/Users/tester/workspace/design.gb',
    conversationId: owner.conversationId,
  });
  await expect(page.getByTestId('agent-confirm-inline')).toBeVisible();

  await page.getByTestId(`tab-close-${owner.tabId}`).click();

  await expect.poll(() => readReply(electronApp)).toEqual({ allow: false, choice: 'deny' });
  await expect(page.getByTestId('toast-warning')).toContainText(
    'Agent request denied because its chat was closed.'
  );
});
