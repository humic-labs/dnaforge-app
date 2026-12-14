import { Page, Route, expect } from '@playwright/test';
import { dismissWhatsNewDialog, dismissConsentBanner } from '../base-fixtures';
import { extractToolTraffic } from '../../helpers/tool-failure-gate';
import { seedAIProviderCredential } from './credential-setup';
import {
  allowToolFailures as allowToolFailuresShared,
  readToolFailureRecords,
} from '../../helpers/tool-failure-records';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { waitForPaintFlush } from '../../helpers/wait-for-settled';

export const DESKTOP_URL = process.env.PLAYWRIGHT_DESKTOP_URL;
if (!DESKTOP_URL) {
  throw new Error(
    'PLAYWRIGHT_DESKTOP_URL environment variable is required. ' +
      'Worktrees use dynamically assigned ports. ' +
      'Example: PLAYWRIGHT_DESKTOP_URL=http://localhost:3108 npx playwright test'
  );
}

const CI_TIMEOUT_MULTIPLIER = process.env.CI ? 2 : 1;

export const PANEL_ANIMATION_MS = 500;

export const FOCUS_SETTLE_MS = 100;

export const FAST_TIMEOUT = 2000 * CI_TIMEOUT_MULTIPLIER;

export const NORMAL_TIMEOUT = 5000 * CI_TIMEOUT_MULTIPLIER;

export const API_TIMEOUT = 10000 * CI_TIMEOUT_MULTIPLIER;

const ASK_AI = process.platform === 'darwin' ? 'Meta+Slash' : 'Control+Slash';

export const MOCK_STREAMING_DELAY_MS = process.env.CI ? 1500 : 3000;

function chatComposerInput(page: Page) {
  return page.locator('[data-testid="full-chat-view"] [data-testid="ai-input"]');
}

export async function ensureWorkspaceSelected(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 15000 });
}

async function openAIPanelForCheck(page: Page): Promise<void> {
  const input = chatComposerInput(page);

  const isEditable = await input.isEditable({ timeout: 250 }).catch(() => false);
  if (isEditable) {
    return;
  }

  await page.click('body');
  await waitForPaintFlush(page, 2);

  await page.keyboard.press(ASK_AI);
  if (!(await input.isEditable({ timeout: 1500 }).catch(() => false))) {
    await page.locator('[data-testid="ai-tools-button"]').click();
  }
  await page
    .locator(
      '[data-testid="full-chat-view"] [data-testid="ai-input"], [data-testid="chat-direct-api-key-warning"], button:has-text("Open Settings")'
    )
    .first()
    .waitFor({ state: 'visible', timeout: NORMAL_TIMEOUT })
    .catch(() => waitForPaintFlush(page, 2));
}

export async function ensureApiKeyConfigured(
  page: Page,
  apiKey = 'sk-ant-test-key-for-e2e-testing'
): Promise<void> {
  if (apiKey !== 'sk-ant-test-key-for-e2e-testing') {
    await seedAIProviderCredential(page, 'anthropic', apiKey);
    await openAIPanelForCheck(page);
    return;
  }
  await openAIPanelForCheck(page);

  const addKeyButton = page.getByTestId('chat-direct-api-key-warning');
  const openSettingsButton = page.locator('button:has-text("Open Settings")');
  const needsConfig =
    (await addKeyButton.isVisible({ timeout: 1000 }).catch(() => false)) ||
    (await openSettingsButton.isVisible({ timeout: 500 }).catch(() => false));

  if (needsConfig) {
    await page.locator('[data-testid="settings-button"]').click();
    await page.waitForSelector('[data-testid="settings-ai-host"]', { timeout: 5000 });
    const host = page.getByTestId('settings-ai-host');
    await host.getByRole('tab', { name: /Direct API/ }).click();
    const directApi = host.getByTestId('settings-api-keys-config');
    const anthropicProvider = directApi.getByTestId('direct-api-provider-anthropic');
    if (!(await anthropicProvider.isVisible({ timeout: 500 }).catch(() => false))) {
      await directApi.getByRole('button', { name: 'Add provider' }).click();
      await directApi.getByRole('button', { name: 'Anthropic', exact: true }).click();
    }
    await expect(anthropicProvider).toBeVisible();
    const apiKeyInput = anthropicProvider.getByLabel('Anthropic API key');
    const credentialStatus = anthropicProvider.getByTestId('direct-api-secret-status-anthropic');
    if (await credentialStatus.isVisible({ timeout: 500 }).catch(() => false)) {
      await expect(credentialStatus).toBeVisible();
    } else {
      const addKey = anthropicProvider.getByRole('button', { name: 'Add key' });
      if (await addKey.isVisible({ timeout: 500 }).catch(() => false)) await addKey.click();
      await expect(apiKeyInput).toHaveAttribute('placeholder', 'Paste an Anthropic API key');
      await apiKeyInput.fill('sk-ant-test-key-for-e2e-testing');
      await anthropicProvider.getByRole('button', { name: 'Save key' }).click();
      await expect(credentialStatus).toBeVisible({ timeout: 3000 });
    }

    const filesButton = page.locator('[data-testid="files-button"]');
    await filesButton.click();
    await expect(filesButton)
      .toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
      .catch(() => {});

    await openAIPanelForCheck(page);
  }
}

