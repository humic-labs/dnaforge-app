import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import type { AppDevStores } from '../../apps/desktop/src/test/app-dev-bridge';

interface HistoryRow {
  title: string;
  message?: string;
  role?: 'user' | 'assistant';
  unresolved?: boolean;
}

async function openChatPanes(
  page: Page,
  rows: HistoryRow[] = [{ title: 'Left chat' }, { title: 'Right chat' }],
  visible = [0, 1]
) {
  await page.waitForFunction(() => typeof window.__scenarios?.applyScenarioDev === 'function');
  return page.evaluate(
    async ({ rows, visible }) => {
      const chat = (window as unknown as AppDevStores).__chatStore.getState();
      const ids: string[] = [];
      for (const row of rows) {
        if (row.unresolved) ids.push(crypto.randomUUID());
        else if (row.message)
          ids.push(await window.__mockUtils!.seedSavedChatMessage(row.message, [], row));
        else ids.push(await chat.newConversation(null, { force: true }));
      }
      await chat.loadConversations();
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: visible.map((index) => ({
            type: 'chat',
            entityId: ids[index],
            label: rows[index].title,
          })),
          activeTabIndex: 0,
          ...(visible.length === 2 ? { layout: 'split-vertical' } : {}),
        },
      });
      await chat.switchConversation(ids[visible[0]]);
      return ids;
    },
    { rows, visible }
  );
}

