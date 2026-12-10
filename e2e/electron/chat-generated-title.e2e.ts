// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { applyProviderConfig, createTextSSE, sendWhenReady } from './helpers/ai-tool-call-mock';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('a new chat gets a descriptive history title while its first answer is still running', async ({
  page,
}) => {
  await page.getByTestId('ai-tools-button').click();
  await applyProviderConfig(page);
  await page.evaluate(
    ({ answerSse, titleSse }) => {
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const testWindow = window as unknown as DesktopTestWindow;
      const originalFetch = window.fetch;
      let releaseAnswer: (() => void) | null = null;
      testWindow.__releaseTitleTestAnswer = () => releaseAnswer?.();
      testWindow.__titleTestRequests = [];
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
          const body =
            typeof init?.body === 'string'
              ? init.body
              : input instanceof Request
                ? await input.clone().text()
                : '';
          if (body.includes('Name this conversation for a chat history list.')) {
            testWindow.__titleTestRequests.push('title');
            return new Response(titleSse, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            });
          }
          testWindow.__titleTestRequests.push('answer');
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                releaseAnswer = () => {
                  controller.enqueue(new TextEncoder().encode(answerSse));
                  controller.close();
                };
              },
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
          );
        }
        return originalFetch(input, init);
      };
      /* eslint-enable @typescript-eslint/no-explicit-any */
    },
    {
      answerSse: createTextSSE('The difference is how the two approaches measure gene expression.'),
      titleSse: createTextSSE('RNA Sequencing vs qPCR'),
    }
  );

  const prompt =
    'Could you compare RNA sequencing and quantitative PCR for measuring gene expression in a small pilot study, including when each method is useful?';
  await sendWhenReady(page, prompt);
  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(
    'RNA Sequencing vs qPCR'
  );
  const header = page.getByTestId('ai-active-conversation-title-button');
  await header.hover();
  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(
    'RNA Sequencing vs qPCR'
  );
  await expect(header).toHaveAttribute('aria-label', 'Conversation title: RNA Sequencing vs qPCR');
  await expect(header).not.toContainText(prompt);

  await page.getByTestId('ai-history-button').click();
  const row = page.getByTestId('conversation-item').filter({ hasText: 'RNA Sequencing vs qPCR' });
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText(prompt.slice(0, 50));

  const pending = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: {
            select: <T>(sql: string, params?: unknown[]) => Promise<T>;
          };
        };
      }
    ).electronAPI;
    return api.db.select<Array<{ title: string; status: string }>>(
      `SELECT c.title, t.status FROM conversations c
       JOIN chat_turns t ON t.conversation_id = c.id
       WHERE c.title = ?`,
      ['RNA Sequencing vs qPCR']
    );
  });
  expect(pending).toEqual([{ title: 'RNA Sequencing vs qPCR', status: 'running' }]);
  expect(
    await page.evaluate(
      () => (window as unknown as { __titleTestRequests: string[] }).__titleTestRequests
    )
  ).toEqual(expect.arrayContaining(['title', 'answer']));

  await page.evaluate(() =>
    (window as unknown as { __releaseTitleTestAnswer: () => void }).__releaseTitleTestAnswer()
  );
  await expect(
    page.getByText('The difference is how the two approaches measure gene expression.')
  ).toBeVisible();

  await page.reload();
  await expect(page.getByRole('tab', { name: /RNA Sequencing vs qPCR/u })).toBeVisible();
  const reloadedHistory = page.getByTestId('ai-conversation-list');
  await expect(reloadedHistory).toHaveAttribute('data-history-read-status', 'ready');
  await expect(
    reloadedHistory.getByRole('button', {
      name: 'Open recent conversation: RNA Sequencing vs qPCR',
    })
  ).toBeVisible();
  const reloadedTitles = await page.evaluate(() => {
    const store = (
      window as unknown as {
        __chatStore: {
          getState: () => {
            conversations: Array<{ title: string }>;
          };
        };
      }
    ).__chatStore;
    return store.getState().conversations.map((conversation) => conversation.title);
  });
  expect(reloadedTitles).toContain('RNA Sequencing vs qPCR');
});

