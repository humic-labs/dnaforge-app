import type { AppDevStores } from '../../../apps/desktop/src/test/app-dev-bridge';
import { userToolLabel } from '../../../packages/core/user-messages/src/index';
import { Page, expect } from '@playwright/test';
import { API_TIMEOUT } from '../helpers/ai-test-helpers';

async function expandCollapsedProcessGroups(page: Page): Promise<void> {
  const collapsed = page.locator('[data-testid="agent-trace-group-toggle"][aria-expanded="false"]');
  while ((await collapsed.count()) > 0) {
    await collapsed.first().click();
  }
}

export async function expectToolOutput(
  page: Page,
  toolName: string,
  output: Record<string, unknown>
) {
  await expandCollapsedProcessGroups(page);
  const card = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`).first();
  await expect(card.getByTestId('tool-result-summary')).toBeVisible();
  await expect(card).toContainText(userToolLabel(toolName));
  await expect(card).not.toContainText('"documentId"');
  const content = await page.evaluate((toolName) => {
    const store = (window as unknown as AppDevStores).__chatStore;
    const message = store
      .getState()
      .messages.find((entry) => entry.role === 'tool' && entry.toolName === toolName);
    if (!message) throw new Error(`Missing completed tool result: ${toolName}`);
    return message.content;
  }, toolName);
  const record: unknown = JSON.parse(content);
  if (!record || typeof record !== 'object' || !('output' in record))
    throw new Error('The completed tool result has no output.');
  expect('isError' in record && record.isError).not.toBe(true);
  expect(record.output).toMatchObject(output);
}

export async function expectHiddenToolCard(page: Page, toolName: string) {
  const toolCards = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`);
  await expect(toolCards).toHaveCount(1, { timeout: API_TIMEOUT });
  await expect(toolCards).toHaveAttribute('data-tool-status', 'completed', {
    timeout: API_TIMEOUT,
  });
  await expect(toolCards).toHaveClass(/(^|\s)sr-only(\s|$)/, {
    timeout: API_TIMEOUT,
  });
}

export async function expectNoChatError(page: Page) {
  const errorElements = page.locator('[data-testid="ai-error"]');
  await expect(errorElements).toHaveCount(0, { timeout: API_TIMEOUT });
}

export async function expectReplyText(page: Page, substring: string) {
  const lastMessage = page.locator('[data-testid="assistant-message"]').last();
  await expect(lastMessage).toContainText(substring, { timeout: API_TIMEOUT });
}

export async function expectReplyWithoutText(page: Page, substring: string) {
  const lastMsg = page.locator('[data-testid="assistant-message"]').last();
  await expect(lastMsg).not.toContainText(substring, { timeout: API_TIMEOUT });
}

export async function expectNonemptyToolResult(page: Page, toolName: string) {
  await expandCollapsedProcessGroups(page);
  const toolResult = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`);
  await expect(toolResult.first()).toBeVisible({ timeout: API_TIMEOUT });
  const textContent = await toolResult.first().textContent();
  expect(
    textContent?.length ?? 0,
    `Expected tool result for "${toolName}" to have >10 chars, got ${textContent?.length ?? 0}`
  ).toBeGreaterThan(10);
}

export async function expectToolCard(page: Page, toolName: string) {
  await expandCollapsedProcessGroups(page);
  const visibleCard = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`);
  await expect(visibleCard.first()).toBeVisible({ timeout: API_TIMEOUT });
}

export async function expectToolSummary(page: Page, toolName: string, substring: string) {
  await expandCollapsedProcessGroups(page);
  const summaryCard = page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`);
  await expect(summaryCard.first()).toBeVisible({ timeout: API_TIMEOUT });
  const summary = summaryCard.first().locator('[data-testid="tool-result-summary"]');
  await expect(summary).toContainText(substring, { timeout: API_TIMEOUT });
}

export async function expectOpenTab(page: Page, label: string) {
  const tab = page.locator(`[role="tab"][data-tab-label="${label}"]`);
  await expect(tab.first()).toBeVisible({ timeout: API_TIMEOUT });
}
