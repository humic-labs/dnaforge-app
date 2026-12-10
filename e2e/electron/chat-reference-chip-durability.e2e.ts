// @electron-lane linux
import { test, expect, type ElectronTestFixtures } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

type ElectronPage = ElectronTestFixtures['page'];

async function openPersistedChat(page: ElectronPage): Promise<string> {
  return page.evaluate(async () => {
    const app = window as unknown as {
      __chatStore: {
        getState: () => { newConversation: (workspacePath: string | null) => Promise<string> };
      };
      __workspaceStore: {
        getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
      };
      __test: { getCanvasStore: () => { openChatTab: (conversationId: string) => unknown } };
    };
    const workspacePath =
      app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
    const conversationId = await app.__chatStore.getState().newConversation(workspacePath);
    app.__test.getCanvasStore().openChatTab(conversationId);
    return conversationId;
  });
}

async function waitForTurnToSettle(page: ElectronPage, conversationId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const state = (
            window as unknown as {
              __chatStore: {
                getState: () => {
                  _convStates: Map<string, { isLoading: boolean; isStreaming: boolean }>;
                };
              };
            }
          ).__chatStore
            .getState()
            ._convStates.get(id);
          return state ? state.isLoading || state.isStreaming : true;
        }, conversationId),
      { timeout: 30_000 }
    )
    .toBe(false);
}

async function openHistory(page: ElectronPage): Promise<void> {
  const panel = page.getByTestId('ai-history-panel');
  if (await panel.isVisible()) return;
  await page.getByTestId('ai-history-button').click({ force: true });
  await expect(panel).toBeVisible();
}

async function switchConversation(
  page: ElectronPage,
  conversationId: string,
  title: string
): Promise<void> {
  await openHistory(page);
  const conversation = page.getByTestId('conversation-item').filter({ hasText: title }).first();
  await expect(conversation).toBeVisible();
  await conversation.click({ force: true });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __chatStore: { getState: () => { currentConversationId: string | null } };
            }
          ).__chatStore.getState().currentConversationId
      )
    )
    .toBe(conversationId);
}

