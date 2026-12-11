import { expect, type Page } from '@playwright/test';
import type { AppDevStores } from '../../../apps/desktop/src/test/app-dev-bridge';
import { API_TIMEOUT, expandAIPanel, KNOWN_UUIDS, seedReference } from './ai-test-helpers';

export const savedSequenceReference = {
  id: KNOWN_UUIDS.SEQ_PUC19,
  entityType: 'sequence',
  displayLabel: 'pUC19',
  locator: 'git://workspace/plasmids/pUC19.gb',
};

export async function openSavedReferenceMessage(
  page: Page,
  references: Array<Parameters<typeof seedReference>[1]>,
  content = 'Saved references',
  referenceIds = references.map((reference) => reference.id)
) {
  for (const reference of references) await seedReference(page, reference);
  const id = await page.evaluate(
    ({ content, referenceIds }) =>
      window.__mockUtils!.seedSavedReferenceMessage(content, referenceIds),
    { content, referenceIds }
  );
  await openSavedConversation(page, id);
  await expect(page.getByTestId('assistant-message').last()).toBeVisible();
}

export async function openSavedConversation(page: Page, id: string) {
  await expandAIPanel(page);
  await page.getByTestId('ai-tools-button').click();
  const historyButton = page.getByTestId('ai-history-button');
  await expect(historyButton).toBeVisible();
  const history = page.getByTestId('ai-history-panel');
  if (!(await history.isVisible())) await historyButton.click();
  await expect(history).toBeVisible();
  const row = history.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
  await expect(row).toBeVisible({ timeout: API_TIMEOUT });
  await row.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as AppDevStores).__chatStore.getState().currentConversationId
      )
    )
    .toBe(id);
}
