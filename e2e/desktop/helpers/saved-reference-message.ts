import { expect, type Page } from '@playwright/test';
import { expandAIPanel, KNOWN_UUIDS, seedReference } from './ai-test-helpers';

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
  await expandAIPanel(page);
  await page.getByTestId('ai-tools-button').click();
  const history = page.getByTestId('ai-history-panel');
  if (!(await history.isVisible())) await page.getByTestId('ai-history-button').click();
  await history.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`).click();
  await expect(page.getByTestId('assistant-message').last()).toBeVisible();
}