test.describe('History Sidebar — split panes', () => {
  test('the entire painted conversation row is a first-click navigation target', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1200, height: 720 });
    const [, upperId, lowerId] = await openChatPanes(
      desktopPage,
      [
        { title: 'Edge source', message: 'EDGE-SOURCE-TRANSCRIPT' },
        { title: 'Edge upper', message: 'EDGE-UPPER-TRANSCRIPT' },
        { title: 'Edge lower', message: 'EDGE-LOWER-TRANSCRIPT' },
      ],
      [0]
    );

    const clickPaintedRowEdge = async (
      conversationId: string,
      edge: 'top' | 'bottom'
    ): Promise<void> => {
      const row = desktopPage.locator(
        `[data-testid="conversation-item"][data-conversation-id="${conversationId}"]`
      );
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      expect(box).not.toBeNull();
      await desktopPage.mouse.click(
        box!.x + 24,
        edge === 'top' ? box!.y + 2 : box!.y + box!.height - 2
      );
    };

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await clickPaintedRowEdge(upperId, 'top');
    await expect(desktopPage.getByTestId('assistant-message')).toContainText(
      'EDGE-UPPER-TRANSCRIPT'
    );

    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage.mouse.move(1000, 680);
    await desktopPage.getByTestId('ai-history-hover-boundary').hover();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'floating'
    );
    await clickPaintedRowEdge(lowerId, 'bottom');
    await expect(desktopPage.getByTestId('assistant-message')).toContainText(
      'EDGE-LOWER-TRANSCRIPT'
    );
  });

  test('only the focused chat pane owns the global history surface', async ({ desktopPage }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await openChatPanes(desktopPage);

    const launcher = desktopPage.getByTestId('ai-history-launcher');
    await expect(launcher).toHaveCount(1);
    const leftPanel = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPanel = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const leftRoot = leftPanel.locator('[data-chat-drop-zone]');
    const rightRoot = rightPanel.locator('[data-chat-drop-zone]');
    const leftRootBox = await leftRoot.boundingBox();
    const leftLauncherBox = await launcher.boundingBox();
    expect(leftRootBox).not.toBeNull();
    expect(leftLauncherBox).not.toBeNull();
    expect(Math.abs(leftLauncherBox!.x - (leftRootBox!.x + 16))).toBeLessThanOrEqual(1);

    await desktopPage.getByTestId('ai-history-button').click();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await rightRoot.getByTestId('ai-input').click();
    await expect(launcher).toHaveCount(1);
    await expect(rightPanel).toHaveAttribute('data-panel-focused', 'true');
    const rightRootBox = await rightRoot.boundingBox();
    expect(rightRootBox).not.toBeNull();
    await expect
      .poll(async () => (await launcher.boundingBox())?.x)
      .toBeCloseTo(rightRootBox!.x + 16, 0);
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await desktopPage.getByTestId('ai-history-button').click();
    await leftRoot.getByTestId('ai-input').click();
    await expect(leftPanel).toHaveAttribute('data-panel-focused', 'true');
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveCount(0);
  });

  test('one history click retargets its chat tab even when focus moves during hydration', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    const [, targetId] = await openChatPanes(
      desktopPage,
      [
        { title: 'History source', message: 'SOURCE-TRANSCRIPT' },
        { title: 'History target', message: 'TARGET-TRANSCRIPT' },
        { title: 'Other pane', message: 'OTHER-PANE-TRANSCRIPT' },
      ],
      [0, 2]
    );
    const read = await desktopPage.evaluateHandle(
      (id) => window.__mockUtils!.holdSavedMessageRead(id),
      targetId
    );

    const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    await leftPane.getByTestId('ai-input').click();
    await desktopPage.getByTestId('ai-history-button').click();
    await desktopPage
      .getByRole('button', { name: 'Open conversation: History target', exact: true })
      .click();

    await read.evaluate((held) => held.started);
    await rightPane.getByTestId('ai-input').click();
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await read.evaluate((held) => held.release());

    await expect(leftPane.getByTestId('assistant-message')).toContainText('TARGET-TRANSCRIPT');
    await expect(leftPane.getByTestId('assistant-message')).not.toContainText('SOURCE-TRANSCRIPT');
    await expect(rightPane.getByTestId('assistant-message')).toContainText('OTHER-PANE-TRANSCRIPT');
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await expect
      .poll(() =>
        desktopPage.evaluate(
          (id) =>
            Object.values((window as unknown as AppDevStores).__canvasStore.getState().panels).some(
              (panel) => panel.tabs.some((tab) => tab.type === 'chat' && tab.entityId === id)
            ),
          targetId
        )
      )
      .toBe(true);
  });

  for (const viewportWidth of [800, 1200]) {
    test(`right-pane history stays inside a ${viewportWidth}px viewport and leases only the missing width`, async ({
      desktopPage,
    }) => {
      const expectClose = (actual: number, expected: number): void => {
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
      };
      await desktopPage.setViewportSize({ width: viewportWidth, height: 720 });
      await openChatPanes(desktopPage);

      const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
      const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
      const rightRoot = rightPane.locator('[data-chat-drop-zone]');
      await rightRoot.getByTestId('ai-input').click();
      await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
      const naturalLeftPane = await leftPane.boundingBox();
      const naturalRightPane = await rightPane.boundingBox();
      const naturalRoot = await rightRoot.boundingBox();
      const naturalComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
      expect(naturalLeftPane).not.toBeNull();
      expect(naturalRightPane).not.toBeNull();
      expect(naturalRoot).not.toBeNull();
      expect(naturalComposer).not.toBeNull();
      expect(naturalRoot!.width).toBeLessThan(583);

      const launcher = desktopPage.getByTestId('ai-history-launcher');
      const launcherBox = await launcher.boundingBox();
      expect(launcherBox).not.toBeNull();
      await desktopPage.mouse.move(launcherBox!.x + 16, launcherBox!.y + 16);
      const history = desktopPage.getByTestId('ai-history-panel');
      await expect(history).toHaveAttribute('data-history-mode', 'floating');
      const floatingHistory = await history.boundingBox();
      const hoveredComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
      expect(floatingHistory).not.toBeNull();
      expect(hoveredComposer).not.toBeNull();
      expectClose(floatingHistory!.width, Math.min(320, viewportWidth - 16 - floatingHistory!.x));
      expect(floatingHistory!.x).toBeGreaterThanOrEqual(16);
      expect(floatingHistory!.x + floatingHistory!.width).toBeLessThanOrEqual(viewportWidth - 16);
      expectClose(hoveredComposer!.x, naturalComposer!.x);
      expectClose(hoveredComposer!.width, naturalComposer!.width);

      await desktopPage.mouse.click(launcherBox!.x + 16, launcherBox!.y + 16);
      await expect(history).toHaveAttribute('data-history-mode', 'pinned');
      await expect
        .poll(async () => (await rightRoot.boundingBox())?.width)
        .toBeGreaterThanOrEqual(583);
      const pinnedHistory = await history.boundingBox();
      const pinnedComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
      const pinnedRoot = await rightRoot.boundingBox();
      expect(pinnedHistory).not.toBeNull();
      expect(pinnedComposer).not.toBeNull();
      expect(pinnedRoot).not.toBeNull();
      expectClose(pinnedHistory!.width, 320);
      expectClose(pinnedComposer!.x - (pinnedHistory!.x + pinnedHistory!.width), 16);
      expect(pinnedComposer!.width).toBeGreaterThanOrEqual(224);
      expectClose(pinnedRoot!.width, 583);
      expect(
        await desktopPage.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
      ).toBeLessThanOrEqual(1);

      await desktopPage.getByTestId('ai-history-button').click();
      await desktopPage.mouse.move(16, 700);
      await expect
        .poll(async () => (await rightRoot.boundingBox())?.width)
        .toBeCloseTo(naturalRoot!.width, 0);
      const restoredLeftPane = await leftPane.boundingBox();
      const restoredRightPane = await rightPane.boundingBox();
      const restoredComposer = await rightRoot.getByTestId('chat-composer').boundingBox();
      expectClose(restoredLeftPane!.width, naturalLeftPane!.width);
      expectClose(restoredRightPane!.width, naturalRightPane!.width);
      expectClose(
        restoredComposer!.x - restoredRightPane!.x,
        naturalComposer!.x - naturalRightPane!.x
      );
      expectClose(
        restoredComposer!.x,
        Math.min(naturalComposer!.x, viewportWidth - 16 - naturalComposer!.width)
      );
      expectClose(restoredComposer!.width, naturalComposer!.width);
    });
  }

  test('two visible chat panes keep distinct transcripts and drafts while focus transfers', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await openChatPanes(desktopPage, [
      { title: 'Left chat', role: 'user', message: 'Transcript owned by left' },
      { title: 'Right chat', role: 'user', message: 'Transcript owned by right' },
    ]);

    const leftPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const rightPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    await expect(leftPane.getByTestId('user-message')).toContainText('Transcript owned by left');
    await expect(rightPane.getByTestId('user-message')).toContainText('Transcript owned by right');

    const leftInput = leftPane.getByTestId('ai-input');
    const rightInput = rightPane.getByTestId('ai-input');
    await leftInput.fill('Draft owned by left');
    await expect(rightInput).toHaveValue('');
    await rightInput.fill('Draft owned by right');
    await expect(rightPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(leftInput).toHaveValue('Draft owned by left');
    await expect(rightInput).toHaveValue('Draft owned by right');

    await leftInput.click();
    await expect(leftPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(leftPane.getByTestId('user-message')).toContainText('Transcript owned by left');
    await expect(rightPane.getByTestId('user-message')).toContainText('Transcript owned by right');
    await expect(leftInput).toHaveValue('Draft owned by left');
    await expect(rightInput).toHaveValue('Draft owned by right');
  });

  test('a newly focused unresolved chat keeps its draft identity instead of borrowing the active chat', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await openChatPanes(desktopPage, [
      { title: 'Known chat' },
      { title: 'Fresh chat', unresolved: true },
    ]);

    const knownPane = desktopPage.locator('[data-testid="panel-left"][data-panel-focused]');
    const freshPane = desktopPage.locator('[data-testid="panel-right"][data-panel-focused]');
    const knownInput = knownPane.getByTestId('ai-input');
    const freshInput = freshPane.getByTestId('ai-input');
    await expect(knownInput).toHaveValue('');
    await knownInput.fill('Private draft from known chat');

    await freshInput.click();
    await expect(freshPane).toHaveAttribute('data-panel-focused', 'true');
    await expect(freshInput).toHaveValue('');
    await freshInput.fill('Draft owned by fresh chat');
    await knownInput.click();

    await expect(knownInput).toHaveValue('Private draft from known chat');
    await freshInput.click();
    await expect(freshInput).toHaveValue('Draft owned by fresh chat');
  });
});
