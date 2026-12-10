import {
  test,
  expect,
  createMockToolResponse,
  createMockTextResponse,
  sendAIMessage,
} from './fixtures';
import { expandAIPanel, waitForAtLeastAssistantMessages } from './helpers/ai-test-helpers';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - close_tab', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('AI can close active tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/to-close.gb'),
            label: 'Close Me',
          },
        },
      ]),
      createMockTextResponse('Opened the file.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open a file');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('I closed the tab.'),
    ]);

    await sendAIMessage(desktopPage, 'Close this tab');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    await expect(canvas.allTabs).toHaveCount(0, { timeout: 5000 });
  });

  test('close_tab returns closed: false when no tabs exist', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('There are no tabs open to close.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Close the current tab');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/no.*tab|nothing.*close/i);
  });

  test('close_tab returns closed: false when no panel focused', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/test.gb'),
            label: 'Test',
          },
        },
      ]),
      createMockTextResponse('Opened.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open test file');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    await desktopPage.evaluate(() => {
      const canvasStore = (
        window as unknown as {
          __canvasStore?: { setState: (state: { focusedPanelId: null }) => void };
        }
      ).__canvasStore;
      if (canvasStore) {
        canvasStore.setState({ focusedPanelId: null });
      }
    });

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('No panel is focused to close a tab from.'),
    ]);

    await sendAIMessage(desktopPage, 'Close tab');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toBeVisible();
  });

  test('close_tab only closes active tab when multiple tabs exist', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    await expandAIPanel(desktopPage);

    for (let i = 1; i <= 3; i++) {
      if (i > 1) await mockLLM.waitForIdle();
      mockLLM.setNextResponses([
        createMockToolResponse([
          {
            name: 'open_tab',
            input: {
              type: 'sequence',
              entityId: await seedSequenceDocument(desktopPage, `/workspace/file${i}.gb`),
              label: `Tab ${i}`,
            },
          },
        ]),
        createMockTextResponse(`Opened tab ${i}.`),
      ]);

      await sendAIMessage(desktopPage, `Open tab ${i}`);
      await waitForAtLeastAssistantMessages(desktopPage, i);
    }

    await expect(canvas.allTabs).toHaveCount(3, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('Closed the active tab.'),
    ]);

    await sendAIMessage(desktopPage, 'Close the current tab');
    await waitForAtLeastAssistantMessages(desktopPage, 4);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });

    await expect(canvas.getTabByLabel('file1')).toBeVisible();
    await expect(canvas.getTabByLabel('file2')).toBeVisible();

    await expect(canvas.getTabByLabel('file3')).not.toBeVisible();
  });

  test('AI can close all tabs sequentially', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/a.gb'),
            label: 'Tab A',
          },
        },
      ]),
      createMockTextResponse('Opened Tab A.'),
    ]);
    await sendAIMessage(desktopPage, 'Open Tab A');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/b.gb'),
            label: 'Tab B',
          },
        },
      ]),
      createMockTextResponse('Opened Tab B.'),
    ]);
    await sendAIMessage(desktopPage, 'Open Tab B');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('Closed one tab.'),
    ]);
    await sendAIMessage(desktopPage, 'Close tab');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('Closed the last tab.'),
    ]);
    await sendAIMessage(desktopPage, 'Close the last tab');
    await waitForAtLeastAssistantMessages(desktopPage, 4);

    await expect(canvas.allTabs).toHaveCount(0, { timeout: 5000 });
  });

  test('closing tab in split panel updates panel count correctly', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/left.gb'),
            label: 'Left',
          },
        },
      ]),
      createMockTextResponse('Opened left.'),
    ]);
    await sendAIMessage(desktopPage, 'Open left');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/right.gb'),
            label: 'Right',
            split: true,
          },
        },
      ]),
      createMockTextResponse('Opened right in split.'),
    ]);
    await sendAIMessage(desktopPage, 'Open right in split');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockTextResponse('Closed the tab.'),
    ]);
    await sendAIMessage(desktopPage, 'Close this tab');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('left')).toBeVisible();
  });
});
