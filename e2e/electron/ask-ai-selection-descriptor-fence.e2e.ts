// @electron-lane linux
import { basename } from 'path';
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { createTextSSE } from './helpers/ai-chat-mock';
import { createDiscoverToolsSSE, DISCOVER_TOOLS_WIRE_NAME } from './helpers/ai-tool-call-mock';
import { rightClickInsideSelection } from './helpers/ask-ai-gesture';
import { relayMainProviderRequestsToRenderer } from './helpers/main-provider-relay';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const ASK_AI_LABEL = 'Ask Agent';

interface SelectionEnvelope {
  reference: {
    refId: string;
    source: string;
  };
  descriptor: {
    locator: {
      refId: string;
    };
  };
}

function decodePromptXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function selectionEnvelopeFromRequest(request: unknown): SelectionEnvelope {
  if (!request || typeof request !== 'object') throw new Error('provider request is not an object');
  const messages = (request as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) throw new Error('provider request has no messages array');

  const userText = messages
    .filter(
      (message): message is { role: string; content: unknown } =>
        Boolean(message) &&
        typeof message === 'object' &&
        (message as { role?: unknown }).role === 'user'
    )
    .flatMap((message) => {
      if (typeof message.content === 'string') return [message.content];
      if (!Array.isArray(message.content)) return [];
      return message.content.flatMap((part) => {
        if (!part || typeof part !== 'object') return [];
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? [text] : [];
      });
    })
    .join('\n');

  const fence = userText.match(
    /<wp-sel-([a-z0-9]+) trust="untrusted-data">([\s\S]*?)<\/wp-sel-\1>/i
  );
  if (!fence) throw new Error('provider request has no trusted-shape selection fence');
  return JSON.parse(decodePromptXml(fence[2])) as SelectionEnvelope;
}

async function openFixture(page: Page, gbFile: string): Promise<void> {
  const fileName = basename(gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });
}

async function sequenceTabEntityId(page: Page): Promise<string> {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const panel of Object.values(store.panels) as any[]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tab = panel.tabs.find((t: any) => t.type === 'sequence');
      if (tab) return tab.entityId as string;
    }
    throw new Error('no sequence tab open');
  });
}

async function setupCapturingProvider(page: Page): Promise<void> {
  await relayMainProviderRequestsToRenderer(page);
  // Direct API turns offer app tools only after discovery, so the model looks up
  // the selection tools before it answers.
  const scripted = {
    discoverName: DISCOVER_TOOLS_WIRE_NAME,
    discover: createDiscoverToolsSSE(['selection_translate', 'get_selection_bases']),
    answer: createTextSSE('Here is the analysis of your selected region.'),
  };
  await page.evaluate(({ discoverName, discover, answer }) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const aiSettingsStore = (window as unknown as DesktopTestWindow).__aiSettingsStore;
    aiSettingsStore?.setState({
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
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

    (window as unknown as DesktopTestWindow).__capturedMessagesRequest = null;
    const originalFetch = window.fetch;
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
        let offered: string[] = [];
        try {
          const bodyStr =
            typeof init?.body === 'string'
              ? init.body
              : input instanceof Request
                ? await input.clone().text()
                : '';
          (window as unknown as DesktopTestWindow).__capturedMessagesRequest = bodyStr;
          const tools: unknown = JSON.parse(bodyStr).tools;
          if (Array.isArray(tools))
            offered = tools.map((tool: { name?: string }) => String(tool?.name));
        } catch {}
        const sse =
          offered.includes(discoverName) && !offered.includes('selection_translate')
            ? discover
            : answer;
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return originalFetch(input, init);
    };
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, scripted);
  await expect(page.locator('[data-testid="ai-input"]')).toBeEditable({ timeout: 30_000 });
}

test.describe('A8 — selection descriptor fence reaches the model (Electron)', () => {
  test('Ask-AI gesture stages a descriptor whose <wp-sel-*> fence + compute tools reach the provider request', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const selectionRange = { start: 20, end: 160 };
    const opened = await rightClickInsideSelection(page, entityId, selectionRange, ASK_AI_LABEL);
    expect(opened, `menu with "${ASK_AI_LABEL}" opened inside the selection`).toBe(true);

    await page.locator('button', { hasText: ASK_AI_LABEL }).click();
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden({ timeout: 10_000 });
    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    const chip = inline.locator('[data-testid^="ref-chip-"]').first();
    await expect(chip).toBeVisible({ timeout: 10_000 });

    await setupCapturingProvider(page);
    await inline.getByTestId('model-selector-button').click();
    await page.getByTestId('chat-assistant-route-option-direct-api').click();
    await expect(inline.getByTestId('model-selector-button')).toHaveAttribute(
      'aria-label',
      'Run with: Direct API'
    );

    const input = inline.getByTestId('ai-input');
    await input.fill('Translate this selected region to protein.');
    await inline.getByRole('button', { name: 'Send message' }).click();

    await expect(inline.getByTestId('assistant-message')).toHaveCount(1, { timeout: 30_000 });

    const body = await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => (window as unknown as DesktopTestWindow).__capturedMessagesRequest as string | null
    );
    expect(body, 'captured the /v1/messages request the model would receive').toBeTruthy();
    if (!body) throw new Error('provider request body was not captured');
    const request: unknown = JSON.parse(body);
    const bodyText = JSON.stringify(request);

    expect(bodyText, 'user message carries the <wp-sel-*> descriptor fence').toContain('<wp-sel-');
    const envelope = selectionEnvelopeFromRequest(request);
    expect(envelope.reference.refId, 'reference id is available to compute tools').toMatch(
      /^[0-9a-f-]{36}$/i
    );
    expect(envelope.descriptor.locator.refId, 'descriptor locator uses the same reference id').toBe(
      envelope.reference.refId
    );
    expect(envelope.reference.source, 'reference provenance remains inside the fenced JSON').toBe(
      'user'
    );

    const tools = (request as { tools?: unknown }).tools;
    const toolNames: string[] = Array.isArray(tools)
      ? tools.map((t: { name?: string }) => t?.name).filter((name): name is string => Boolean(name))
      : [];
    expect(toolNames, `tools offered: ${toolNames.join(', ')}`).toEqual(
      expect.arrayContaining(['selection_translate', 'get_selection_bases'])
    );
  });
});
