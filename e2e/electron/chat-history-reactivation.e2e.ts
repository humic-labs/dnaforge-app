// @electron-lane linux
import type { Page } from '@playwright/test';
import { expect, resolveSequenceDocumentId, test } from './electron-fixtures';
import {
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type ToolRow = { tool_call_id: string; count: number };

async function openPersistedChat(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as {
      __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
      __workspaceStore: { getState: () => { folders: Array<{ path: string; pinned?: boolean }> } };
      __test: { getCanvasStore: () => { openChatTab: (id?: string) => unknown } };
    };
    const workspace = w.__workspaceStore.getState().folders.find((folder) => !folder.pinned);
    const conversationId = await w.__chatStore.getState().newConversation(workspace?.path ?? null);
    w.__test.getCanvasStore().openChatTab(conversationId);
  });
  await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
}

async function revealToolResult(page: Page, toolName: string) {
  const result = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`).last();
  if (!(await result.isVisible().catch(() => false))) {
    const toggle = page.getByTestId('agent-trace-group-toggle').last();
    await expect(toggle).toBeVisible({ timeout: 10_000 });
    await toggle.click();
  }
  await expect(result).toBeVisible({ timeout: 10_000 });
  return result;
}

async function readToolRow(page: Page, toolName: string): Promise<ToolRow> {
  const read = () =>
    page.evaluate(async (name) => {
      const rows = (await (window as unknown as DesktopTestWindow).electronAPI!.db.select(
        `SELECT tool_call_id, COUNT(*) AS count
         FROM messages
        WHERE role = 'tool' AND tool_name = ?
        GROUP BY tool_call_id
        ORDER BY MAX(created_at) DESC
        LIMIT 1`,
        [name]
      )) as ToolRow[];
      return rows[0] ?? null;
    }, toolName);
  await expect.poll(read, { message: `No persisted tool row for ${toolName}` }).not.toBeNull();
  const row = await read();
  if (!row) throw new Error(`No persisted tool row for ${toolName}`);
  return row;
}

async function sequenceEntityIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const canvas = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    return (Object.values(canvas.panels) as any[]).flatMap((panel) =>
      panel.tabs.filter((tab: any) => tab.type === 'sequence').map((tab: any) => tab.entityId)
    );
  });
}

async function closeSequenceTab(page: Page, path: string): Promise<void> {
  await page.evaluate((entityId) => {
    const canvas = (window as unknown as DesktopTestWindow).__canvasStore.getState();
    for (const panel of Object.values(canvas.panels) as any[]) {
      const tab = panel.tabs.find(
        (candidate: any) => candidate.type === 'sequence' && candidate.entityId === entityId
      );
      if (tab) {
        canvas.closeTab(panel.id, tab.id);
        return;
      }
    }
    throw new Error(`No sequence tab to close: ${entityId}`);
  }, path);
}

async function reloadIntoChat(page: Page): Promise<void> {
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
}

async function captureNextHighlight(page: Page, path: string): Promise<void> {
  await page.evaluate((entityId) => {
    const w = window as unknown as DesktopTestWindow;
    w.__capturedHistoryHighlight = null;
    w.__historyHighlightUnsubscribe?.();
    w.__historyHighlightUnsubscribe = w.__canvasStore.subscribe((state: any) => {
      for (const panel of Object.values(state.panels) as any[]) {
        const tab = panel.tabs.find(
          (candidate: any) => candidate.type === 'sequence' && candidate.entityId === entityId
        );
        const highlight = tab?.pendingViewState?.highlightRange ?? tab?.viewState?.highlightRange;
        if (highlight) {
          w.__capturedHistoryHighlight = highlight;
          w.__historyHighlightUnsubscribe?.();
          w.__historyHighlightUnsubscribe = null;
          return;
        }
      }
    });
  }, path);
}

test.describe('chat history view reactivation', () => {
  test('a reloaded historical tool call advances one visible row to completed', async ({
    page,
  }) => {
    const toolCallId = 'history-tool-lifecycle-call';
    const encodeActivity = (event: Record<string, unknown>) =>
      JSON.stringify({ type: 'agent.activity', version: 1, event });
    const eventBase = {
      transport: 'claude-agent-sdk',
      receivedAt: '2026-08-20T00:00:00.000Z',
      raw: {},
      versions: { sdkVersion: '0.3.150', cliVersion: '2.1.209' },
    };
    const request = encodeActivity({
      ...eventBase,
      sequence: 1,
      providerEventType: 'assistant',
      display: {
        kind: 'tool',
        title: 'Using tool',
        status: 'requested',
        text: 'mcp__dnaforge__list_files',
      },
      toolCalls: [
        {
          id: toolCallId,
          name: 'list_files',
          mcpServer: 'dnaforge',
          status: 'requested',
          input: {},
        },
      ],
    });
    const completion = encodeActivity({
      ...eventBase,
      sequence: 2,
      providerEventType: 'user',
      display: {
        kind: 'tool',
        title: 'Used DNAForge tool',
        status: 'completed',
        text: 'list_files',
      },
      toolCalls: [
        {
          id: toolCallId,
          name: 'list_files',
          mcpServer: 'dnaforge',
          status: 'completed',
          output: { ok: true },
        },
      ],
    });
    const target = await page.evaluate(
      async ({ requestContent, completionContent }) => {
        const app = window as unknown as {
          electronAPI: {
            db: { execute: (sql: string, params: unknown[]) => Promise<unknown> };
          };
          __chatStore: {
            getState: () => {
              newConversation: (
                workspacePath: string | null,
                options?: { force: boolean; sourceConversationId: string | null }
              ) => Promise<string>;
              loadConversations: () => Promise<void>;
            };
          };
          __workspaceStore: {
            getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
          };
          __test: { getCanvasStore: () => { openChatTab: (id: string) => unknown } };
        };
        const workspacePath =
          app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
        const historyId = await app.__chatStore.getState().newConversation(workspacePath, {
          force: true,
          sourceConversationId: null,
        });
        const now = Date.now();
        await app.electronAPI!.db.execute(
          'UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?',
          ['Tool lifecycle history', now + 4, historyId]
        );
        const messages = [
          ['history-user', 'user', 'List files', now],
          ['history-request', 'activity', requestContent, now + 1],
          ['history-completion', 'activity', completionContent, now + 2],
          ['history-answer', 'assistant', 'Lifecycle complete', now + 3],
        ];
        for (const [id, role, content, createdAt] of messages) {
          await app.electronAPI!.db.execute(
            `INSERT INTO messages
             (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at)
             VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)`,
            [id, historyId, role, content, createdAt]
          );
        }
        await app.__chatStore.getState().loadConversations();
        const currentId = await app.__chatStore.getState().newConversation(workspacePath, {
          force: true,
          sourceConversationId: historyId,
        });
        app.__test.getCanvasStore().openChatTab(currentId);
        return { historyId };
      },
      { requestContent: request, completionContent: completion }
    );

    await page.reload();
    await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
    await page.getByTestId('ai-history-button').click({ force: true });
    const historyRow = page.locator(
      `[data-testid="conversation-item"][data-conversation-id="${target.historyId}"]`
    );
    await expect(historyRow).toContainText('Tool lifecycle history');
    await historyRow.click({ force: true });
    await expect(page.getByTestId('assistant-message')).toContainText('Lifecycle complete');

    const toggle = page.getByTestId('agent-trace-group-toggle');
    await expect(toggle).toContainText('1 step');
    await toggle.click();
    const row = page.getByTestId('agent-trace-row');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-agent-trace-tool-call-id', toolCallId);
    await expect(row).toContainText('List files');
    await expect(row).toContainText('Completed');
    await expect(row).not.toContainText('Waiting');
  });

  test('historical open_tab reopens its durable file target without another tool call', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await openPersistedChat(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'open_tab',
          input: { type: 'sequence', entityId: documentId, label: 'pUC19.gb' },
        },
      ]),
      createTextSSE('Opened pUC19.'),
    ]);
    await sendWhenReady(page, 'Open pUC19.');

    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    const before = await readToolRow(page, 'open_tab');

    await reloadIntoChat(page);
    await revealToolResult(page, 'open_tab');
    await closeSequenceTab(page, documentId);
    await expect.poll(() => sequenceEntityIds(page)).not.toContain(documentId);

    await page
      .locator('[data-testid="tool-result"][data-tool-name="open_tab"]')
      .last()
      .getByTestId('tool-result-reactivate')
      .click();

    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    await expect(page.getByTestId('tool-result-reactivate').last()).toHaveText('Shown');
    expect(await readToolRow(page, 'open_tab')).toEqual(before);
  });

  test('historical highlight_range repaints the exact recorded coordinates without another tool call', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await openPersistedChat(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'highlight_range',
          input: { documentId, start: 400, end: 470 },
        },
      ]),
      createTextSSE('Highlighted bases 400 to 470.'),
    ]);
    await sendWhenReady(page, 'Highlight bases 400 to 470 in pUC19.');

    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    const before = await readToolRow(page, 'highlight_range');

    await reloadIntoChat(page);
    await revealToolResult(page, 'highlight_range');
    if ((await sequenceEntityIds(page)).includes(documentId)) {
      await closeSequenceTab(page, documentId);
    }
    await captureNextHighlight(page, documentId);

    await page
      .locator('[data-testid="tool-result"][data-tool-name="highlight_range"]')
      .last()
      .getByTestId('tool-result-reactivate')
      .click();

    await expect.poll(() => sequenceEntityIds(page), { timeout: 20_000 }).toContain(documentId);
    await expect
      .poll(
        () =>
          page.evaluate(() => (window as unknown as DesktopTestWindow).__capturedHistoryHighlight),
        {
          timeout: 10_000,
        }
      )
      .toEqual({ start: 399, end: 469 });
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tool-result-reactivate').last()).toHaveText('Shown');
    expect(await readToolRow(page, 'highlight_range')).toEqual(before);
  });
});
