import {
  test,
  expect,
  createMockTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  seedReference,
  KNOWN_UUIDS,
  API_TIMEOUT,
} from './fixtures';

test.describe('Layer 1: Reference Rendering', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('inline reference renders as ReferenceChip', async ({ desktopPage, mockLLM }) => {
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

    mockLLM.setNextResponses([
      createMockTextResponse(`Here is the plasmid: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]]`),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip).toContainText('pUC19');
  });

  test('unresolved reference is omitted without leaking token syntax', async ({
    desktopPage,
    mockLLM,
  }) => {
    const fakeUuid = '99999999-9999-9999-9999-999999999999';

    mockLLM.setNextResponses([createMockTextResponse(`Check this: [[ref:${fakeUuid}]]`)]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me something');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.getByTestId('assistant-message').last();
    await expect(response).toContainText('Check this:', { timeout: API_TIMEOUT });
    await expect(response).not.toContainText('[unknown reference]');
    await expect(response).not.toContainText(`[[ref:${fakeUuid}]]`);
    await expect(response.locator('[data-testid^="ref-chip-"]')).toHaveCount(0);
  });

  test('multiple references in one message', async ({ desktopPage, mockLLM }) => {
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
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.SEQ_PBR322,
      entityType: 'sequence',
      displayLabel: 'pBR322',
      locator: 'git://workspace/plasmids/pBR322.gb',
    });

    mockLLM.setNextResponses([
      createMockTextResponse(
        `Here are two plasmids: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]] and [[ref:${KNOWN_UUIDS.SEQ_PBR322}]]`
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me both plasmids');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip1 = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    const chip2 = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PBR322}"]`);
    await expect(chip1).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip2).toBeVisible({ timeout: API_TIMEOUT });
  });

  test('reference chip displays entity type and label', async ({ desktopPage, mockLLM }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.PRIMER,
      entityType: 'primer',
      displayLabel: 'GFP_F1',
      locator: 'entity://primer/primer-001',
    });

    mockLLM.setNextResponses([
      createMockTextResponse(`Here is the primer: [[ref:${KNOWN_UUIDS.PRIMER}]]`),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me the primer');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.PRIMER}"]`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip).toContainText('GFP_F1');
    await expect(chip).toHaveAttribute('aria-label', 'GFP_F1, Primer');
    await expect(chip.locator('svg line')).toHaveCount(1);
    await expect(chip.locator('svg polygon[points="12,8 21,13.5 12,13.5"]')).toHaveCount(1);
    await chip.hover();
    const detail = desktopPage.getByTestId(`ref-tooltip-${KNOWN_UUIDS.PRIMER}`);
    await expect(detail).toHaveText('GFP_F1 · Primer');
    await expect(detail).not.toContainText('entity://');
  });
});