export async function ensureLiveAnthropicModelConfigured(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    type AISettingsStore = {
      getState: () => {
        model: string;
        providerModels: {
          anthropic?: { fetchStatus: string; fetchError: string | null; models: string[] };
        };
        refreshProviderStatuses: () => Promise<void>;
        setProvider: (provider: 'anthropic') => Promise<void>;
        retryFetchModels: (provider: 'anthropic') => Promise<void>;
        setAssistantRoute: (route: {
          kind: 'provider';
          provider: 'anthropic';
          model: string;
        }) => Promise<void>;
      };
    };

    const store = (window as unknown as { __aiSettingsStore?: AISettingsStore }).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore is not available');

    await store.getState().refreshProviderStatuses();
    await store.getState().setProvider('anthropic');
    await store.getState().retryFetchModels('anthropic');

    const state = store.getState();
    const modelState = state.providerModels.anthropic;
    if (modelState?.fetchStatus === 'error') {
      throw new Error(`Anthropic model discovery failed: ${modelState.fetchError}`);
    }
    const model = state.model?.trim();
    if (!model) throw new Error('Anthropic model discovery did not select a model');

    await state.setAssistantRoute({ kind: 'provider', provider: 'anthropic', model });
    return model;
  });
}

export async function clearAIState(page: Page): Promise<void> {
  await page.evaluate(() => {
    const keysToRemove = [
      'ai-chat-store',
      'waypoint-desktop-canvas',
      'waypoint-designs',
      'waypoint-verification-store',
    ];
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('dnaforge-browser-mock-keyring:')) {
        localStorage.removeItem(key);
      }
    }
  });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await dismissWhatsNewDialog(page);
  await dismissConsentBanner(page);
  await ensureWorkspaceSelected(page);
}

export async function getAIInput(page: Page) {
  const input = chatComposerInput(page);
  if (await input.isVisible({ timeout: 1000 }).catch(() => false)) {
    return input;
  }
  await expandAIPanel(page);
  await expect(input).toBeVisible({ timeout: NORMAL_TIMEOUT });
  return input;
}

export async function expandAIPanel(page: Page): Promise<void> {
  const input = chatComposerInput(page);

  const isEditable = await input.isEditable({ timeout: 250 }).catch(() => false);
  if (isEditable) {
    return;
  }

  await page.click('body');
  await waitForPaintFlush(page, 2);

  const askButton = page.locator('[data-testid="ai-tools-button"]');
  const askButtonVisible = await askButton.isVisible().catch(() => false);

  if (askButtonVisible) {
    await page.keyboard.press(ASK_AI);
    if (!(await input.isEditable({ timeout: 1500 }).catch(() => false))) {
      await askButton.click();
    }
  } else {
    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __canvasStore?: { getState: () => { openChatTab?: () => void } };
        }
      ).__canvasStore;
      store?.getState().openChatTab?.();
    });
  }

  await expect(input).toBeEditable({ timeout: NORMAL_TIMEOUT });
}

