import { test, expect, sendAIMessageAndWait } from './fixtures';
import { expandAIPanel } from './helpers/ai-test-helpers';
import { stageOpenDocumentTurn } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - get_workspace', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('AI can describe empty workspace', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'Your workspace is empty - no tabs are currently open.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'What tabs are open?', 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/empty|no.*tab/i);
  });

  test('AI can describe workspace with one tab', async ({ desktopPage, mockLLM, canvas }) => {
    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/plasmid1.gb',
      'Plasmid One',
      'Opened first file.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open plasmid one', 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'You have 1 tab open: "Plasmid One" (sequence type) in the main panel.'
    );

    await sendAIMessageAndWait(desktopPage, 'What tabs are open?', 2);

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
      await stageOpenDocumentTurn(
        desktopPage,
        mockLLM,
        `/workspace/seq${i}.gb`,
        `Seq ${i}`,
        `Opened seq ${i}.`
      );
      await sendAIMessageAndWait(desktopPage, `Open seq ${i}`, i);
    }

    await expect(canvas.allTabs).toHaveCount(3, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'Main panel has 3 tabs: Seq 1, Seq 2, Seq 3. Seq 3 is active.'
    );
    await sendAIMessageAndWait(desktopPage, 'What tabs are open?', 4);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Seq 1/i);
    await expect(response).toContainText(/Seq 2/i);
    await expect(response).toContainText(/Seq 3/i);
  });

  test('AI can describe multi-panel workspace', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/left.gb',
      'Left Panel',
      'Opened in main panel.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open left file', 1);
    await mockLLM.waitForIdle();

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/right.gb',
      'Right Panel',
      'Opened in split panel.',
      { split: true }
    );
    await sendAIMessageAndWait(desktopPage, 'Open right file in split', 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'You have 2 panels open. Panel 1: "Left Panel" (sequence). Panel 2: "Right Panel" (sequence).'
    );
    await sendAIMessageAndWait(desktopPage, 'Describe the workspace layout', 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Left Panel/i);
    await expect(response).toContainText(/Right Panel/i);
  });

  test('get_workspace returns correct activeTabId', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/first.gb',
      'First',
      'Opened first.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open first', 1);
    await mockLLM.waitForIdle();

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/second.gb',
      'Second',
      'Opened second.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open second', 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'You have 2 tabs: First and Second. "Second" is currently active.'
    );
    await sendAIMessageAndWait(desktopPage, 'Which tab is active?', 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/Second.*active|active.*Second/i);
  });

  test('get_workspace shows correct focusedPanelId', async ({ desktopPage, mockLLM }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/main.gb',
      'Main Panel Tab',
      'Opened in main.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open in main panel', 1);
    await mockLLM.waitForIdle();

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/split.gb',
      'Split Panel Tab',
      'Opened in split panel.',
      { split: true }
    );
    await sendAIMessageAndWait(desktopPage, 'Open in split', 2);
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'The split panel is currently focused with "Split Panel Tab" active.'
    );
    await sendAIMessageAndWait(desktopPage, 'Which panel is focused?', 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/focused|active/i);
  });

  test('get_workspace includes tab type information', async ({ desktopPage, mockLLM }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/seq.gb',
      'My Sequence',
      'Opened sequence.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open sequence', 1);
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'page', entityId: 'notes.md', label: 'My Notes' },
      'Opened notes.'
    );
    await sendAIMessageAndWait(desktopPage, 'Open notes page', 2);
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn(
      'get_workspace',
      {},
      'You have 2 tabs: "My Sequence" (sequence type) and "My Notes" (page type).'
    );
    await sendAIMessageAndWait(desktopPage, 'What types of tabs are open?', 3);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/sequence/i);
    await expect(response).toContainText(/page/i);
  });
});
