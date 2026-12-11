import type { RendererTestWindow } from '../../../apps/desktop/src/test/renderer-test-bridge';
import type { Locator, Page } from '@playwright/test';
import { userToolLabel } from '../../../packages/core/user-messages/src/index';
import { expect } from '../electron-fixtures';
import { relayMainProviderRequestsToRenderer } from './main-provider-relay';
import { createTextSSE, mockMessageStream } from './mock-message-stream';

import { recordToolRequestBody } from '../../helpers/tool-failure-records';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export { allowToolFailures } from '../../helpers/tool-failure-records';

export { createTextSSE };

export const CONVERSATION_TITLE_REQUEST_MARKER = 'Name this conversation for a chat history list.';

let syntheticMessageSequence = 0;

export function createToolCallSSE(
  toolCalls: Array<{ name: string; input: Record<string, unknown> }>,
  textResponse?: string
): string {
  syntheticMessageSequence += 1;
  const msgId = `msg_${Date.now()}_${syntheticMessageSequence}`;
  return mockMessageStream(
    msgId,
    textResponse || undefined,
    toolCalls,
    (index) => `toolu_${msgId}_${index}`
  );
}

export async function applyProviderConfig(page: Page): Promise<void> {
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
  });
}

export async function setupCapturingToolLLM(
  page: Page,
  sseQueue: string[],
  conversationTitle = 'pUC19 sequence discussion',
  composerRoot?: Locator
): Promise<void> {
  await applyProviderConfig(page);

  const recordReceipt = `tool-request-recorded:${Date.now()}:${Math.random()}`;
  const titleSse = createTextSSE(conversationTitle);
  const providerUrl = /api\.anthropic\.com\/v1\/(messages|models)/;
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
  };
  await page.unroute(providerUrl);
  await page.route(providerUrl, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    if (route.request().url().includes('/v1/models')) {
      await route.fulfill({
        status: 200,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude' }],
        }),
      });
      return;
    }
    recordToolRequestBody(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      headers: corsHeaders,
      contentType: 'text/plain',
      body: recordReceipt,
    });
  });

  await page.evaluate(
    ({ queue, recordReceipt, titleSse, titleRequestMarker }) => {
      /* eslint-disable @typescript-eslint/no-explicit-any */
      (window as unknown as DesktopTestWindow).__capturedToolRequests = [];
      (window as unknown as DesktopTestWindow).__toolMockQueue = [...queue];
      const originalFetch =
        (window as unknown as DesktopTestWindow).__toolMockOriginalFetch ?? window.fetch;
      (window as unknown as DesktopTestWindow).__toolMockOriginalFetch = originalFetch;
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('api.anthropic.com/v1/models')) {
          return new Response(
            JSON.stringify({ data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('api.anthropic.com/v1/messages')) {
          let bodyStr = '';
          try {
            bodyStr =
              typeof init?.body === 'string'
                ? init.body
                : input instanceof Request
                  ? await input.clone().text()
                  : '';
          } catch {}
          (window as unknown as DesktopTestWindow).__capturedToolRequests.push(bodyStr);
          const receipt = await originalFetch(input, init);
          if ((await receipt.text()) !== recordReceipt) {
            throw new Error('L3 tool-failure recorder did not acknowledge the request.');
          }
          const sseBody = bodyStr.includes(titleRequestMarker)
            ? titleSse
            : ((window as unknown as DesktopTestWindow).__toolMockQueue as string[]).shift() || '';
          return new Response(sseBody, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return originalFetch(input, init);
      };
      /* eslint-enable @typescript-eslint/no-explicit-any */
    },
    {
      queue: sseQueue,
      recordReceipt,
      titleSse,
      titleRequestMarker: CONVERSATION_TITLE_REQUEST_MARKER,
    }
  );

  await expect((composerRoot ?? page).getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
}

export async function sendWhenReady(
  page: Page,
  text: string,
  composerRoot?: Locator
): Promise<void> {
  const composer = composerRoot ?? page;
  const input = composer.getByTestId('ai-input');
  await input.click();
  await input.fill(text);
  await expect(input).toHaveValue(text);
  const send = composer.getByTestId('chat-send-button');
  await expect
    .poll(
      async () => {
        if (await send.isEnabled()) return true;
        await applyProviderConfig(page);
        return false;
      },
      { timeout: 25_000 }
    )
    .toBe(true);
  await send.click();
}

export async function approveExpectedToolMutations(page: Page, toolNames: string[]): Promise<void> {
  const dialog = page.getByTestId('confirm-dialog');

  for (const toolName of toolNames) {
    const required = await page.evaluate(async (name) => {
      const readPolicy = (window as unknown as RendererTestWindow).__test
        ?.hostedToolRequiresUserApproval;
      if (typeof readPolicy !== 'function')
        throw new Error('The renderer tool approval policy accessor is unavailable.');
      return readPolicy(name);
    }, toolName);
    if (typeof required !== 'boolean')
      throw new Error(`The renderer tool approval policy returned a nonboolean for ${toolName}.`);
    if (!required) continue;
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText(
      `The assistant wants to run ${userToolLabel(toolName)}. This can change files or designs in the current project.`
    );
    const currentDialog = await dialog.elementHandle();
    await page.getByTestId('confirm-dialog-confirm').click();
    await currentDialog?.waitForElementState('hidden', { timeout: 10_000 });
  }

  await expect(dialog).toHaveCount(0);
}

export async function getCapturedToolRequests(page: Page): Promise<string[]> {
  return page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () =>
      ((window as unknown as DesktopTestWindow).__capturedToolRequests as string[] | undefined) ??
      []
  );
}

export function anyRequestContains(bodies: string[], needle: string): boolean {
  return bodies.some((b) => b.includes(needle));
}
