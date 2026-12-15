// @electron-lane linux

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

for (const mode of ['saved', 'unsaved', 'synthetic'] as const) {
  test(`notebook completion verifies native persistence before delivery: ${mode}`, async ({
    page,
    workspace,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (mode === 'synthetic')
      writeFileSync(join(workspace.dir, 'Expression planning.md'), 'Source notes only.');
    await page.evaluate(
      async ({ workspaceRoot, mode }) => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const app = window as unknown as DesktopTestWindow;
        await app.__aiSettingsStore.getState().refreshAgentDetection();
        const listeners = new Set<(event: unknown) => void>();
        app.__waypointTestAgentSession = {
          onEvent(listener: (event: unknown) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          async start(request: {
            sessionId: string;
            conversationId: string | null;
            authorityProfileId: string;
          }) {
            const done = (text: string) => ({
              sessionId: request.sessionId,
              provider: 'codex-sdk',
              authorityProfileId: request.authorityProfileId,
              ok: true,
              text,
              durationMs: 1,
              stopState: 'completed',
            });
            if (!request.conversationId) return done('Expression planning');
            await app.__test.waitForNativeDocumentReadiness();
            let saved: any;
            if (mode === 'synthetic') {
              const id = `${crypto.randomUUID()}::${crypto.randomUUID()}`;
              saved = {
                documentId: id,
                pageId: id,
                title: 'Expression planning',
                workspaceRoot,
                path: `${workspaceRoot}/Expression planning.md`,
                revision: 'claimed',
                persistedRevision: 'claimed',
                canonicalFingerprint: 'a7f12d642ceeb17f',
                ready: true,
                dirty: false,
                saving: false,
              };
            } else {
              const created = await app.electronAPI!.notebook.create({
                title: 'Expression planning',
                workspaceRoot,
                requestId: crypto.randomUUID(),
              });
              if (created.status !== 'created') throw Error(JSON.stringify(created));
              saved = await app.electronAPI!.notebook.execute({
                documentId: created.snapshot.documentId,
                expectedRevision: created.snapshot.revision,
                operation: {
                  kind: 'splice-blocks',
                  index: 0,
                  deleteCount: 1,
                  blocks: [
                    {
                      type: 'paragraph',
                      content: [
                        {
                          type: 'text',
                          text: 'Retain the complete source sequence and native membrane anchor.',
                        },
                      ],
                    },
                  ],
                },
              });
              if (mode === 'saved')
                saved = await app.electronAPI!.notebook.execute({
                  documentId: saved.documentId,
                  expectedRevision: saved.revision,
                  operation: { kind: 'save' },
                });
            }
            app.__notebookDeliveryResult = saved;
            const emit = (event: Record<string, unknown>) =>
              listeners.forEach((listener) =>
                listener({
                  sessionId: request.sessionId,
                  provider: 'codex-sdk',
                  type: 'trace',
                  event: {
                    transport: 'codex-sdk',
                    receivedAt: new Date().toISOString(),
                    versions: { sdkVersion: 'test', cliVersion: 'test' },
                    ...event,
                  },
                })
              );
            emit({
              sequence: 0,
              providerEventType: 'item.completed',
              providerItemType: 'mcp_tool_call',
              providerItemId: 'save-notebook',
              raw: {},
              display: {
                kind: 'tool',
                title: 'Using DNAForge tool',
                status: 'completed',
                text: 'notebook_document',
              },
              toolCalls: [
                {
                  id: 'save-notebook',
                  name: 'notebook_document',
                  mcpServer: 'dnaforge',
                  status: 'completed',
                  input: { pageId: saved.documentId, operation: { kind: 'save' } },
                  output: { structuredContent: { ok: true, result: saved } },
                },
              ],
            });
            const answer = 'I saved the notebook.';
            emit({
              sequence: 1,
              providerEventType: 'item.completed',
              providerItemType: 'message',
              providerItemId: 'answer',
              raw: { item: { text: answer } },
              display: { kind: 'assistant_text', title: 'Assistant', text: answer },
            });
            return done(answer);
          },
          async cancel(sessionId: string) {
            return { ok: true, cancelled: false, state: 'not_found', sessionId };
          },
          async get() {
            return null;
          },
        };
        const detection = {
          codex: {
            cli: 'installed',
            path: '/usr/local/bin/codex',
            auth: 'authenticated',
            defaultModel: 'gpt-5-codex',
            authMode: 'chatgpt',
            authFilePresent: true,
          },
          claudeCode: {
            cli: 'missing',
            path: null,
            auth: 'unauthenticated',
            defaultModel: null,
            keychainEntryPresent: null,
            credentialsFilePresent: null,
          },
        };
        app.__aiSettingsStore.setState({
          assistantRoute: { kind: 'cli', transport: 'codex-sdk', permissionMode: 'app-supervised' },
          agentTransport: 'codex-sdk',
          isConfigured: true,
          agentDetection: detection,
          agentDetectError: null,
          refreshAgentDetection: async () => detection,
          cliModelSettings: { 'codex-sdk': { model: 'gpt-5-codex', reasoningEffort: 'high' } },
        });
        /* eslint-enable @typescript-eslint/no-explicit-any */
      },
      { workspaceRoot: workspace.dir, mode }
    );
    await page.getByTestId('ai-tools-button').click();
    await page.getByTestId('ai-input').fill('Record the expression planning in a notebook.');
    await page.getByTestId('chat-send-button').click();
    const answer = page.getByTestId('assistant-message').last();
    const chip = answer.locator('[data-testid^="ref-chip-"]');
    if (mode !== 'saved') {
      await expect(answer).toContainText(
        /No saved artifact could be verified|Saved artifact links could not be verified/
      );
      await expect(chip).toHaveCount(0);
    } else {
      await expect(chip).toHaveCount(1);
      await expect(chip).toContainText('Expression planning');
      const saved = await page.evaluate(
        () =>
          (window as unknown as { __notebookDeliveryResult: { documentId: string; path: string } })
            .__notebookDeliveryResult
      );
      expect(existsSync(join(saved.path, '.forge', 'notebook.json'))).toBe(true);
      await chip.click();
      const editor = page
        .getByTestId(`tab-content-container-${saved.documentId}`)
        .locator('.ProseMirror[contenteditable="true"]');
      await expect(editor).toContainText(
        'Retain the complete source sequence and native membrane anchor.'
      );
      await page
        .locator('[role="tab"][data-tab-type="page"][data-tab-label="Expression planning"]')
        .getByRole('button', { name: 'Close Expression planning', exact: true })
        .click();
      await chip.click();
      await expect(editor).toContainText(
        'Retain the complete source sequence and native membrane anchor.'
      );
      await page.reload();
      const restored = page
        .getByTestId('assistant-message')
        .last()
        .locator('[data-testid^="ref-chip-"]');
      await expect(restored).toHaveCount(1);
      await restored.click();
      await expect(editor).toContainText(
        'Retain the complete source sequence and native membrane anchor.'
      );
      await test.info().attach('native-notebook-delivery', {
        body: JSON.stringify(saved),
        contentType: 'application/json',
      });
    }
    expect(errors).toEqual([]);
  });
}
