import { seedSequenceDocument } from './helpers/sequence-documents';
import { readCreateReferenceApprovalPolicy } from './helpers/reference-approval-policy';
import {
  openSavedReferenceMessage,
  savedSequenceReference,
} from './helpers/saved-reference-message';
import {
  test,
  expect,
  createMockTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  KNOWN_UUIDS,
  API_TIMEOUT,
  approvePendingToolMutation,
  createMockToolResponse,
  getReferencesFromDB,
  seedReference,
} from './fixtures';

test.describe('Layer 1: Reference Rendering', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('a completed create_reference tool call attaches its reference to the new reply', async ({
    desktopPage,
    mockLLM,
  }) => {
    const documentId = await seedSequenceDocument(
      desktopPage,
      '/mock/test/workspace/plasmids/pUC19.gb'
    );
    mockLLM.setNextResponses([
      createMockToolResponse(
        [
          {
            name: 'create_reference',
            input: {
              entityType: 'sequence',
              displayLabel: 'pUC19',
              documentId,
            },
          },
        ],
        'Here is the plasmid.'
      ),
    ]);
    await expandAIPanel(desktopPage);
    const approvalRequired = await readCreateReferenceApprovalPolicy(desktopPage);
    await sendAIMessage(desktopPage, 'Show me pUC19');
    if (approvalRequired) await approvePendingToolMutation(desktopPage, 'create_reference');
    await mockLLM.waitForIdle();
    const reference = (await getReferencesFromDB(desktopPage)).find(
      (row) => row.locator === documentId
    );
    expect(reference).toBeDefined();
    const chip = desktopPage.getByTestId(`ref-chip-${reference!.id}`);
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip).toHaveAccessibleName('pUC19, Sequence');
  });

  test('unresolved reference is omitted without leaking token syntax', async ({
    desktopPage,
    mockLLM,
  }) => {
    await seedReference(desktopPage, savedSequenceReference);
    const fakeUuid = '99999999-9999-9999-9999-999999999999';

    mockLLM.setNextResponses([
      createMockTextResponse(
        `Check this: [[ref:${fakeUuid}]] [[ref:${savedSequenceReference.id}]]`
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me something');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const response = desktopPage.getByTestId('assistant-message').last();
    await expect(response).toContainText('Check this:', { timeout: API_TIMEOUT });
    await expect(response).not.toContainText('[unknown reference]');
    await expect(response).not.toContainText(`[[ref:${fakeUuid}]]`);
    await expect(response).not.toContainText(`[[ref:${savedSequenceReference.id}]]`);
    await expect(response.locator('[data-testid^="ref-chip-"]')).toHaveCount(0);
  });

  test('multiple references in one message', async ({ desktopPage }) => {
    await openSavedReferenceMessage(desktopPage, [
      savedSequenceReference,
      {
        id: KNOWN_UUIDS.SEQ_PBR322,
        entityType: 'sequence',
        displayLabel: 'pBR322',
        locator: 'git://workspace/plasmids/pBR322.gb',
      },
    ]);

    const chip1 = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    const chip2 = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PBR322}"]`);
    await expect(chip1).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip2).toBeVisible({ timeout: API_TIMEOUT });
  });

  test('reference chip displays entity type and label', async ({ desktopPage }) => {
    await openSavedReferenceMessage(desktopPage, [
      {
        id: KNOWN_UUIDS.PRIMER,
        entityType: 'primer',
        displayLabel: 'GFP_F1',
        locator: 'entity://primer/primer-001',
      },
    ]);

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
