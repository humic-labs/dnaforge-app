import type { Locator, Page } from '@playwright/test';
import {
  HOSTED_TOOL_DISCOVERY_NAME,
  hostedResponsesFunctionWireName,
} from '../../../packages/core/hosted-ai-contract/src/index';
import { userToolLabel } from '../../../packages/core/user-messages/src/index';
import { expect } from '../electron-fixtures';
import { applyProviderConfig } from './ai-chat-mock';
import { createTextSSE, mockMessageStream } from '../../helpers/mock-message-stream.mjs';

import { recordToolRequestBody } from '../../helpers/tool-failure-records';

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
  return mockMessageStream({
    messageId: msgId,
    textChunks: textResponse ? [textResponse] : undefined,
    toolCalls,
    toolId: (index) => `toolu_${msgId}_${index}`,
  });
}

/** The name direct API turns give the discovery tool in each provider request. */
export const DISCOVER_TOOLS_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);

/**
 * Direct API turns offer app tools only after the model discovers them. This
 * response looks each named tool up, so the next request offers it.
 */
export function createDiscoverToolsSSE(toolNames: string[]): string {
  return createToolCallSSE(
    toolNames.map((query) => ({ name: DISCOVER_TOOLS_WIRE_NAME, input: { query } }))
  );
}

export { applyProviderConfig };

const providerUrl = /^https:\/\/api\.anthropic\.com\/v1\/(?:messages|models)(?:[?].*)?$/;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

async function routeProvider(page: Page, respond: (body: string) => Promise<string>) {
  await page.unroute(providerUrl);
  await page.route(providerUrl, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
    } else if (new URL(request.url()).pathname === '/v1/models') {
      await route.fulfill({
        headers: corsHeaders,
        json: { data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude' }] },
      });
    } else {
      const body = request.postData() ?? '';
      recordToolRequestBody(body);
      await route.fulfill({
        headers: corsHeaders,
        contentType: 'text/event-stream',
        body: await respond(body),
      });
    }
  });
}

type CapturingWindow = Window & { __capturedToolRequests: string[]; __toolMockQueue: string[] };

export async function setupCapturingToolLLM(
  page: Page,
  sseQueue: string[],
  conversationTitle = 'pUC19 sequence discussion',
  composerRoot?: Locator
): Promise<void> {
  await applyProviderConfig(page);
  await page.evaluate((queue) => {
    const app = window as unknown as CapturingWindow;
    app.__capturedToolRequests = [];
    app.__toolMockQueue = queue;
  }, sseQueue);
  const title = createTextSSE(conversationTitle);
  await routeProvider(page, (body) =>
    page.evaluate(
      ({ body, title, marker }) => {
        const app = window as unknown as CapturingWindow;
        app.__capturedToolRequests.push(body);
        return body.includes(marker) ? title : (app.__toolMockQueue.shift() ?? '');
      },
      { body, title, marker: CONVERSATION_TITLE_REQUEST_MARKER }
    )
  );
  await expect((composerRoot ?? page).getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
}

export async function delayChatResponse(
  page: Page,
  replies: { title: string; answer: string },
  delayed: 'title' | 'answer',
  strict = false
) {
  const requests: ('title' | 'answer')[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const unexpected =
    /^https:\/\/(?:api\.(?:anthropic|openai|x|deepseek)\.com|generativelanguage\.googleapis\.com)\//;
  if (strict) await page.route(unexpected, (route) => route.abort('blockedbyclient'));
  await routeProvider(page, async (body) => {
    const kind = body.includes(CONVERSATION_TITLE_REQUEST_MARKER) ? 'title' : 'answer';
    if (strict && requests.includes(kind)) throw new Error('Unexpected extra ' + kind + ' request');
    requests.push(kind);
    if (kind === delayed) await held;
    return replies[kind];
  });
  return {
    requests,
    release,
    async restore() {
      release();
      await page.unroute(providerUrl);
      if (strict) await page.unroute(unexpected);
    },
  };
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

/**
 * Direct API turns ask before every workspace-changing tool. Allow each expected
 * request, in order, from the inline approval card the user sees.
 */
export async function approveExpectedToolMutations(page: Page, toolNames: string[]): Promise<void> {
  for (const toolName of toolNames) {
    const card = page
      .getByTestId('agent-confirm-inline')
      .filter({ hasText: `Allow DNAForge AI to run ${userToolLabel(toolName)}` })
      .first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    const answered = await card.elementHandle();
    await card.getByTestId('agent-confirm-allow').click();
    await answered?.waitForElementState('hidden', { timeout: 10_000 });
  }
}

export async function getCapturedToolRequests(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as CapturingWindow).__capturedToolRequests ?? []);
}

export function anyRequestContains(bodies: string[], needle: string): boolean {
  return bodies.some((b) => b.includes(needle));
}
