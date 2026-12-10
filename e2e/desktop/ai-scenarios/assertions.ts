import { userToolLabel } from '../../../packages/core/user-messages/src/index';
import type { ChatMessage } from '../../../apps/desktop/src/features/ai/orchestration/chat-types';
import { Page, expect } from '@playwright/test';
import { API_TIMEOUT } from '../helpers/ai-test-helpers';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export type ScenarioAssertion =
  | { type: 'assistantMessageCount'; expected: number }
  | { type: 'toolCardCount'; expected: number }
  | { type: 'toolCardHidden'; toolName: string }
  | { type: 'referenceChipCount'; expected: number }
  | { type: 'referenceChipsResolved' }
  | { type: 'noErrorState' }
  | { type: 'textContains'; substring: string }
  | { type: 'textNotContains'; substring: string }
  | { type: 'toolResultNonEmpty'; toolName: string }
  | { type: 'toolCardVisible'; toolName: string }
  | { type: 'toolResultSummaryContains'; toolName: string; substring: string }
  | { type: 'toolOutputMatches'; toolName: string; output: Record<string, unknown> }
  | { type: 'tabOpened'; label?: string; entityId?: string }
  | { type: 'tabCount'; expected: number }
  | { type: 'storeState'; path: string; matcher: 'exists' | 'equals'; value?: unknown };

async function expandCollapsedProcessGroups(page: Page): Promise<void> {
  const collapsed = page.locator('[data-testid="agent-trace-group-toggle"][aria-expanded="false"]');
  while ((await collapsed.count()) > 0) {
    await collapsed.first().click();
  }
}

