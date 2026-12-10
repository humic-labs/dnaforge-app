// @electron-lane linux
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';
import { CONVERSATION_TITLE_REQUEST_MARKER, sendWhenReady } from './helpers/ai-tool-call-mock';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

function createTextSSE(text: string): string {
  const msgId = `msg_${Date.now()}`;
  const events: string[] = [];

  events.push(
    `event: message_start\ndata: ${JSON.stringify({
      type: 'message_start',
      message: {
        id: msgId,
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-20250514',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    })}\n\n`
  );

  events.push(
    `event: content_block_start\ndata: ${JSON.stringify({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    })}\n\n`
  );

  events.push(
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    })}\n\n`
  );

  events.push(
    `event: content_block_stop\ndata: ${JSON.stringify({
      type: 'content_block_stop',
      index: 0,
    })}\n\n`
  );

  events.push(
    `event: message_delta\ndata: ${JSON.stringify({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 50 },
    })}\n\n`
  );

  events.push(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);

  return events.join('');
}

function createToolCallSSE(
  toolCalls: Array<{ name: string; input: Record<string, unknown> }>,
  textResponse?: string
): string {
  const msgId = `msg_${Date.now()}`;
  const events: string[] = [];

  events.push(
    `event: message_start\ndata: ${JSON.stringify({
      type: 'message_start',
      message: {
        id: msgId,
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-20250514',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    })}\n\n`
  );

  let blockIndex = 0;

  if (textResponse) {
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start',
        index: blockIndex,
        content_block: { type: 'text', text: '' },
      })}\n\n`
    );
    events.push(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: blockIndex,
        delta: { type: 'text_delta', text: textResponse },
      })}\n\n`
    );
    events.push(
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: 'content_block_stop',
        index: blockIndex,
      })}\n\n`
    );
    blockIndex++;
  }

  for (const tc of toolCalls) {
    const toolId = `toolu_${blockIndex}_${Date.now()}`;
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start',
        index: blockIndex,
        content_block: { type: 'tool_use', id: toolId, name: tc.name, input: {} },
      })}\n\n`
    );
    events.push(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: blockIndex,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(tc.input) },
      })}\n\n`
    );
    events.push(
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: 'content_block_stop',
        index: blockIndex,
      })}\n\n`
    );
    blockIndex++;
  }

  events.push(
    `event: message_delta\ndata: ${JSON.stringify({
      type: 'message_delta',
      delta: {
        stop_reason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
        stop_sequence: null,
      },
      usage: { output_tokens: 50 },
    })}\n\n`
  );

  events.push(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);

  return events.join('');
}

async function setupAIChat(page: import('playwright').Page): Promise<void> {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const aiSettingsStore = (window as unknown as DesktopTestWindow).__aiSettingsStore;
    aiSettingsStore?.setState({
      assistantRoute: {
        kind: 'provider',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
      },
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      agentTransport: null,
      isConfigured: true,
      providerStatuses: {
        anthropic: { isConfigured: true, keySource: 'keyring' },
        openai: { isConfigured: false, keySource: 'none' },
        google: { isConfigured: false, keySource: 'none' },
        xai: { isConfigured: false, keySource: 'none' },
        deepseek: { isConfigured: false, keySource: 'none' },
      },
      getApiKey: async () => 'sk-ant-test-key',
    });

    (window as unknown as DesktopTestWindow).__test?.openChatTab();
  });

  await expect(page.locator('[data-testid="ai-input"]')).toBeEditable({ timeout: 30000 });
}

async function setupMockLLM(page: import('playwright').Page) {
  await page.evaluate(
    ({ titleRequestMarker, titleSse }) => {
      (window as unknown as DesktopTestWindow).__mockLLMQueue = [];
      const originalFetch = window.fetch;

      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

        if (url.includes('api.anthropic.com/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet' }],
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }

        if (url.includes('api.anthropic.com/v1/messages')) {
          const rawBody = typeof init?.body === 'string' ? init.body : '{}';
          const queue = (window as unknown as DesktopTestWindow).__mockLLMQueue as string[];
          const sseBody = rawBody.includes(titleRequestMarker) ? titleSse : queue.shift() || '';
          console.log('[MOCK LLM] Intercepted messages request, queue length:', queue.length);
          return new Response(sseBody, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }

        return originalFetch(input, init);
      };
    },
    {
      titleRequestMarker: CONVERSATION_TITLE_REQUEST_MARKER,
      titleSse: createTextSSE('AI tool execution'),
    }
  );

  return {
    async queueResponses(...responses: string[]) {
      await page.evaluate((sseBodies) => {
        (window as unknown as DesktopTestWindow).__mockLLMQueue.push(...sseBodies);
      }, responses);
    },
  };
}

