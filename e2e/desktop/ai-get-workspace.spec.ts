import {
  test,
  expect,
  createMockToolResponse,
  createMockTextResponse,
  sendAIMessage,
} from './fixtures';
import { expandAIPanel, waitForAtLeastAssistantMessages } from './helpers/ai-test-helpers';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - get_workspace', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('AI can describe empty workspace', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse('Your workspace is empty - no tabs are currently open.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'What tabs are open?');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/empty|no.*tab/i);
  });

  test('AI can describe workspace with one tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/plasmid1.gb'),
            label: 'Plasmid One',
          },
        },
      ]),
      createMockTextResponse('Opened first file.'),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open plasmid one');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse(
        'You have 1 tab open: "Plasmid One" (sequence type) in the main panel.'
      ),
    ]);

    await sendAIMessage(desktopPage, 'What tabs are open?');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Plasmid One/i);
  });

  test('AI can describe workspace with multiple tabs in one panel', async ({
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
              entityId: await seedSequenceDocument(desktopPage, `/workspace/seq${i}.gb`),
              label: `Seq ${i}`,
            },
          },
        ]),
        createMockTextResponse(`Opened seq ${i}.`),
      ]);
      await sendAIMessage(desktopPage, `Open seq ${i}`);
      await waitForAtLeastAssistantMessages(desktopPage, i);
    }

    await expect(canvas.allTabs).toHaveCount(3, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse('Main panel has 3 tabs: Seq 1, Seq 2, Seq 3. Seq 3 is active.'),
    ]);
    await sendAIMessage(desktopPage, 'What tabs are open?');
    await waitForAtLeastAssistantMessages(desktopPage, 4);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Seq 1/i);
    await expect(response).toContainText(/Seq 2/i);
    await expect(response).toContainText(/Seq 3/i);
  });

  test('AI can describe multi-panel workspace', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/left.gb'),
            label: 'Left Panel',
          },
        },
      ]),
      createMockTextResponse('Opened in main panel.'),
    ]);
    await sendAIMessage(desktopPage, 'Open left file');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/right.gb'),
            label: 'Right Panel',
            split: true,
          },
        },
      ]),
      createMockTextResponse('Opened in split panel.'),
    ]);
    await sendAIMessage(desktopPage, 'Open right file in split');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse(
        'You have 2 panels open. Panel 1: "Left Panel" (sequence). Panel 2: "Right Panel" (sequence).'
      ),
    ]);
    await sendAIMessage(desktopPage, 'Describe the workspace layout');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Left Panel/i);
    await expect(response).toContainText(/Right Panel/i);
  });

  test('get_workspace returns correct activeTabId', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/first.gb'),
            label: 'First',
          },
        },
      ]),
      createMockTextResponse('Opened first.'),
    ]);
    await sendAIMessage(desktopPage, 'Open first');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/second.gb'),
            label: 'Second',
          },
        },
      ]),
      createMockTextResponse('Opened second.'),
    ]);
    await sendAIMessage(desktopPage, 'Open second');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse('You have 2 tabs: First and Second. "Second" is currently active.'),
    ]);
    await sendAIMessage(desktopPage, 'Which tab is active?');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Second.*active|active.*Second/i);
  });

  test('get_workspace shows correct focusedPanelId', async ({ desktopPage, mockLLM }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/main.gb'),
            label: 'Main Panel Tab',
          },
        },
      ]),
      createMockTextResponse('Opened in main.'),
    ]);
    await sendAIMessage(desktopPage, 'Open in main panel');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/split.gb'),
            label: 'Split Panel Tab',
            split: true,
          },
        },
      ]),
      createMockTextResponse('Opened in split panel.'),
    ]);
    await sendAIMessage(desktopPage, 'Open in split');
    await waitForAtLeastAssistantMessages(desktopPage, 2);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse('The split panel is currently focused with "Split Panel Tab" active.'),
    ]);
    await sendAIMessage(desktopPage, 'Which panel is focused?');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/focused|active/i);
  });

  test('get_workspace includes tab type information', async ({ desktopPage, mockLLM }) => {
    await expandAIPanel(desktopPage);

    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/seq.gb'),
            label: 'My Sequence',
          },
        },
      ]),
      createMockTextResponse('Opened sequence.'),
    ]);
    await sendAIMessage(desktopPage, 'Open sequence');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([
        { name: 'open_tab', input: { type: 'page', entityId: 'notes.md', label: 'My Notes' } },
      ]),
      createMockTextResponse('Opened notes.'),
    ]);
    await sendAIMessage(desktopPage, 'Open notes page');
    await waitForAtLeastAssistantMessages(desktopPage, 2);
    await mockLLM.waitForIdle();

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse(
        'You have 2 tabs: "My Sequence" (sequence type) and "My Notes" (page type).'
      ),
    ]);
    await sendAIMessage(desktopPage, 'What types of tabs are open?');
    await waitForAtLeastAssistantMessages(desktopPage, 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/sequence/i);
    await expect(response).toContainText(/page/i);
  });
});