export async function assertScenario(page: Page, assertion: ScenarioAssertion): Promise<void> {
  switch (assertion.type) {
    case 'toolOutputMatches': {
      await expandCollapsedProcessGroups(page);
      const card = page
        .locator(`[data-testid="tool-result"][data-tool-name="${assertion.toolName}"]`)
        .first();
      await expect(card.getByTestId('tool-result-summary')).toBeVisible();
      await expect(card).toContainText(userToolLabel(assertion.toolName));
      await expect(card).not.toContainText('"documentId"');
      const content = await page.evaluate((toolName) => {
        const store = (
          window as unknown as {
            __chatStore: { getState(): { messages: ChatMessage[] } };
          }
        ).__chatStore;
        const message = store
          .getState()
          .messages.find((entry) => entry.role === 'tool' && entry.toolName === toolName);
        if (!message) throw new Error(`Missing completed tool result: ${toolName}`);
        return message.content;
      }, assertion.toolName);
      const record: unknown = JSON.parse(content);
      if (!record || typeof record !== 'object' || !('output' in record))
        throw new Error('The completed tool result has no output.');
      expect('isError' in record && record.isError).not.toBe(true);
      expect(record.output).toMatchObject(assertion.output);
      break;
    }
    case 'assistantMessageCount': {
      const messages = page.locator('[data-testid="assistant-message"]');
      await expect(messages).toHaveCount(assertion.expected, { timeout: API_TIMEOUT });
      break;
    }

    case 'toolCardCount': {
      await expandCollapsedProcessGroups(page);
      const toolCards = page.locator('[data-testid="tool-result"]');
      await expect(toolCards).toHaveCount(assertion.expected, { timeout: API_TIMEOUT });
      break;
    }

    case 'toolCardHidden': {
      const toolCards = page.locator(
        `[data-testid="tool-result"][data-tool-name="${assertion.toolName}"]`
      );
      await expect(toolCards).toHaveCount(1, { timeout: API_TIMEOUT });
      await expect(toolCards).toHaveAttribute('data-tool-status', 'completed', {
        timeout: API_TIMEOUT,
      });
      await expect(toolCards).toHaveClass(/(^|\s)sr-only(\s|$)/, {
        timeout: API_TIMEOUT,
      });
      break;
    }

    case 'referenceChipCount': {
      const chips = page.locator('[data-testid^="ref-chip-"]');
      await expect(chips).toHaveCount(assertion.expected, { timeout: API_TIMEOUT });
      break;
    }

    case 'referenceChipsResolved': {
      const unknownRefs = page.getByText('[unknown reference]');
      await expect(unknownRefs).toHaveCount(0, { timeout: API_TIMEOUT });
      break;
    }

    case 'noErrorState': {
      const errorElements = page.locator('[data-testid="ai-error"]');
      await expect(errorElements).toHaveCount(0, { timeout: API_TIMEOUT });
      break;
    }

    case 'textContains': {
      const lastMessage = page.locator('[data-testid="assistant-message"]').last();
      await expect(lastMessage).toContainText(assertion.substring, { timeout: API_TIMEOUT });
      break;
    }

    case 'textNotContains': {
      const lastMsg = page.locator('[data-testid="assistant-message"]').last();
      await expect(lastMsg).not.toContainText(assertion.substring, { timeout: API_TIMEOUT });
      break;
    }

    case 'toolResultNonEmpty': {
      await expandCollapsedProcessGroups(page);
      const toolResult = page.locator(
        `[data-testid="tool-result"][data-tool-name="${assertion.toolName}"]`
      );
      await expect(toolResult.first()).toBeVisible({ timeout: API_TIMEOUT });
      const textContent = await toolResult.first().textContent();
      expect(
        textContent?.length ?? 0,
        `Expected tool result for "${assertion.toolName}" to have >10 chars, got ${textContent?.length ?? 0}`
      ).toBeGreaterThan(10);
      break;
    }

    case 'toolCardVisible': {
      await expandCollapsedProcessGroups(page);
      const visibleCard = page.locator(
        `[data-testid="tool-result"][data-tool-name="${assertion.toolName}"]`
      );
      await expect(visibleCard.first()).toBeVisible({ timeout: API_TIMEOUT });
      break;
    }

    case 'toolResultSummaryContains': {
      await expandCollapsedProcessGroups(page);
      const summaryCard = page.locator(
        `[data-testid="tool-result"][data-tool-name="${assertion.toolName}"]`
      );
      await expect(summaryCard.first()).toBeVisible({ timeout: API_TIMEOUT });
      const summary = summaryCard.first().locator('[data-testid="tool-result-summary"]');
      await expect(summary).toContainText(assertion.substring, { timeout: API_TIMEOUT });
      break;
    }

    case 'tabOpened': {
      if (assertion.label) {
        const tab = page.locator(`[role="tab"][data-tab-label="${assertion.label}"]`);
        await expect(tab.first()).toBeVisible({ timeout: API_TIMEOUT });
      } else if (assertion.entityId) {
        const found = await page.evaluate((entityId) => {
          const store = (window as unknown as DesktopTestWindow).__canvasStore;
          if (!store) return false;
          const state = store.getState();
          return Object.values(state.panels).some((panel: any) =>
            panel.tabs.some((t: any) => t.entityId === entityId)
          );
        }, assertion.entityId);
        expect(found, `Expected a tab with entityId "${assertion.entityId}" to exist`).toBe(true);
      }
      break;
    }

    case 'tabCount': {
      const allTabs = page.locator('[role="tab"][data-tab-id]');
      await expect(allTabs).toHaveCount(assertion.expected, { timeout: API_TIMEOUT });
      break;
    }

    case 'storeState': {
      const result = await page.evaluate(
        ({ path, matcher, value }) => {
          const store = (window as unknown as DesktopTestWindow).__canvasStore;
          if (!store) return { error: 'No __canvasStore on window' };
          const state = store.getState();
          const parts = path.split('.');
          let current: any = state;
          for (const part of parts) {
            if (current == null) return { exists: false, actual: undefined };
            current = current[part];
          }
          if (matcher === 'exists') {
            return { exists: current != null, actual: current };
          }
          return { exists: current != null, actual: current, expected: value };
        },
        { path: assertion.path, matcher: assertion.matcher, value: assertion.value }
      );
      if ('error' in result) {
        throw new Error(result.error as string);
      }
      if (assertion.matcher === 'exists') {
        expect(
          result.exists,
          `Expected store path "${assertion.path}" to exist, got undefined`
        ).toBe(true);
      } else {
        expect(result.actual).toEqual(assertion.value);
      }
      break;
    }
  }
}

export async function assertAllScenario(
  page: Page,
  assertions: ScenarioAssertion[]
): Promise<void> {
  for (const assertion of assertions) {
    await assertScenario(page, assertion);
  }
}
