import { expect, type Page } from '@playwright/test';
import { stageAskAiChipViaGesture } from './ask-ai-gesture';
import { scrollWrapToPosition } from '../../helpers/wrap-viewer';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

const ANSWER = 'The large selection is available by reference for analysis.';
type Checkpoint = (name: string, assertion: () => Promise<void>) => Promise<void>;

export async function largeSelectionCliWorkflow(
  page: Page,
  documentId: string,
  checkpoint: Checkpoint = async (_, assertion) => assertion()
) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate((answer) => {
    const w = window as unknown as DesktopTestWindow;
    const listeners = new Set<(event: unknown) => void>();
    w.__largeSelectionPrompts = [];
    w.__waypointTestAgentSession = {
      onEvent(callback: (event: unknown) => void) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      async start(request: any) {
        w.__largeSelectionPrompts.push(request.prompt);
        const sessionId = request.sessionId ?? `large-selection-${crypto.randomUUID()}`;
        for (const listener of listeners) {
          listener({
            sessionId,
            provider: 'codex-sdk',
            type: 'trace',
            event: {
              transport: 'codex-sdk',
              sequence: w.__largeSelectionPrompts.length,
              receivedAt: new Date().toISOString(),
              providerEventType: 'item.completed',
              providerItemType: 'message',
              providerItemId: `large-selection-answer-${w.__largeSelectionPrompts.length}`,
              raw: { item: { text: answer } },
              display: { kind: 'assistant_text', title: 'Assistant', text: answer },
              versions: { sdkVersion: 'test', cliVersion: 'test' },
              terminal: 'completed',
            },
          });
        }
        return {
          sessionId,
          provider: 'codex-sdk',
          authorityProfileId: request.authorityProfileId,
          ok: true,
          text: answer,
          durationMs: 1,
          stopState: 'completed',
        };
      },
      async cancel() {
        return { ok: true, cancelled: false, state: 'not_found' };
      },
      async get() {
        return null;
      },
    };
    const agentDetection = {
      codex: {
        cli: 'installed',
        path: '/test/codex',
        auth: 'authenticated',
        defaultModel: 'gpt-5-codex',
        authMode: 'chatgpt',
        authFilePresent: true,
      },
    };
    w.__aiSettingsStore.setState({
      assistantRoute: { kind: 'cli', transport: 'codex-sdk', permissionMode: 'app-supervised' },
      agentTransport: 'codex-sdk',
      isConfigured: true,
      agentDetection,
      refreshAgentDetection: async () => {
        w.__aiSettingsStore.setState({ agentDetection });
        return agentDetection;
      },
      cliModelSettings: { 'codex-sdk': { model: 'gpt-5-codex', reasoningEffort: 'high' } },
    });
  }, ANSWER);

  await scrollWrapToPosition(page, 1_031_748);
  const { refId } = await stageAskAiChipViaGesture(page, documentId, {
    start: 1_031_747,
    end: 2_211_422,
  });
  const inline = page.getByTestId('ask-ai-inline-chat');
  const reference = async () =>
    page.evaluate(async (id) => {
      const rows = await (window as unknown as DesktopTestWindow).electronAPI!.db.select(
        'SELECT data FROM entity_references WHERE id = ?',
        [id]
      );
      return JSON.parse(rows[0].data);
    }, refId);

  await checkpoint('Large sequence selection attached', async () => {
    await expect(inline.locator(`[data-testid="ref-chip-${refId}"]`)).toBeVisible();
    const descriptor = await reference();
    expect(descriptor.measured).toMatchObject({
      start: 1_031_748,
      end: 2_211_423,
      length: 1_179_676,
    });
    expect(descriptor.measured.readingFrames.length).toBeGreaterThan(1000);
    expect(JSON.stringify(descriptor).length).toBeGreaterThan(200_000);
  });

  await inline.getByTestId('ai-input').fill('What genes are in this selection?');
  await inline.getByRole('button', { name: 'Send message' }).click();
  await checkpoint('Large selection question reaches CLI agent', async () => {
    await expect(inline.getByTestId('assistant-message').filter({ hasText: ANSWER })).toHaveCount(
      1,
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    const prompts = await page.evaluate(() =>
      ((window as unknown as DesktopTestWindow).__largeSelectionPrompts as string[]).filter(
        (prompt) => prompt.includes('**Current user request:**')
      )
    );
    expect(prompts).toHaveLength(1);
    expect(Buffer.byteLength(prompts[0])).toBeLessThan(60 * 1024);
    expect(prompts[0]).toContain('What genes are in this selection?');
    expect(prompts[0]).toContain(`waypoint://selection/${refId}`);
    expect(prompts[0]).toContain('1179676');
    expect(prompts[0]).not.toMatch(/[ACGT]{500}/);
    expect((await reference()).measured.readingFrames.length).toBeGreaterThan(1000);
    expect(errors).toEqual([]);
  });
  return { refId, descriptor: await reference(), errors };
}
