// @electron-lane linux
import { expect, test } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('a saved design claim becomes a durable chip that opens the actual artifact', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.getByTestId('ai-tools-button').click();
  await page.evaluate(async (workspaceRoot) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const app = window as unknown as DesktopTestWindow;
    await app.__aiSettingsStore.getState().refreshAgentDetection();
    const listeners = new Set<(payload: unknown) => void>();
    app.__waypointTestAgentSession = {
      onEvent(callback: (payload: unknown) => void) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      async start(request: {
        sessionId: string;
        conversationId: string | null;
        authorityProfileId: string;
      }) {
        if (!request.conversationId) {
          return {
            sessionId: request.sessionId,
            provider: 'codex-sdk',
            authorityProfileId: request.authorityProfileId,
            ok: true,
            text: 'Example Design Draft',
            durationMs: 1,
            stopState: 'completed',
          };
        }
        const designStore = app.__test.getDesignStore();
        const designId = designStore.createDesign('Example design draft');
        app.__artifactDeliveryTestDesignId = designId;
        const saved = await app.__test.createDesignArtifactForTest({
          workspaceRoot,
          design: app.__test.getDesignStore().designs[designId],
        });
        if (!saved.artifact || !saved.binding) throw new Error('Design artifact was not saved');
        const answer = `I saved the design.\nDesign ID: ${designId}\nResource URI: waypoint://design/${designId}`;
        const emit = (event: Record<string, unknown>) => {
          for (const listener of listeners) {
            listener({
              sessionId: request.sessionId,
              provider: 'codex-sdk',
              type: 'trace',
              event: {
                transport: 'codex-sdk',
                receivedAt: new Date().toISOString(),
                versions: { sdkVersion: 'test', cliVersion: 'codex test' },
                ...event,
              },
            });
          }
        };
        emit({
          sequence: 0,
          providerEventType: 'item.completed',
          providerItemType: 'mcp_tool_call',
          providerItemId: 'create-design',
          raw: {},
          display: {
            kind: 'tool',
            title: 'Using DNAForge tool',
            status: 'completed',
            text: 'create_design',
          },
          toolCalls: [
            {
              id: 'create-design',
              name: 'create_design',
              mcpServer: 'dnaforge',
              status: 'completed',
              input: { name: 'Example design draft' },
              output: {
                structuredContent: {
                  ok: true,
                  result: { designId, name: 'Example design draft' },
                },
              },
            },
          ],
        });
        emit({
          sequence: 1,
          providerEventType: 'item.completed',
          providerItemType: 'message',
          providerItemId: 'assistant-answer',
          raw: { item: { text: answer } },
          display: { kind: 'assistant_text', title: 'Assistant', text: answer },
        });
        return {
          sessionId: request.sessionId,
          provider: 'codex-sdk',
          authorityProfileId: request.authorityProfileId,
          ok: true,
          text: answer,
          durationMs: 1,
          stopState: 'completed',
        };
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
    app.__aiSettingsStore.setState({
      assistantRoute: {
        kind: 'cli',
        transport: 'codex-sdk',
        permissionMode: 'app-supervised',
      },
      agentTransport: 'codex-sdk',
      isConfigured: true,
      agentDetection,
      refreshAgentDetection: async () => {
        app.__aiSettingsStore.setState({ agentDetection });
        return agentDetection;
      },
      cliModelSettings: {
        'codex-sdk': { model: 'gpt-5-codex', reasoningEffort: 'high' },
      },
    });
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, workspace.dir);

  await page.getByTestId('ai-input').fill('Make an editable example design in this project.');
  await page.getByTestId('chat-send-button').click();
  const answer = page.getByTestId('assistant-message').last();
  const chip = answer.locator('[data-testid^="ref-chip-"]');
  await expect(chip).toHaveCount(1, { timeout: 30_000 });
  await expect(chip).toContainText('Example design draft');
  await expect(answer).toContainText('I saved the design.');
  await expect(answer).not.toContainText(
    /Design ID|Resource URI|waypoint:\/\/|[0-9a-f]{8}-[0-9a-f]{4}/iu
  );
  const referenceId = (await chip.getAttribute('data-testid'))?.replace('ref-chip-', '');
  const designId = await page.evaluate(
    () =>
      (window as unknown as { __artifactDeliveryTestDesignId: string })
        .__artifactDeliveryTestDesignId
  );
  const rows = await page.evaluate(async (id) => {
    const db = (
      window as unknown as {
        electronAPI: { db: { select: <T>(sql: string, params: unknown[]) => Promise<T> } };
      }
    ).electronAPI.db;
    return db.select<Array<{ locator: string; count: number }>>(
      `SELECT er.locator, COUNT(*) AS count FROM message_references mr
       JOIN entity_references er ON er.id = mr.reference_id
       WHERE mr.reference_id = ? GROUP BY er.locator`,
      [id]
    );
  }, referenceId);
  expect(rows).toEqual([{ locator: `entity://assembly/${designId}`, count: 1 }]);

  await chip.click();
  await expect(page.locator('[role="tab"][data-tab-type="design"]')).toHaveAttribute(
    'data-tab-label',
    'Example design draft'
  );
  expect(
    await page.evaluate((id) => Boolean(window.__test?.getDesignStore().designs[id]), designId)
  ).toBe(true);
  expect(pageErrors).toEqual([]);

  await page.evaluate(async (id) => {
    await window.electronAPI.db.execute('DELETE FROM message_references WHERE reference_id = ?', [
      id,
    ]);
  }, referenceId);
  await page.reload();
  const repairedChip = page
    .getByTestId('assistant-message')
    .last()
    .locator('[data-testid^="ref-chip-"]');
  await expect(repairedChip).toContainText('Example design draft');
  await expect(page.getByTestId('assistant-message').last()).not.toContainText(
    /Design ID|Resource URI|waypoint:\/\/|[0-9a-f]{8}-[0-9a-f]{4}/iu
  );
  expect(await repairedChip.getAttribute('data-testid')).not.toBe(`ref-chip-${referenceId}`);
});
