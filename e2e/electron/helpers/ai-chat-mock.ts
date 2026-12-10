import type { Page } from 'playwright';
import { expect } from '../electron-fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export function createTextSSE(text: string): string {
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
    `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`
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

export async function setupAIChat(page: Page): Promise<void> {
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as unknown as DesktopTestWindow).__test?.openChatTab();
  });
  await expect(page.locator('[data-testid="ai-input"]')).toBeEditable({ timeout: 30000 });
}

export async function setupMockLLM(page: Page): Promise<{
  queueResponses: (...responses: string[]) => Promise<void>;
}> {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('api.anthropic.com/v1/messages')) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const queue = (window as unknown as DesktopTestWindow).__mockLLMQueue as string[];
        const sseBody = queue.shift() || '';
        return new Response(sseBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return originalFetch(input, init);
    };
  });

  return {
    async queueResponses(...responses: string[]) {
      await page.evaluate((sseBodies) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as unknown as DesktopTestWindow).__mockLLMQueue.push(...sseBodies);
      }, responses);
    },
  };
}