test.describe('AI tool execution', () => {
  test('text-only response renders in chat', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(createTextSSE('Hello from the mock LLM!'));

    await sendWhenReady(page, 'Say hello');

    await expect(page.locator('text=Hello from the mock LLM!')).toBeVisible({
      timeout: 15000,
    });
  });

  test('list_files tool returns workspace files', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([{ name: 'list_files', input: { path: '.' } }]),
      createTextSSE('I found files in your workspace!')
    );

    await sendWhenReady(page, 'What files are in this workspace?');

    await expect(page.locator('text=I found files in your workspace!')).toBeVisible({
      timeout: 20000,
    });

    const processToggle = page.getByTestId('agent-trace-group-toggle').first();
    await expect(processToggle).toBeVisible({ timeout: 5000 });
    await processToggle.click();

    const summary = page
      .getByTestId('agent-trace-group-content')
      .locator('[data-testid="tool-result-summary"]')
      .first();
    await expect(summary).toBeVisible({ timeout: 5000 });
  });

  test('read_file tool executes and text follows', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([{ name: 'read_file', input: { path: fileName } }]),
      createTextSSE('This is a 7199bp circular plasmid.')
    );

    await sendWhenReady(page, 'Tell me about this sequence');

    await expect(page.locator('text=7199bp circular plasmid')).toBeVisible({ timeout: 20000 });
  });

  test('multi-tool chain completes end-to-end', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([{ name: 'list_files', input: { path: '.' } }]),
      createToolCallSSE([{ name: 'read_file', input: { path: fileName } }]),
      createTextSSE('Listed and read successfully. The plasmid has multiple features.')
    );

    await sendWhenReady(page, 'List files and read the first one');

    await expect(page.locator('text=Listed and read successfully')).toBeVisible({
      timeout: 30000,
    });
  });

  test('open_tab tool opens a real canvas tab via the shared local dispatch path', async ({
    page,
  }) => {
    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([
        { name: 'open_tab', input: { type: 'design', entityId: 'design-1', label: 'My Design' } },
      ]),
      createTextSSE('Opened your design.')
    );

    await sendWhenReady(page, 'Open a blank design');

    await expect(page.locator('text=Opened your design.')).toBeVisible({ timeout: 20000 });
    await expect(
      page.locator('[role="tab"][data-tab-id]').filter({ hasText: 'My Design' })
    ).toBeVisible({ timeout: 5000 });
  });

  test('close_tab tool closes the active tab via the shared local dispatch path', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
    const tabLocator = page.locator(
      `[role="tab"][data-tab-id][data-tab-label="${sequenceDisplayName(fileName)}"]`
    );
    await expect(tabLocator).toBeVisible({ timeout: 5000 });
    await tabLocator.click();

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([{ name: 'close_tab', input: {} }]),
      createTextSSE('Closed the active tab.')
    );

    await sendWhenReady(page, 'Close this tab');

    await expect(page.locator('text=Closed the active tab.')).toBeVisible({ timeout: 20000 });
    await expect(tabLocator).toHaveCount(0, { timeout: 5000 });
  });

  test('get_workspace tool reports real canvas/workspace state via the shared local dispatch path', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await setupAIChat(page);
    const mock = await setupMockLLM(page);

    await mock.queueResponses(
      createToolCallSSE([{ name: 'get_workspace', input: {} }]),
      createTextSSE(`You have ${fileName} open.`)
    );

    await sendWhenReady(page, 'What do I have open?');

    await expect(page.locator(`text=You have ${fileName} open.`)).toBeVisible({ timeout: 20000 });
  });
});