export async function approvePendingToolMutation(page: Page, toolName: string): Promise<void> {
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toBeVisible({ timeout: API_TIMEOUT });
  await expect(dialog).toContainText('Allow this change?');
  await expect(dialog).toContainText(`run ${toolName}`);
  await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(dialog).toHaveCount(0, { timeout: API_TIMEOUT });
}

export async function ensureHistorySidebarOpen(page: Page): Promise<void> {
  const conversationItem = page.locator('[data-testid="conversation-item"]');

  const isVisible = await conversationItem
    .first()
    .isVisible()
    .catch(() => false);
  if (isVisible) {
    return;
  }

  const historyButton = page.locator('[data-testid="ai-history-button"]');
  await expect(historyButton).toBeVisible({ timeout: FAST_TIMEOUT });
  await historyButton.click();

  await expect(conversationItem.first()).toBeVisible({ timeout: FAST_TIMEOUT });
}

export async function setupAITest(page: Page): Promise<void> {
  const { TEST_AGENT_CALLER } =
    await import('../../../apps/desktop/src/test/fixtures/agent-caller');
  await page.route('**/mcp/caller', async (route) => {
    await route.fulfill({ json: { ok: true, caller: TEST_AGENT_CALLER } });
  });
  await page.evaluate((apiKey) => {
    type ProviderStatus = { isConfigured: boolean; keySource: 'keyring' | 'none' | 'env' };
    type AISettingsState = {
      provider: 'anthropic';
      model: string;
      assistantRoute: {
        kind: 'provider';
        provider: 'anthropic';
        model: string;
      };
      agentTransport: null;
      isConfigured: boolean;
      providerStatuses: Record<string, ProviderStatus>;
      keyringError: null;
      isLoading: boolean;
    };
    type AISettingsStore = {
      getState: () => AISettingsState;
      setState: (state: Partial<AISettingsState>) => void;
    };

    const model = 'claude-sonnet-4-6';
    localStorage.setItem('dnaforge-browser-mock-keyring:dnaforge:anthropic_api_key', apiKey);

    const store = (window as unknown as { __aiSettingsStore?: AISettingsStore }).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore is not available');
    const state = store.getState();
    store.setState({
      provider: 'anthropic',
      model,
      assistantRoute: { kind: 'provider', provider: 'anthropic', model },
      agentTransport: null,
      isConfigured: true,
      providerStatuses: {
        ...state.providerStatuses,
        anthropic: { isConfigured: true, keySource: 'keyring' },
      },
      keyringError: null,
      isLoading: false,
    });
  }, 'sk-ant-test-key-for-e2e-testing');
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
        model: 'claude-sonnet-4-6',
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
      delta: { stop_reason: toolCalls.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 50 },
    })}\n\n`
  );

  events.push(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);

  return events.join('');
}

export function createTextSSE(text: string, chunks: readonly string[] = [text]): string {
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
        model: 'claude-sonnet-4-6',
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

  for (const chunk of chunks) {
    events.push(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: chunk },
      })}\n\n`
    );
  }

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

export function createMockToolResponse(
  toolCalls: Array<{ name: string; input: Record<string, unknown> }>,
  textResponse?: string
): {
  type: 'tool';
  toolCalls: Array<{ name: string; input: Record<string, unknown> }>;
  text?: string;
} {
  return { type: 'tool', toolCalls, text: textResponse };
}

export function createMockTextResponse(text: string): { type: 'text'; text: string } {
  return { type: 'text', text };
}

export function createMockChunkedTextResponse(chunks: readonly string[]): {
  type: 'text';
  text: string;
  chunks: string[];
} {
  return { type: 'text', text: chunks.join(''), chunks: [...chunks] };
}

