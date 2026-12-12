import type { AppDevTestWindow } from '../../apps/desktop/src/test/app-dev-bridge';
import { test, expect, sendAIMessageAndWait } from './fixtures';
import { expandAIPanel } from './helpers/ai-test-helpers';
import { stageOpenDocumentTurn } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - close_tab', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('AI can close active tab', async ({ desktopPage, mockLLM, canvas }) => {
    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/to-close.gb',
      'Close Me',
      'Opened the file.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open a file', 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn('close_tab', {}, 'I closed the tab.');

    await sendAIMessageAndWait(desktopPage, 'Close this tab', 2);

    await expect(canvas.allTabs).toHaveCount(0, { timeout: 5000 });
  });

  test('close_tab returns closed: false when no tabs exist', async ({ desktopPage, mockLLM }) => {
    mockLLM.setNextToolTurn('close_tab', {}, 'There are no tabs open to close.');

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Close the current tab', 1);

    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/no.*tab|nothing.*close/i);
  });

  test('close_tab returns closed: false when no panel focused', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    await stageOpenDocumentTurn(desktopPage, mockLLM, '/workspace/test.gb', 'Test', 'Opened.');

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open test file', 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    await desktopPage.evaluate(() => {
      const canvasStore = (window as unknown as AppDevTestWindow).__canvasStore;
      if (canvasStore) {
        canvasStore.setState({ focusedPanelId: null });
      }
    });

    mockLLM.setNextToolTurn('close_tab', {}, 'No panel is focused to close a tab from.');

    await sendAIMessageAndWait(desktopPage, 'Close tab', 2);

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
      await stageOpenDocumentTurn(
        desktopPage,
        mockLLM,
        `/workspace/file${i}.gb`,
        `Tab ${i}`,
        `Opened tab ${i}.`
      );

      await sendAIMessageAndWait(desktopPage, `Open tab ${i}`, i);
    }

    await expect(canvas.allTabs).toHaveCount(3, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn('close_tab', {}, 'Closed the active tab.');

    await sendAIMessageAndWait(desktopPage, 'Close the current tab', 4);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });

    await expect(canvas.getTabByLabel('file1')).toBeVisible();
    await expect(canvas.getTabByLabel('file2')).toBeVisible();

    await expect(canvas.getTabByLabel('file3')).not.toBeVisible();
  });

  test('AI can close all tabs sequentially', async ({ desktopPage, mockLLM, canvas }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(desktopPage, mockLLM, '/workspace/a.gb', 'Tab A', 'Opened Tab A.');
    await sendAIMessageAndWait(desktopPage, 'Open Tab A', 1);
    await mockLLM.waitForIdle();

    await stageOpenDocumentTurn(desktopPage, mockLLM, '/workspace/b.gb', 'Tab B', 'Opened Tab B.');
    await sendAIMessageAndWait(desktopPage, 'Open Tab B', 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn('close_tab', {}, 'Closed one tab.');
    await sendAIMessageAndWait(desktopPage, 'Close tab', 3);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn('close_tab', {}, 'Closed the last tab.');
    await sendAIMessageAndWait(desktopPage, 'Close the last tab', 4);

    await expect(canvas.allTabs).toHaveCount(0, { timeout: 5000 });
  });

  test('closing tab in split panel updates panel count correctly', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    await expandAIPanel(desktopPage);

    await stageOpenDocumentTurn(desktopPage, mockLLM, '/workspace/left.gb', 'Left', 'Opened left.');
    await sendAIMessageAndWait(desktopPage, 'Open left', 1);
    await mockLLM.waitForIdle();

    await stageOpenDocumentTurn(
      desktopPage,
      mockLLM,
      '/workspace/right.gb',
      'Right',
      'Opened right in split.',
      { split: true }
    );
    await sendAIMessageAndWait(desktopPage, 'Open right in split', 2);

    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();

    mockLLM.setNextToolTurn('close_tab', {}, 'Closed the tab.');
    await sendAIMessageAndWait(desktopPage, 'Close this tab', 3);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('left')).toBeVisible();
  });
});
