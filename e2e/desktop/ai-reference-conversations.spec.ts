import { sendReferenceTurn } from './helpers/reference-tool-turn';
import {
  test,
  expect,
  createMockTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  getReferencesFromDB,
  assertSequenceTabLoaded,
  API_TIMEOUT,
} from './fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('Layer 4: Multi-Turn Conversations', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('references from multiple turns all render and load content on click', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const documentA = await seedSequenceDocument(
      desktopPage,
      '/mock/test/workspace/plasmids/pUC19.gb'
    );
    const documentB = await seedSequenceDocument(
      desktopPage,
      '/mock/test/workspace/plasmids/pUC19-copy.gb'
    );

    await sendReferenceTurn(desktopPage, mockLLM, {
      prompt: 'Create a reference to pUC19',
      reply: 'Creating pUC19 reference...',
      reference: {
        entityType: 'sequence',
        displayLabel: 'pUC19',
        documentId: documentA,
      },
    });

    const refs1 = await getReferencesFromDB(desktopPage);
    const refA = refs1.find((r) => r.locator === documentA);
    expect(refA).toBeTruthy();
    const uuidA = refA!.id;

    await sendReferenceTurn(desktopPage, mockLLM, {
      prompt: 'Now reference the pUC19 copy and show me the original again',
      reply: 'Creating a reference to the pUC19 copy...',
      reference: {
        entityType: 'sequence',
        displayLabel: 'pUC19 copy',
        documentId: documentB,
      },
    });

    const refs2 = await getReferencesFromDB(desktopPage);
    const refB = refs2.find((r) => r.locator === documentB);
    expect(refB).toBeTruthy();
    const uuidB = refB!.id;

    mockLLM.setNextResponses([
      createMockTextResponse(
        `Here are both: [pUC19](dnaforge-chat://reference/${uuidA}) and [pUC19 copy](dnaforge-chat://reference/${uuidB}).`
      ),
    ]);

    await sendAIMessage(desktopPage, 'Show me both references');
    await mockLLM.waitForIdle();
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    const reply = desktopPage.getByTestId('assistant-message').filter({
      has: desktopPage.getByText(/^Here are both:/u),
    });
    const chipA = reply.getByRole('link', {
      name: 'pUC19, Sequence',
      exact: true,
    });
    const chipB = reply.getByRole('link', {
      name: 'pUC19-copy, Sequence',
      exact: true,
    });
    const readOpenDocumentIds = () =>
      desktopPage.evaluate(() =>
        Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .filter((tab) => tab.type === 'sequence')
          .map((tab) => tab.entityId)
      );
    await expect(chipA).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chipB).toBeVisible({ timeout: API_TIMEOUT });

    await chipA.click();
    await expect(canvas.allTabs).toHaveCount(1);
    await assertSequenceTabLoaded(desktopPage);
    expect(await readOpenDocumentIds()).toEqual([documentA]);

    await expect(reply).toBeVisible();
    await chipB.click();
    await expect(canvas.allTabs).toHaveCount(2);
    const openDocumentIds = await readOpenDocumentIds();
    expect(openDocumentIds).toEqual(expect.arrayContaining([documentA, documentB]));
    await assertSequenceTabLoaded(desktopPage);
    const retainedReferences = await getReferencesFromDB(desktopPage);
    expect(retainedReferences.find((reference) => reference.id === uuidA)?.locator).toBe(documentA);
    expect(retainedReferences.find((reference) => reference.id === uuidB)?.locator).toBe(documentB);
  });
});
