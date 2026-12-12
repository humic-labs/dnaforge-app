import { test, expect, expandAIPanel, FAST_TIMEOUT, NORMAL_TIMEOUT } from './fixtures';
import { bounds, expectClose, expectSplitHistoryLayout } from './helpers/chat-history-layout';

test.describe('History Sidebar', () => {
  test('sidebar is hidden by default on new chat', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const historySidebar = desktopPage.getByTestId('ai-history-panel');
    await expect(desktopPage.getByTestId('ai-conversations-sidebar')).toBeVisible({
      timeout: FAST_TIMEOUT,
    });
    await expect(historySidebar).not.toBeVisible({ timeout: FAST_TIMEOUT });

    const historyButton = desktopPage.locator('[data-testid="ai-history-button"]');
    await expect(historyButton).toBeVisible({ timeout: FAST_TIMEOUT });
  });

  test('clicking history button opens sidebar', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);

    await expect(desktopPage.locator('text=What can I help with?')).toBeVisible({
      timeout: NORMAL_TIMEOUT,
    });

    const historyButton = desktopPage.locator('[data-testid="ai-history-button"]');

    await historyButton.click();
    await expect(desktopPage.locator('[data-testid="ai-history-panel"]')).toBeVisible({
      timeout: FAST_TIMEOUT,
    });
  });

  test('pinned history uses spare gutter before minimally moving or shrinking chat content', async ({
    desktopPage,
  }) => {
    const readBox = (id: string) => bounds(desktopPage.getByTestId(id));

    await desktopPage.setViewportSize({ width: 1920, height: 720 });
    await expandAIPanel(desktopPage);

    const wideNaturalComposer = await readBox('chat-composer');
    await desktopPage.getByTestId('ai-history-button').hover();
    const panel = desktopPage.getByTestId('ai-history-panel');
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const floatingPanel = await readBox('ai-history-panel');
    const wideHoveredComposer = await readBox('chat-composer');
    expectClose(wideHoveredComposer.x, wideNaturalComposer.x);
    expectClose(wideHoveredComposer.width, wideNaturalComposer.width);
    expectClose(floatingPanel.width, 320);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    const widePinnedPanel = await readBox('ai-history-panel');
    const widePinnedComposer = await readBox('chat-composer');
    expectClose(widePinnedPanel.x, floatingPanel.x);
    expectClose(widePinnedPanel.width, 320);
    expectClose(widePinnedComposer.x, wideNaturalComposer.x);
    expectClose(widePinnedComposer.width, wideNaturalComposer.width);
    expect(wideNaturalComposer.x).toBeGreaterThanOrEqual(widePinnedPanel.right + 16);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(panel).not.toBeVisible();
    await desktopPage.mouse.move(1000, 700);
    const wideRestoredComposer = await readBox('chat-composer');
    expectClose(wideRestoredComposer.x, wideNaturalComposer.x);
    expectClose(wideRestoredComposer.width, wideNaturalComposer.width);

    for (const viewportWidth of [1600, 1200, 800]) {
      await desktopPage.setViewportSize({ width: viewportWidth, height: 720 });
      const chat = desktopPage.locator('[data-chat-drop-zone]');
      const naturalRoot = await bounds(chat);
      const naturalComposer = await readBox('chat-composer');

      await desktopPage.mouse.move(viewportWidth - 20, 700);
      await desktopPage.getByTestId('ai-history-button').hover();
      await expect(panel).toHaveAttribute('data-history-mode', 'floating');
      const floatingPanelAtWidth = await readBox('ai-history-panel');
      const hoveredComposer = await readBox('chat-composer');
      expectClose(hoveredComposer.x, naturalComposer.x);
      expectClose(hoveredComposer.width, naturalComposer.width);

      await desktopPage.getByTestId('ai-history-button').click();
      await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
      const pinnedPanel = await readBox('ai-history-panel');
      const pinnedComposer = await readBox('chat-composer');
      const minimumLeft = pinnedPanel.right + 16;
      const expectedLeft = Math.max(naturalComposer.x, minimumLeft);
      const root = await bounds(chat);
      expectClose(root.width, Math.max(naturalRoot.width, 583));
      const expectedWidth = Math.min(naturalComposer.width, root.right - 16 - expectedLeft);

      expect(naturalComposer.x).toBeLessThan(minimumLeft);
      if (viewportWidth === 1600) {
        expect(root.right - 16 - expectedLeft).toBeGreaterThanOrEqual(naturalComposer.width);
      } else {
        expect(root.right - 16 - expectedLeft).toBeLessThan(naturalComposer.width);
      }

      expectClose(pinnedPanel.width, 320);
      expectClose(pinnedPanel.x, floatingPanelAtWidth.x);
      expectClose(pinnedComposer.x, expectedLeft);
      expectClose(pinnedComposer.width, expectedWidth);
      expectClose(pinnedComposer.x - pinnedPanel.right, 16);
      expect(
        await desktopPage.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
      ).toBeLessThanOrEqual(1);

      await desktopPage.getByTestId('ai-history-button').click();
      await expect(panel).not.toBeVisible();
      await desktopPage.mouse.move(viewportWidth - 20, 700);
      const restoredComposer = await readBox('chat-composer');
      expectClose(restoredComposer.x, naturalComposer.x);
      expectClose(restoredComposer.width, naturalComposer.width);
    }
  });

  test('populated chat transcript and composer share the same collision-aware rail', async ({
    desktopPage,
  }) => {
    const readBox = (id: string) => bounds(desktopPage.getByTestId(id));

    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await expandAIPanel(desktopPage);
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [{ type: 'chat', entityId: 'history-layout', label: 'History layout' }],
          activeTabIndex: 0,
        },
        chat: {
          conversationId: 'history-layout',
          messages: [
            { id: 'history-user', role: 'user', content: 'Existing question', createdAt: 1 },
            {
              id: 'history-assistant',
              role: 'assistant',
              content: 'Existing answer',
              createdAt: 2,
            },
          ],
        },
      });
    });

    const naturalComposer = await readBox('chat-composer');
    const naturalTranscript = await readBox('chat-transcript-rail');
    await desktopPage.getByTestId('ai-history-button').hover();
    const panel = desktopPage.getByTestId('ai-history-panel');
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const floatingPanel = await readBox('ai-history-panel');
    const hoveredComposer = await readBox('chat-composer');
    const hoveredTranscript = await readBox('chat-transcript-rail');
    expectClose(hoveredComposer.x, naturalComposer.x);
    expectClose(hoveredComposer.width, naturalComposer.width);
    expectClose(hoveredTranscript.x, naturalTranscript.x);
    expectClose(hoveredTranscript.width, naturalTranscript.width);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    const pinnedPanel = await readBox('ai-history-panel');
    const pinnedComposer = await readBox('chat-composer');
    const pinnedTranscript = await readBox('chat-transcript-rail');
    const expectedComposerX = Math.max(naturalComposer.x, pinnedPanel.right + 16);
    const expectedDelta = expectedComposerX - naturalComposer.x;

    expectClose(pinnedPanel.x, floatingPanel.x);
    expectClose(pinnedComposer.x, expectedComposerX);
    expectClose(pinnedComposer.width, naturalComposer.width);
    expectClose(pinnedTranscript.x, naturalTranscript.x + expectedDelta);
    expectClose(pinnedTranscript.width, naturalTranscript.width);

    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage.mouse.move(1580, 700);
    const restoredComposer = await readBox('chat-composer');
    const restoredTranscript = await readBox('chat-transcript-rail');
    expectClose(restoredComposer.x, naturalComposer.x);
    expectClose(restoredComposer.width, naturalComposer.width);
    expectClose(restoredTranscript.x, naturalTranscript.x);
    expectClose(restoredTranscript.width, naturalTranscript.width);
  });

  test('a pinned history panel leases narrow split width and restores the divider', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 800, height: 720 });
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'narrow-split-chat', label: 'Narrow split chat' },
            { type: 'file', entityId: '/workspace/other.txt', label: 'Other' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
        files: { '/workspace/other.txt': 'Adjacent pane' },
      });
    });

    await expect(desktopPage.locator('[data-chat-drop-zone]')).toHaveCount(1);
    await expectSplitHistoryLayout(desktopPage, 'left', 800);
  });
});
