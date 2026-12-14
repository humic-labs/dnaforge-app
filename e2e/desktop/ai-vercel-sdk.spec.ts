import { test, expect, createMockTextResponse, createMockToolResponse } from './fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';
import {
  expandAIPanel,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
} from './helpers/ai-test-helpers';

test.describe('Vercel AI SDK Integration', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('sends message and receives text response', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hello! I am using the Vercel AI SDK.')]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Hello AI');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText('Hello! I am using the Vercel AI SDK.');
  });

  test('AI uses list_files tool', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'list_files', input: { path: '.', recursive: false } }]),
      createMockTextResponse('I found the files in the current directory.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'List files in the current directory');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText('I found the files in the current directory.');
  });

  test('AI opens a tab with open_tab tool', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/test.gb'),
            label: 'Test File',
          },
        },
      ]),
      createMockTextResponse('I opened the test.gb file for you.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open test.gb file');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('test')).toBeVisible();
  });
});
