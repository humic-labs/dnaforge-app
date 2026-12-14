import { test, expect, expandAIPanel, FAST_TIMEOUT, NORMAL_TIMEOUT } from './fixtures';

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
    type Box = { x: number; width: number; right: number };
    const readBox = async (testId: string): Promise<Box> => {
      const box = await desktopPage.getByTestId(testId).boundingBox();
      expect(box).not.toBeNull();
      return { x: box!.x, y: box!.y, width: box!.width, right: box!.x + box!.width };
    };
    const expectClose = (actual: number, expected: number): void => {
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    };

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
      const rootBox = await desktopPage.locator('[data-chat-drop-zone]').boundingBox();
      expect(rootBox).not.toBeNull();
      const root = {
        x: rootBox!.x,
        width: rootBox!.width,
        right: rootBox!.x + rootBox!.width,
      };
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
    const readBox = async (testId: string) => {
      const box = await desktopPage.getByTestId(testId).boundingBox();
      expect(box).not.toBeNull();
      return { x: box!.x, y: box!.y, width: box!.width, right: box!.x + box!.width };
    };
    const expectClose = (actual: number, expected: number): void => {
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    };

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
    const readBox = async (testId: string) => {
      const box = await desktopPage.getByTestId(testId).boundingBox();
      expect(box).not.toBeNull();
      return { x: box!.x, y: box!.y, width: box!.width, right: box!.x + box!.width };
    };
    const expectClose = (actual: number, expected: number): void => {
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    };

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

    const root = desktopPage.locator('[data-chat-drop-zone]');
    await expect(root).toHaveCount(1);
    const rootBox = await root.boundingBox();
    expect(rootBox).not.toBeNull();
    expect(rootBox!.width).toBeLessThan(487);
    const naturalComposer = await readBox('chat-composer');
    const focusedPane = desktopPage.locator(
      '[data-testid="panel-left"][data-panel-focused="true"]'
    );
    const adjacentPane = desktopPage.locator(
      '[data-testid="panel-right"][data-panel-focused="false"]'
    );
    const naturalFocusedPane = await focusedPane.boundingBox();
    const naturalAdjacentPane = await adjacentPane.boundingBox();
    expect(naturalFocusedPane).not.toBeNull();
    expect(naturalAdjacentPane).not.toBeNull();

    const launcher = await readBox('ai-history-launcher');
    await desktopPage.mouse.move(launcher.x + 16, launcher.y + 16);
    const panel = desktopPage.getByTestId('ai-history-panel');
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const floatingPanel = await readBox('ai-history-panel');
    expectClose(floatingPanel.width, 320);
    expect(floatingPanel.x).toBeGreaterThanOrEqual(16);
    expect(floatingPanel.right).toBeLessThanOrEqual(784);
    const hoveredComposer = await readBox('chat-composer');
    expectClose(hoveredComposer.x, naturalComposer.x);
    expectClose(hoveredComposer.width, naturalComposer.width);

    await desktopPage.mouse.click(launcher.x + 16, launcher.y + 16);
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    await expect(root).toHaveAttribute('data-history-pinned', 'true');
    await expect.poll(async () => (await root.boundingBox())?.width).toBeGreaterThanOrEqual(487);
    const pinnedPanel = await readBox('ai-history-panel');
    const pinnedComposer = await readBox('chat-composer');
    expectClose(pinnedPanel.width, 320);
    expect(pinnedPanel.right + 16).toBeLessThanOrEqual(pinnedComposer.x + 1);
    expect(pinnedComposer.width).toBeGreaterThanOrEqual(128);
    const pinnedFocusedPane = await focusedPane.boundingBox();
    expect(pinnedFocusedPane).not.toBeNull();
    expect(pinnedPanel.right).toBeLessThanOrEqual(pinnedFocusedPane!.x + pinnedFocusedPane!.width);
    expect(
      await root.evaluate((element) => element.scrollWidth - element.clientWidth)
    ).toBeLessThanOrEqual(1);
    const outsideOriginalRootX = Math.min(pinnedPanel.right - 4, rootBox!.x + rootBox!.width + 20);
    expect(
      await desktopPage.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest('[data-testid="ai-history-panel"]') !== null,
        { x: outsideOriginalRootX, y: pinnedPanel.y + 30 }
      )
    ).toBe(true);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(root).not.toHaveAttribute('data-history-pinned', 'true');
    await desktopPage.mouse.move(790, 700);
    await expect.poll(async () => (await root.boundingBox())?.width).toBeCloseTo(rootBox!.width, 0);
    const restoredRoot = await root.boundingBox();
    const restoredComposer = await readBox('chat-composer');
    const restoredFocusedPane = await focusedPane.boundingBox();
    const restoredAdjacentPane = await adjacentPane.boundingBox();
    expectClose(restoredRoot!.width, rootBox!.width);
    expectClose(restoredComposer.x, naturalComposer.x);
    expectClose(restoredComposer.width, naturalComposer.width);
    expectClose(restoredFocusedPane!.width, naturalFocusedPane!.width);
    expectClose(restoredAdjacentPane!.width, naturalAdjacentPane!.width);
  });
});
