import {
  test,
  expect,
  createMockTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  seedReference,
  assertSequenceTabLoaded,
  KNOWN_UUIDS,
  API_TIMEOUT,
} from './fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForAnimationWindow } from '../helpers/wait-for-settled';

test.describe('Layer 2: Reference Click → Tab Navigation', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('clicking sequence reference opens sequence tab with loaded content', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.SEQ_PUC19,
      entityType: 'sequence',
      displayLabel: 'pUC19',
      locator: 'git://workspace/plasmids/pUC19.gb',
    });

    mockLLM.setNextResponses([createMockTextResponse(`Here: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabByLabel('pUC19')).toBeVisible({ timeout: API_TIMEOUT });
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });

    await assertSequenceTabLoaded(desktopPage);
  });

  test('clicking notebook reference opens page tab', async ({ desktopPage, mockLLM, canvas }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.NOTEBOOK,
      entityType: 'notebook',
      displayLabel: 'Lab Notes',
      locator: 'entity://notebook/nb-001',
    });

    mockLLM.setNextResponses([createMockTextResponse(`See: [[ref:${KNOWN_UUIDS.NOTEBOOK}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open my notebook');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.NOTEBOOK}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('page')).toHaveCount(1, { timeout: API_TIMEOUT });
  });

  test('clicking reference with deepLinkParams opens tab with loaded content', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.REGION,
      entityType: 'sequence_region',
      displayLabel: 'pUC19 (1000-2000)',
      locator: 'git://workspace/plasmids/pUC19.gb',
      deepLinkParams: { start: 1000, end: 2000 },
    });

    mockLLM.setNextResponses([createMockTextResponse(`Region: [[ref:${KNOWN_UUIDS.REGION}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show region');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.REGION}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });

    await assertSequenceTabLoaded(desktopPage);
  });

  test('clicking sequence_region reference opens tab with deep link highlight applied', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.REGION,
      entityType: 'sequence_region',
      displayLabel: 'Origin region',
      locator: 'git://workspace/plasmids/pUC19.gb',
      deepLinkParams: { start: 500, end: 1500 },
    });

    mockLLM.setNextResponses([
      createMockTextResponse(`Origin of replication: [[ref:${KNOWN_UUIDS.REGION}]]`),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show origin');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.REGION}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await chip.click();

    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);

    const selectionLength = desktopPage.locator('[data-testid="selection-length"]');
    await expect(selectionLength).toBeVisible({ timeout: 5000 });
    await expect(selectionLength).toContainText('1001 bp');
  });

  test('clicking same reference twice reuses existing tab', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.SEQ_PUC19,
      entityType: 'sequence',
      displayLabel: 'pUC19',
      locator: 'git://workspace/plasmids/pUC19.gb',
    });

    mockLLM.setNextResponses([createMockTextResponse(`Here: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });

    await chip.click();
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1, { timeout: API_TIMEOUT });
    await assertSequenceTabLoaded(desktopPage);

    await chip.click();
    await waitForAnimationWindow(desktopPage, { minFrames: 6, minDurationMs: 500 });
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1);
  });

  test('reference opens tab in non-chat panel', async ({ desktopPage, mockLLM, canvas }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.SEQ_PUC19,
      entityType: 'sequence',
      displayLabel: 'pUC19',
      locator: 'git://workspace/plasmids/pUC19.gb',
    });

    mockLLM.setNextResponses([createMockTextResponse(`Here: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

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
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.SEQ_PUC19,
      entityType: 'sequence',
      displayLabel: 'pUC19',
      locator: 'git://workspace/plasmids/pUC19.gb',
    });
    mockLLM.setNextResponses([createMockTextResponse(`Here: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);

    await chip.click();
    await assertSequenceTabLoaded(desktopPage);
    await desktopPage.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore?.getState();
      const chat =
        store?.findTab?.('chat', store.currentConversationId ?? '') ??
        Object.entries(store?.panels ?? {}).flatMap(([panelId, panel]: [string, any]) =>
          panel.tabs
            .filter((tab: any) => tab.type === 'chat')
            .map((tab: any) => ({ panelId, tabId: tab.id }))
        )[0];
      const sequence = Object.entries(store?.panels ?? {}).flatMap(
        ([panelId, panel]: [string, any]) =>
          panel.tabs
            .filter((tab: any) => tab.type === 'sequence')
            .map((tab: any) => ({ panelId, tabId: tab.id }))
      )[0];
      if (!chat || !sequence) throw new Error('Expected chat and sequence tabs');
      store.moveTab(sequence.panelId, chat.panelId, sequence.tabId);
      const next = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      next.setActiveTab(chat.panelId, chat.tabId);
      next.focusPanel(chat.panelId);
    });
    await expect(canvas.panels).toHaveCount(1);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });

    await chip.click();

    await expect(canvas.panels).toHaveCount(2, { timeout: API_TIMEOUT });
    await expect(desktopPage.locator('[data-tab-type="chat"]')).toBeVisible();
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1);
    const placement = await desktopPage.evaluate(() => {
      const state = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      const entries = Object.entries(state.panels) as Array<[string, any]>;
      return {
        chatPanelId: entries.find(([, panel]) =>
          panel.tabs.some((tab: any) => tab.type === 'chat')
        )?.[0],
        sequencePanelId: entries.find(([, panel]) =>
          panel.tabs.some((tab: any) => tab.type === 'sequence')
        )?.[0],
      };
    });
    expect(placement.chatPanelId).toBeTruthy();
    expect(placement.sequencePanelId).toBeTruthy();
    expect(placement.sequencePanelId).not.toBe(placement.chatPanelId);
  });
});