type MockResponse =
  | {
      type: 'tool';
      toolCalls: Array<{ name: string; input: Record<string, unknown> }>;
      text?: string;
    }
  | { type: 'text'; text: string; chunks?: string[] };

const TITLE_INSTRUCTIONS_START = 'Name this conversation for a chat history list.';
const TITLE_PROMPT_PREFIX = 'User request: ';

type MessagesRequestBody = {
  system?: unknown;
  messages?: Array<{ role?: unknown; content?: unknown }>;
  tools?: unknown;
};

function parseMessagesRequest(raw: string | null): MessagesRequestBody | null {
  if (!raw) return null;
  try {
    const body: unknown = JSON.parse(raw);
    return body !== null && typeof body === 'object' ? (body as MessagesRequestBody) : null;
  } catch {
    return null;
  }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: { type?: unknown; text?: unknown }) =>
      block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
    )
    .join('');
}

export function conversationTitleRequestText(raw: string | null): string | null {
  const body = parseMessagesRequest(raw);
  if (!body) return null;
  if (Array.isArray(body.tools) && body.tools.length > 0) return null;
  if (!contentText(body.system).startsWith(TITLE_INSTRUCTIONS_START)) return null;
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length !== 1 || messages[0]?.role !== 'user') return null;
  const prompt = contentText(messages[0].content);
  if (!prompt.startsWith(TITLE_PROMPT_PREFIX)) return null;
  try {
    const userText: unknown = JSON.parse(prompt.slice(TITLE_PROMPT_PREFIX.length));
    return typeof userText === 'string' ? userText : null;
  } catch {
    return null;
  }
}

export function describeMessagesRequest(raw: string | null): string {
  const body = parseMessagesRequest(raw);
  if (!body) return 'a request whose body is not JSON';
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const toolCount = Array.isArray(body.tools) ? body.tools.length : 0;
  const last = messages.at(-1);
  const lastContent = last?.content;
  const toolResults = Array.isArray(lastContent)
    ? lastContent.filter((block: { type?: unknown }) => block?.type === 'tool_result').length
    : 0;
  const text = contentText(lastContent).replace(/\s+/g, ' ').trim();
  const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  const lastPart = toolResults > 0 ? `${toolResults} tool result(s)` : JSON.stringify(shown);
  return (
    `${messages.length} message(s), the last from ${String(last?.role ?? 'nobody')}: ` +
    `${lastPart}; ${toolCount} tool(s) offered`
  );
}

export interface MockLLM {
  setNextResponses: (responses: MockResponse[]) => void;
  getToolCallsMade: () => Array<{ name: string; arguments: string }>;
  getToolResults: () => Array<{ toolUseId: string; content: string; isError: boolean }>;
  setResponseDelay: (delayMs: number) => void;
  waitForIdle: () => Promise<void>;
  allowToolFailures: (...toolNames: string[]) => void;
  getAllowedToolFailures: () => ReadonlySet<string>;
  getCapturedRequestBodies: () => string[];
  takeUnscriptedRequests: () => string[];
}

