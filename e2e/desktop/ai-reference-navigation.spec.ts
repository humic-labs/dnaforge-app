import {
  openSavedReferenceMessage,
  savedSequenceReference,
} from './helpers/saved-reference-message';
import { test, expect, assertSequenceTabLoaded, KNOWN_UUIDS, API_TIMEOUT } from './fixtures';
import type { AppDevStores } from '../../apps/desktop/src/test/app-dev-bridge';
import { waitForAnimationWindow } from '../helpers/wait-for-settled';

test.describe('Layer 2: Reference Click → Tab Navigation', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('a legacy UUID token saved without a message link opens its sequence with loaded content', async ({
    desktopPage,
    canvas,
  }) => {
    await openSavedReferenceMessage(
      desktopPage,
      [savedSequenceReference],
      `See [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`,
      []
    );

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabByLabel('pUC19')).toBeVisible({ timeout: API_TIMEOUT });
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });

    await assertSequenceTabLoaded(desktopPage);
  });

  test('clicking notebook reference opens page tab', async ({ desktopPage, canvas }) => {
    await openSavedReferenceMessage(desktopPage, [
      {
        id: KNOWN_UUIDS.NOTEBOOK,
        entityType: 'notebook',
        displayLabel: 'Lab Notes',
        locator: 'entity://notebook/nb-001',
      },
    ]);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.NOTEBOOK}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('page')).toHaveCount(1, { timeout: API_TIMEOUT });
  });

  test('clicking reference with deepLinkParams opens tab with loaded content', async ({
    desktopPage,
    canvas,
  }) => {
    await openSavedReferenceMessage(desktopPage, [
      {
        id: KNOWN_UUIDS.REGION,
        entityType: 'sequence_region',
        displayLabel: 'pUC19 (1000-2000)',
        locator: 'git://workspace/plasmids/pUC19.gb',
        deepLinkParams: { start: 1000, end: 2000 },
      },
    ]);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.REGION}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });

    await assertSequenceTabLoaded(desktopPage);
  });

  test('clicking sequence_region reference opens tab with deep link highlight applied', async ({
    desktopPage,
    canvas,
  }) => {
    await openSavedReferenceMessage(desktopPage, [
      {
        id: KNOWN_UUIDS.REGION,
        entityType: 'sequence_region',
        displayLabel: 'Origin region',
        locator: 'git://workspace/plasmids/pUC19.gb',
        deepLinkParams: { start: 500, end: 1500 },
      },
    ]);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.REGION}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);

    test.fail(true, 'The viewer opens the saved region but clears its selection on first load.');
    const selectionLength = desktopPage.locator('[data-testid="selection-length"]');
    await expect(selectionLength).toBeVisible({ timeout: 5000 });
    await expect(selectionLength).toContainText('1001 bp');
  });

  test('clicking same reference twice reuses existing tab', async ({ desktopPage, canvas }) => {
    await openSavedReferenceMessage(desktopPage, [savedSequenceReference]);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });

    await chip.click();
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);

    await chip.click();
    await waitForAnimationWindow(desktopPage, { minFrames: 6, minDurationMs: 500 });
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1);
  });

  test('reference opens tab in non-chat panel', async ({ desktopPage, canvas }) => {
    await openSavedReferenceMessage(desktopPage, [savedSequenceReference]);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(async () => {
      const panelCount = await canvas.getPanelCount();
      expect(panelCount).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: API_TIMEOUT });

    await assertSequenceTabLoaded(desktopPage);
  });

  test('an already-open asset in the sole chat pane is moved into a new opposite pane', async ({
    desktopPage,
    canvas,
  }) => {
    await openSavedReferenceMessage(desktopPage, [savedSequenceReference]);
    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);

    await chip.click();
    await assertSequenceTabLoaded(desktopPage);
    await desktopPage.evaluate(() => {
      const store = (window as unknown as AppDevStores).__canvasStore.getState();
      const tabs = Object.values(store.panels).flatMap((panel) =>
        panel.tabs.map((tab) => ({ panel, tab }))
      );
      const chat = tabs.find(({ tab }) => tab.type === 'chat');
      const sequence = tabs.find(({ tab }) => tab.type === 'sequence');
      if (!chat || !sequence) throw new Error('Expected open chat and sequence tabs');
      store.moveTab(sequence.panel.id, chat.panel.id, sequence.tab.id);
      store.setActiveTab(chat.panel.id, chat.tab.id);
      store.focusPanel(chat.panel.id);
    });
    await expect(canvas.panels).toHaveCount(1);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });

    await chip.click();

    await expect(canvas.panels).toHaveCount(2, { timeout: API_TIMEOUT });
    await expect(desktopPage.locator('[data-tab-type="chat"]')).toBeVisible();
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1);
    const chatPanel = canvas.panels.filter({ has: desktopPage.locator('[data-tab-type="chat"]') });
    await expect(chatPanel).toHaveCount(1);
    await expect(chatPanel.locator('[data-tab-type="sequence"]')).toHaveCount(0);
  });
});
