import { test, expect } from './fixtures';
import { expandAIPanel, API_TIMEOUT } from './helpers/ai-test-helpers';
import * as fs from 'fs';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const SNAPSHOT_PATH = process.env.SNAPSHOT_PATH;

test.describe('AI Snapshot Replay', { tag: '@snapshot' }, () => {
  test.skip(!SNAPSHOT_PATH, 'Requires SNAPSHOT_PATH env var pointing to a snapshot JSON file');

  test('renders captured snapshot without errors', async ({ desktopPage }) => {
    const snapshotRaw = fs.readFileSync(SNAPSHOT_PATH!, 'utf-8');
    const snapshot = JSON.parse(snapshotRaw);

    expect(snapshot).toHaveProperty('messages');
    expect(Array.isArray(snapshot.messages)).toBe(true);

    await expandAIPanel(desktopPage);

    await desktopPage.evaluate((state) => {
      const chatStore = (window as unknown as DesktopTestWindow).__chatStore;
      if (!chatStore) {
        throw new Error(
          'window.__chatStore not found. Ensure the app exposes the chat store in dev mode.'
        );
      }
      chatStore.setState({
        messages: state.messages,
        conversationId: state.conversationId || `snapshot-${Date.now()}`,
      });
    }, snapshot);

    const allMessages = desktopPage.locator(
      '[data-testid="assistant-message"], [data-testid="user-message"]'
    );
    await expect(allMessages.first()).toBeVisible({ timeout: 10_000 });

    const errorElements = desktopPage.locator('[data-testid="ai-error"]');
    await expect(errorElements).toHaveCount(0, { timeout: API_TIMEOUT });

    const unknownRefs = desktopPage.getByText('[unknown reference]');
    await expect(unknownRefs).toHaveCount(0, { timeout: API_TIMEOUT });

    await desktopPage.screenshot({
      path: `test-results/snapshot-replay.png`,
      fullPage: true,
    });
  });

  test('snapshot with tool results renders tool cards', async ({ desktopPage }) => {
    const snapshotRaw = fs.readFileSync(SNAPSHOT_PATH!, 'utf-8');
    const snapshot = JSON.parse(snapshotRaw);

    await expandAIPanel(desktopPage);

    await desktopPage.evaluate((state) => {
      const chatStore = (window as unknown as DesktopTestWindow).__chatStore;
      if (!chatStore) {
        throw new Error('window.__chatStore not found');
      }
      chatStore.setState({
        messages: state.messages,
        conversationId: state.conversationId || `snapshot-tools-${Date.now()}`,
      });
    }, snapshot);

    const hasToolMessages = snapshot.messages.some(
      (m: any) => m.role === 'assistant' && m.toolInvocations?.length > 0
    );

    if (hasToolMessages) {
      const toolResults = desktopPage.locator('[data-testid="tool-result"]');
      await expect
        .poll(() => toolResults.count(), {
          timeout: API_TIMEOUT,
          message: 'Snapshot with tool calls should render tool result cards',
        })
        .toBeGreaterThan(0);
    } else {
      await waitForPaintFlush(desktopPage, 2);
    }

    const errorElements = desktopPage.locator('[data-testid="ai-error"]');
    await expect(errorElements).toHaveCount(0, { timeout: API_TIMEOUT });
  });
});