function eventStreamResponse(body: string) {
  return {
    status: 200,
    contentType: 'text/event-stream',
    headers: {
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
    body,
  };
}

export async function setupMockLLM(page: Page): Promise<MockLLM> {
  let responseQueue: MockResponse[] = [];
  const capturedRequestBodies: string[] = [];
  const unscriptedRequests: string[] = [];
  let requestCount = 0;
  let responseDelayMs = 0;
  let inFlightCount = 0;

  await page.route('**/api.anthropic.com/**', async (route: Route) => {
    requestCount++;
    const requestNumber = requestCount;
    let raw: string | null = null;
    try {
      raw = route.request().postData();
    } catch {}

    const titleText = conversationTitleRequestText(raw);
    if (titleText !== null) {
      await route.fulfill(eventStreamResponse(createTextSSE(titleText.trim() || 'Mock chat')));
      return;
    }

    inFlightCount++;
    try {
      if (raw) capturedRequestBodies.push(raw);

      const mockResponse = responseQueue.shift();
      if (!mockResponse) {
        const description = `#${requestNumber}: ${describeMessagesRequest(raw)}`;
        unscriptedRequests.push(description);
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: `Unscripted mock LLM request ${description}`,
            },
          }),
        });
        return;
      }

      const sseBody =
        mockResponse.type === 'tool'
          ? createToolCallSSE(mockResponse.toolCalls, mockResponse.text)
          : createTextSSE(mockResponse.text, mockResponse.chunks);

      if (responseDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
      }

      await route.fulfill(eventStreamResponse(sseBody));
    } finally {
      inFlightCount--;
    }
  });

  return {
    setNextResponses: (responses: MockResponse[]) => {
      responseQueue = [...responses];
    },
    getToolCallsMade: () =>
      extractToolTraffic(capturedRequestBodies).calls.map(({ name, arguments: args }) => ({
        name,
        arguments: args,
      })),
    getToolResults: () => extractToolTraffic(capturedRequestBodies).results,
    allowToolFailures: (...toolNames: string[]) => allowToolFailuresShared(...toolNames),
    getAllowedToolFailures: () => readToolFailureRecords().allowed,
    getCapturedRequestBodies: () => [...capturedRequestBodies],
    takeUnscriptedRequests: () => unscriptedRequests.splice(0),
    setResponseDelay: (delayMs: number) => {
      responseDelayMs = delayMs;
    },
    waitForIdle: async () => {
      await expect(async () => {
        expect(inFlightCount).toBe(0);
        expect(responseQueue.length).toBe(0);
        const chatIdle = await page.evaluate(() => {
          type ChatStore = {
            getState: () => { isLoading: boolean; isStreaming: boolean };
          };
          const store = (window as unknown as { __chatStore?: ChatStore }).__chatStore;
          if (!store) throw new Error('window.__chatStore is not available');
          const state = store.getState();
          return !state.isLoading && !state.isStreaming;
        });
        expect(chatIdle).toBe(true);
      }).toPass({ timeout: API_TIMEOUT });
    },
  };
}

export class CanvasHelper {
  private baselineTabIds = new Set<string>();

  constructor(private page: Page) {}

  private baselineTabExclusionSelector(): string {
    return [...this.baselineTabIds]
      .map((id) => `:not([data-tab-id="${id.replace(/["\\]/g, '\\$&')}"])`)
      .join('');
  }

  get allTabs() {
    return this.page.locator(
      `[role="tab"][data-tab-id]:not([data-tab-type="chat"])${this.baselineTabExclusionSelector()}`
    );
  }

  get activeTab() {
    return this.page.locator('[role="tab"][aria-selected="true"]');
  }

  getTabsByType(type: string) {
    return this.page.locator(
      `[role="tab"][data-tab-id][data-tab-type="${type}"]${this.baselineTabExclusionSelector()}`
    );
  }

  getTabByLabel(label: string) {
    return this.page.locator(`[data-tab-label="${label}"]`);
  }

  getTabById(tabId: string) {
    return this.page.locator(`[data-testid="tab-${tabId}"]`);
  }

  get panels() {
    return this.page.locator('[data-testid^="panel-"][data-panel-focused]');
  }

  async getTabCount(): Promise<number> {
    return this.allTabs.count();
  }

  async getPanelCount(): Promise<number> {
    return this.panels.count();
  }

  async assertCleanState(): Promise<void> {
    const existingTabs = this.page.locator('[role="tab"][data-tab-id]:not([data-tab-type="chat"])');
    const existingTabIds = await existingTabs.evaluateAll((tabs) =>
      tabs
        .map((tab) => tab.getAttribute('data-tab-id'))
        .filter((tabId): tabId is string => Boolean(tabId))
    );
    this.baselineTabIds = new Set(existingTabIds);
    await expect(this.allTabs).toHaveCount(0, { timeout: 2000 });
  }

  async getLayoutDirection(): Promise<'vertical' | 'horizontal' | null> {
    const splitContainer = this.page.locator('[data-split-direction]');
    if (await splitContainer.isVisible({ timeout: 1000 }).catch(() => false)) {
      return (await splitContainer.getAttribute('data-split-direction')) as
        | 'vertical'
        | 'horizontal'
        | null;
    }
    return null;
  }
}