test('Codex chat naming does not wait for its first agent turn to finish', async ({ page }) => {
  await page.evaluate(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const testWindow = window as unknown as DesktopTestWindow;
    const listeners = new Set<(payload: unknown) => void>();
    testWindow.__titleCliRequests = [];
    testWindow.__waypointTestAgentSession = {
      onEvent(callback: (payload: unknown) => void) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      start(request: {
        sessionId: string;
        conversationId: string | null;
        authorityProfileId: string;
        toolExposure?: string;
      }) {
        testWindow.__titleCliRequests.push({
          conversationId: request.conversationId,
          toolExposure: request.toolExposure,
        });
        if (request.conversationId === null) {
          return Promise.resolve({
            sessionId: request.sessionId,
            provider: 'codex-sdk',
            authorityProfileId: request.authorityProfileId,
            ok: true,
            text: 'RNA Sequencing vs qPCR',
            durationMs: 10,
            stopState: 'completed',
          });
        }
        return new Promise((resolve) => {
          testWindow.__releaseTitleCliAnswer = () => {
            for (const listener of listeners) {
              listener({
                sessionId: request.sessionId,
                provider: 'codex-sdk',
                type: 'trace',
                event: {
                  transport: 'codex-sdk',
                  sequence: 0,
                  receivedAt: new Date().toISOString(),
                  providerEventType: 'item.completed',
                  providerItemType: 'message',
                  providerItemId: 'title-test-assistant-message',
                  raw: { item: { text: 'The methods have different strengths.' } },
                  display: {
                    kind: 'assistant_text',
                    title: 'Assistant',
                    text: 'The methods have different strengths.',
                  },
                  versions: { sdkVersion: 'test', cliVersion: 'codex test' },
                  terminal: 'completed',
                },
              });
            }
            resolve({
              sessionId: request.sessionId,
              provider: 'codex-sdk',
              authorityProfileId: request.authorityProfileId,
              ok: true,
              text: 'The methods have different strengths.',
              durationMs: 10,
              stopState: 'completed',
            });
          };
        });
      },
      async cancel(sessionId: string) {
        return { ok: true, cancelled: false, state: 'not_found', sessionId };
      },
      async get() {
        return null;
      },
    };
    const agentDetection = {
      codex: {
        cli: 'installed',
        path: '/usr/local/bin/codex',
        auth: 'authenticated',
        defaultModel: 'gpt-5-codex',
        authMode: 'chatgpt',
        authFilePresent: true,
      },
    };
    testWindow.__aiSettingsStore.setState({
      assistantRoute: {
        kind: 'cli',
        transport: 'codex-sdk',
        permissionMode: 'app-supervised',
      },
      agentTransport: 'codex-sdk',
      isConfigured: true,
      agentDetection,
      refreshAgentDetection: async () => {
        testWindow.__aiSettingsStore.setState({ agentDetection });
        return agentDetection;
      },
      cliModelSettings: {
        'codex-sdk': { model: 'gpt-5-codex', reasoningEffort: 'high' },
      },
    });
    /* eslint-enable @typescript-eslint/no-explicit-any */
  });
  await page.getByTestId('ai-tools-button').click();

  const prompt =
    'Compare RNA sequencing and quantitative PCR for measuring gene expression in a small pilot study.';
  await page.getByTestId('ai-input').fill(prompt);
  await expect(page.getByTestId('chat-send-button')).toBeEnabled();
  await page.getByTestId('chat-send-button').click();

  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(
    'RNA Sequencing vs qPCR'
  );
  const pending = await page.evaluate(async () => {
    const testWindow = window as unknown as {
      __titleCliRequests: Array<{ conversationId: string | null; toolExposure?: string }>;
      electronAPI: {
        db: {
          select: <T>(sql: string, params?: unknown[]) => Promise<T>;
        };
      };
    };
    const rows = await testWindow.electronAPI.db.select<Array<{ title: string; status: string }>>(
      `SELECT c.title, t.status FROM conversations c
       JOIN chat_turns t ON t.conversation_id = c.id
       WHERE c.title = ?`,
      ['RNA Sequencing vs qPCR']
    );
    return { rows, requests: testWindow.__titleCliRequests };
  });
  expect(pending.rows).toEqual([{ title: 'RNA Sequencing vs qPCR', status: 'running' }]);
  expect(pending.requests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ conversationId: null, toolExposure: 'none' }),
    ])
  );
  expect(pending.requests.some((request) => request.conversationId !== null)).toBe(true);
  await page.getByTestId('ai-history-button').click();
  await expect(
    page.getByTestId('conversation-item').filter({ hasText: 'RNA Sequencing vs qPCR' })
  ).toHaveCount(1);

  await page.evaluate(() =>
    (window as unknown as { __releaseTitleCliAnswer: () => void }).__releaseTitleCliAnswer()
  );
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
});
