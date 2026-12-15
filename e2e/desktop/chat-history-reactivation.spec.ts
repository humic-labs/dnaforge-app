import { test, expect } from './scenario-fixtures';
import { withChatHistory } from '../../apps/desktop/src/test/scenarios/chat';
import { withChatTab } from '../../apps/desktop/src/test/scenarios/canvas';
import { encodeAgentActivityMessage } from '../../apps/desktop/src/features/ai/agent-activity-message';
import {
  withStandardWorkspace,
  withSequenceFile,
  PUC19,
  PUC19_GENBANK,
} from './helpers/sequence-fixtures';

test('a historical highlight_range row restores its saved range without an agent turn', async ({
  desktopPage,
  applyScenario,
}) => {
  const conversationId = 'history-reactivation-conversation';
  const documentId = 'fixture:sequence:history-reactivation-puc19';
  await applyScenario(
    withChatHistory(
      withSequenceFile(withChatTab(withStandardWorkspace({}), conversationId), {
        documentId,
        sourcePath: '/workspace/plasmids/pUC19.gb',
        sequence: { ...PUC19, id: documentId },
        fileContent: PUC19_GENBANK,
      }),
      [
        {
          id: 'history-highlight-tool',
          role: 'tool',
          toolName: 'highlight_range',
          toolCallId: 'history-call-1',
          content: JSON.stringify({
            input: { documentId, start: 400, end: 470 },
            output: { ok: true },
            isError: false,
          }),
          createdAt: 1_717_200_000_000,
        },
      ]
    )
  );

  const result = desktopPage.locator(
    '[data-testid="tool-result"][data-tool-name="highlight_range"]'
  );
  if (!(await result.isVisible().catch(() => false))) {
    await desktopPage.getByTestId('agent-trace-group-toggle').click();
  }
  await expect(result).toBeVisible();
  await result.getByTestId('tool-result-reactivate').click();

  await expect
    .poll(() =>
      desktopPage.evaluate((entityId) => {
        const bridges = (
          window as unknown as {
            __test?: {
              sequenceSelection?: Record<
                string,
                { getSelection: () => { kind: string; start?: number; end?: number } }
              >;
            };
          }
        ).__test?.sequenceSelection;
        return bridges?.[entityId]?.getSelection() ?? null;
      }, documentId)
    )
    .toEqual(expect.objectContaining({ kind: 'range', start: 399, end: 469 }));
  await expect(result.getByTestId('tool-result-reactivate')).toHaveText('Shown');
  await expect(desktopPage.locator('[data-testid="ai-error"]')).toHaveCount(0);
});

test('a historical tool request and completion render as one completed process row', async ({
  desktopPage,
  applyScenario,
}) => {
  const conversationId = 'history-tool-lifecycle-conversation';
  const toolCallId = 'history-list-files-call';
  const eventBase = {
    transport: 'claude-agent-sdk' as const,
    receivedAt: '2026-08-20T00:00:00.000Z',
    versions: { sdkVersion: '0.3.150', cliVersion: '2.1.209' },
  };
  await applyScenario(
    withChatHistory(
      {
        ...withChatTab(withStandardWorkspace({}), conversationId),
        chat: { conversationId },
      },
      [
        { id: 'history-user', role: 'user', content: 'List files', createdAt: 1 },
        {
          id: 'history-tool-request',
          role: 'activity',
          content: encodeAgentActivityMessage({
            ...eventBase,
            sequence: 1,
            providerEventType: 'assistant',
            raw: {},
            display: {
              kind: 'tool',
              title: 'Using tool',
              status: 'requested',
              text: 'mcp__dnaforge__list_files',
            },
            toolCalls: [
              {
                id: toolCallId,
                name: 'list_files',
                mcpServer: 'dnaforge',
                status: 'requested',
                input: {},
              },
            ],
          }),
          createdAt: 2,
        },
        {
          id: 'history-tool-completed',
          role: 'activity',
          content: encodeAgentActivityMessage({
            ...eventBase,
            sequence: 2,
            providerEventType: 'user',
            raw: {},
            display: {
              kind: 'tool',
              title: 'Used DNAForge tool',
              status: 'completed',
              text: 'list_files',
            },
            toolCalls: [
              {
                id: toolCallId,
                name: 'list_files',
                mcpServer: 'dnaforge',
                status: 'completed',
                output: { ok: true },
              },
            ],
          }),
          createdAt: 3,
        },
        { id: 'history-answer', role: 'assistant', content: 'Done', createdAt: 4 },
      ]
    )
  );

  const toggle = desktopPage.getByTestId('agent-trace-group-toggle');
  await expect(toggle).toContainText('1 step');
  await toggle.click();

  const rows = desktopPage.getByTestId('agent-trace-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('data-agent-trace-tool-call-id', toolCallId);
  await expect(rows).toContainText('List files');
  await expect(rows).toContainText('Completed');
  await expect(rows).not.toContainText('requested');
});
