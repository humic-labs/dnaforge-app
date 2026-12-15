import { Page, expect } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export async function waitForCompletion(page: Page, timeoutMs = 60_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const store = (window as unknown as DesktopTestWindow).__chatStore;
      if (!store) return true;
      const state = store.getState();
      return !state.isLoading && !state.isStreaming;
    },
    undefined,
    { timeout: timeoutMs }
  );
}

export async function assertSubstantiveResponse(page: Page): Promise<void> {
  const lastMessage = page.locator('[data-testid="assistant-message"]').last();
  await expect(lastMessage).toBeVisible({ timeout: 10_000 });

  const text = await lastMessage.textContent();
  expect(
    text?.trim().length ?? 0,
    `Expected substantive response (>20 chars), got: "${text?.trim().slice(0, 50)}"`
  ).toBeGreaterThan(20);
}

export async function assertNoGhostReferences(page: Page): Promise<void> {
  const unknownRefs = page.getByText('[unknown reference]');
  await expect(unknownRefs).toHaveCount(0, { timeout: 5_000 });

  const rawMarkers = page.getByText(/\[\[ref:[0-9a-f-]+\]\]/);
  await expect(rawMarkers).toHaveCount(0, { timeout: 5_000 });
}

export async function assertToolResultContent(
  page: Page,
  toolName: string,
  patterns: RegExp[]
): Promise<void> {
  const toolCard = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`);
  await expect(toolCard.first()).toBeVisible({ timeout: 10_000 });

  const text = await toolCard.first().textContent();
  for (const pattern of patterns) {
    expect(
      text,
      `Expected tool result "${toolName}" to match ${pattern}, got: "${text?.slice(0, 100)}"`
    ).toMatch(pattern);
  }
}
