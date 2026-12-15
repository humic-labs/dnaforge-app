// @electron-lane linux
import { basename } from 'path';
import { test, expect, type ElectronTestFixtures } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

type ElectronPage = ElectronTestFixtures['page'];

async function openChat(page: ElectronPage): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __test?: { openChatTab?: () => void } }).__test?.openChatTab?.();
  });
}

test.describe('completed-turn chat rendering (Electron)', () => {
  test('the completed tool process stays collapsed ABOVE the final assistant text', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    await openChat(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'list_files', input: { path: '.' } }]),
      createTextSSE('Your workspace holds a single GenBank plasmid file.'),
    ]);

    await sendWhenReady(
      page,
      'List the files in my workspace using the list_files tool, then summarize what you found in one sentence.'
    );

    const assistantEl = page.locator('[data-testid="assistant-message"]').last();
    await expect(assistantEl).toContainText(/single GenBank plasmid file/i, { timeout: 60_000 });

    const processToggle = page.getByTestId('agent-trace-group-toggle').first();
    await expect(processToggle).toBeVisible({ timeout: 30_000 });
    await expect(processToggle).toContainText('Show process');
    await expect(processToggle).toHaveAttribute('aria-expanded', 'false');

    await processToggle.click();
    await expect(processToggle).toHaveAttribute('aria-expanded', 'true');

    const toolResultEl = page
      .locator('[data-testid="tool-result"][data-tool-name="list_files"]')
      .first();
    await expect(toolResultEl).toBeVisible({ timeout: 30_000 });
    await expect(toolResultEl).toHaveAttribute('data-tool-status', 'completed');

    const assistantBox = await assistantEl.boundingBox();
    const toolBox = await toolResultEl.boundingBox();
    expect(assistantBox, 'assistant message has no layout box').not.toBeNull();
    expect(toolBox, 'tool result has no layout box').not.toBeNull();
    expect(toolBox!.y).toBeLessThan(assistantBox!.y);

    const toolSummary = page.getByTestId('tool-result-summary').first();
    await expect(toolSummary).toBeVisible();
    await expect(toolSummary).not.toContainText('Listed 0 items');

    const assistantText = (await assistantEl.textContent()) ?? '';
    expect(assistantText.trim().length).toBeGreaterThan(10);
  });

  test('a created reference renders as a RESOLVED chip in the completed turn', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);

    const fileName = basename(workspace.gbFile);
    const opened = await page.evaluate(
      (sourcePath) => window.__test!.openFileAndGetDocument(sourcePath),
      workspace.gbFile
    );
    if (!opened?.documentId) throw new Error(`pUC19 document identity is unavailable`);

    await openChat(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'sequence',
            displayLabel: fileName,
            documentId: opened.documentId,
          },
        },
      ]),
    ]);

    await sendWhenReady(page, `Create a clickable reference to ${fileName} and mention it.`);
    await approveExpectedToolMutations(page, ['create_reference']);

    await expect(page.locator('[data-testid="assistant-message"]').last()).toContainText(
      'Created the requested clickable reference.',
      { timeout: 60_000 }
    );

    await expect(
      page.locator(
        '[data-testid="tool-result"][data-tool-name="create_reference"][data-tool-status="completed"]'
      )
    ).toBeVisible({ timeout: 30_000 });

    const referenceId = await page.evaluate(async () => {
      const rows = (await (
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
          WHERE m.tool_name = 'create_reference'
          ORDER BY m.created_at DESC
          LIMIT 1`,
        []
      )) as Array<{ referenceId: string }>;
      return rows[0]?.referenceId ?? null;
    });
    expect(referenceId, 'create_reference persisted no message_references row').not.toBeNull();
    if (!referenceId) throw new Error('create_reference persisted no message_references row');

    await expect(page.getByTestId(`ref-chip-${referenceId}`)).toBeVisible({ timeout: 30_000 });

    await expect(page.getByTestId(`ref-chip-unavailable-${referenceId}`)).toHaveCount(0);
    await expect(page.getByTestId(`ref-chip-loading-${referenceId}`)).toHaveCount(0);

    const reference = await page.evaluate(
      (id) =>
        (
          window as unknown as {
            __test: {
              getEntityReferenceForTest: (
                refId: string
              ) => Promise<{ status?: string; locator?: string } | null>;
            };
          }
        ).__test.getEntityReferenceForTest(id),
      referenceId
    );
    expect(reference).not.toBeNull();
    expect(reference?.status).not.toBe('unresolved');
    expect(reference?.locator).toBe(opened.documentId);
  });
});