export async function ensureChatTabActive(page: Page): Promise<void> {
  const input = chatComposerInput(page);
  if (await input.isVisible({ timeout: 500 }).catch(() => false)) return;

  const chatTab = page.locator('[data-tab-type="chat"]');
  if (await chatTab.isVisible({ timeout: 500 }).catch(() => false)) {
    await chatTab.click();
    await input
      .waitFor({ state: 'visible', timeout: 1000 })
      .catch(() => waitForPaintFlush(page, 2));
  }
}

export async function waitForAssistantMessages(page: Page, count: number): Promise<void> {
  await expect(async () => {
    await ensureChatTabActive(page);
    const messages = page.locator('[data-testid="assistant-message"]');
    await expect(messages).toHaveCount(count);
  }).toPass({ timeout: API_TIMEOUT });
}

export async function waitForAtLeastAssistantMessages(page: Page, minCount: number): Promise<void> {
  await expect(async () => {
    await ensureChatTabActive(page);
    const messages = page.locator('[data-testid="assistant-message"]');
    const count = await messages.count();
    expect(count).toBeGreaterThanOrEqual(minCount);
  }).toPass({ timeout: API_TIMEOUT });
}

export async function sendAIMessage(page: Page, message: string): Promise<void> {
  const input = await getAIInput(page);
  await expect(input).toBeEnabled({ timeout: API_TIMEOUT });
  await input.fill(message);
  const sendButton = page.getByTestId('chat-send-button').last();
  await expect(sendButton).toBeEnabled({ timeout: 2000 });

  await page.evaluate(() => {
    const win = window as unknown as { __waypoint_clearToasts?: () => void };
    win.__waypoint_clearToasts?.();
  });
  await expect(page.getByTestId('toast-container')).toHaveCount(0);
  await sendButton.click();
}

export async function sendAIMessageAndWait(
  page: Page,
  message: string,
  expectedResponseCount: number
): Promise<void> {
  await sendAIMessage(page, message);
  await waitForAtLeastAssistantMessages(page, expectedResponseCount);
}

export async function assertSequenceTabLoaded(page: Page, timeout = API_TIMEOUT): Promise<void> {
  const loadedEl = page.locator('[data-testid="sequence-loaded"]');
  const errorEl = page.locator('[data-testid="sequence-error"]');

  await expect(loadedEl).toBeVisible({ timeout });
  await expect(errorEl).not.toBeVisible();
}

export const KNOWN_UUIDS = {
  SEQ_PUC19: '00000000-0000-0000-0000-000000000001',
  SEQ_PBR322: '00000000-0000-0000-0000-000000000002',
  SEQ_GFP: '00000000-0000-0000-0000-000000000003',
  NOTEBOOK: '00000000-0000-0000-0000-000000000004',
  PRIMER: '00000000-0000-0000-0000-000000000005',
  REGION: '00000000-0000-0000-0000-000000000006',
  STRUCTURE_SELECTION: '00000000-0000-0000-0000-000000000007',
} as const;

export async function seedReference(
  page: Page,
  params: {
    id: string;
    entityType: string;
    displayLabel: string;
    locator: string;
    deepLinkParams?: Record<string, unknown> | null;
    data?: Record<string, unknown> | null;
  }
): Promise<void> {
  await page.evaluate((p) => {
    (window as unknown as DesktopTestWindow).__mockUtils.seedEntityReference({
      id: p.id,
      entity_type: p.entityType,
      display_label: p.displayLabel,
      locator: p.locator,
      deep_link_params: p.deepLinkParams ? JSON.stringify(p.deepLinkParams) : null,
      data: p.data ? JSON.stringify(p.data) : null,
    });
  }, params);
}

export async function getReferencesFromDB(
  page: Page
): Promise<Array<{ id: string; locator: string; [key: string]: unknown }>> {
  return page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__mockUtils.getEntityReferences()
  );
}
