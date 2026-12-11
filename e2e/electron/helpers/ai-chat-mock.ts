import type { Page } from 'playwright';
import { expect } from '../electron-fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { relayMainProviderRequestsToRenderer } from './main-provider-relay';

export { createTextSSE } from '../../helpers/mock-message-stream';

export async function setupAIChat(page: Page): Promise<void> {
  await relayMainProviderRequestsToRenderer(page);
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