test.describe('reference chip durability (Electron)', () => {
  test('created reference survives 20 conversation switch cycles and opens its real file', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const opened = await page.evaluate(
      (sourcePath) => window.__test!.openFileAndGetDocument(sourcePath),
      workspace.gbFile
    );
    if (!opened?.documentId) throw new Error('pUC19 document identity is unavailable');

    const conversationA = await openPersistedChat(page);
    await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 20_000 });

    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [
          {
            name: 'create_reference',
            input: {
              entityType: 'sequence',
              displayLabel: 'pUC19 durable reference',
              documentId: opened.documentId,
            },
          },
        ],
        'Creating the durable pUC19 reference.'
      ),
      createTextSSE('The pUC19 reference is ready.'),
      createTextSSE('I retained the attached pUC19 reference.'),
    ]);

    await sendWhenReady(page, 'Create a durable clickable reference to pUC19.');
    await approveExpectedToolMutations(page, ['create_reference']);
    await expect(
      page.locator(
        '[data-testid="tool-result"][data-tool-name="create_reference"][data-tool-status="completed"]'
      )
    ).toBeVisible({ timeout: 30_000 });
    await waitForTurnToSettle(page, conversationA);

    await expect
      .poll(
        () =>
          page.evaluate(async (conversationId) => {
            const rows = (await (
              window as unknown as {
                electronAPI: {
                  db: {
                    select: (
                      sql: string,
                      params: unknown[]
                    ) => Promise<Array<{ referenceId: string }>>;
                  };
                };
              }
            ).electronAPI.db.select(
              `SELECT mr.reference_id AS referenceId
                 FROM message_references mr
                 JOIN messages m ON m.id = mr.message_id
                WHERE m.conversation_id = ? AND m.tool_name = 'create_reference'
                ORDER BY m.created_at DESC
                LIMIT 1`,
              [conversationId]
            )) as Array<{ referenceId: string }>;
            return rows[0]?.referenceId ?? null;
          }, conversationA),
        { timeout: 20_000 }
      )
      .not.toBeNull();

    const durableReferenceId = await page.evaluate(async (conversationId) => {
      const rows = await (
        window as unknown as {
          electronAPI: {
            db: {
              select: (sql: string, params: unknown[]) => Promise<Array<{ referenceId: string }>>;
            };
          };
        }
      ).electronAPI.db.select(
        `SELECT mr.reference_id AS referenceId
           FROM message_references mr
           JOIN messages m ON m.id = mr.message_id
          WHERE m.conversation_id = ? AND m.tool_name = 'create_reference'
          ORDER BY m.created_at DESC
          LIMIT 1`,
        [conversationId]
      );
      return rows[0].referenceId;
    }, conversationA);
    expect(durableReferenceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );

    await page.evaluate(
      async ({ conversationId, refId }) => {
        const app = window as unknown as {
          __test: {
            getEntityReferenceForTest: (id: string) => Promise<Record<string, unknown> | null>;
          };
          __chatStore: {
            getState: () => {
              setPendingDraft: (draft: {
                text: string;
                references: Array<Record<string, unknown>>;
                conversationId: string;
              }) => void;
            };
          };
        };
        const reference = await app.__test.getEntityReferenceForTest(refId);
        if (!reference) throw new Error(`created reference ${refId} was not readable`);
        app.__chatStore.getState().setPendingDraft({
          text: 'Keep this pUC19 reference attached across conversation switches.',
          references: [reference],
          conversationId,
        });
      },
      { conversationId: conversationA, refId: durableReferenceId }
    );

    const composerChip = page
      .getByTestId('chat-composer')
      .getByTestId(`ref-chip-${durableReferenceId}`);
    await expect(composerChip).toBeVisible();
    await sendWhenReady(page, 'Keep this pUC19 reference attached across conversation switches.');
    await waitForTurnToSettle(page, conversationA);

    const durableUserMessage = page
      .getByTestId('user-message')
      .filter({ hasText: 'Keep this pUC19 reference attached across conversation switches.' });
    await expect(durableUserMessage.getByTestId(`ref-chip-${durableReferenceId}`)).toBeVisible();

    const persistedUserJoin = await page.evaluate(
      async ({ conversationId, refId }) => {
        return (
          window as unknown as {
            electronAPI: {
              db: {
                select: (
                  sql: string,
                  params: unknown[]
                ) => Promise<Array<{ referenceId: string; content: string }>>;
              };
            };
          }
        ).electronAPI.db.select(
          `SELECT mr.reference_id AS referenceId, m.content
             FROM message_references mr
             JOIN messages m ON m.id = mr.message_id
            WHERE m.conversation_id = ?
              AND m.role = 'user'
              AND mr.reference_id = ?`,
          [conversationId, refId]
        );
      },
      { conversationId: conversationA, refId: durableReferenceId }
    );
    expect(persistedUserJoin).toEqual([
      {
        referenceId: durableReferenceId,
        content: 'Keep this pUC19 reference attached across conversation switches.',
      },
    ]);

    await openHistory(page);
    await page.getByTestId('ai-new-conversation-button').click();
    const conversationB = await page.evaluate(
      () =>
        (
          window as unknown as {
            __chatStore: { getState: () => { currentConversationId: string | null } };
          }
        ).__chatStore.getState().currentConversationId
    );
    expect(conversationB).toBeTruthy();
    expect(conversationB).not.toBe(conversationA);
    if (!conversationB) throw new Error('new-conversation gesture did not produce an id');

    const conversationNames = await page.evaluate(
      ({ a, b }) => {
        const conversations = (
          window as unknown as {
            __chatStore: {
              getState: () => { conversations: Array<{ id: string; title: string }> };
            };
          }
        ).__chatStore.getState().conversations;
        return {
          a: conversations.find((conversation) => conversation.id === a)?.title ?? '',
          b: conversations.find((conversation) => conversation.id === b)?.title ?? '',
        };
      },
      { a: conversationA, b: conversationB }
    );
    expect(conversationNames.a).not.toBe('');
    expect(conversationNames.b).not.toBe('');

    for (let iteration = 1; iteration <= 20; iteration += 1) {
      await switchConversation(page, conversationA, conversationNames.a);
      await expect(
        page
          .getByTestId('user-message')
          .filter({
            hasText: 'Keep this pUC19 reference attached across conversation switches.',
          })
          .getByTestId(`ref-chip-${durableReferenceId}`)
      ).toBeVisible({ timeout: 10_000 });
      // eslint-disable-next-line no-console
      console.info(`[E2E-1692 repeat] ${iteration}/20 chip-present`);

      await switchConversation(page, conversationB, conversationNames.b);
      await expect(page.getByText('What can I help with?')).toBeVisible();
    }

    await switchConversation(page, conversationA, conversationNames.a);
    const finalChip = page
      .getByTestId('user-message')
      .filter({ hasText: 'Keep this pUC19 reference attached across conversation switches.' })
      .getByTestId(`ref-chip-${durableReferenceId}`);
    await finalChip.click();

    await expect
      .poll(
        () =>
          page.evaluate((documentId) => {
            const canvas = (
              window as unknown as {
                __test: {
                  getCanvasStore: () => {
                    panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                  };
                };
              }
            ).__test.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, opened.documentId),
        { timeout: 20_000 }
      )
      .toBe(true);
  });
});
