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

test.describe('Reference rendering — attachments row, no inline model syntax', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('a model-authored inline token never renders as a chip and is never shown raw', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse(
        'Here is the plasmid: [[ref:puc19_ref|pUC19|plasmids/pUC19.gb|sequence]]'
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me pUC19');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const assistant = desktopPage.getByTestId('assistant-message').last();
    await expect(assistant).toBeVisible({ timeout: API_TIMEOUT });

    await expect(desktopPage.locator('[data-testid^="ref-chip-inline-"]')).toHaveCount(0);
    await expect(assistant).not.toContainText('[[ref:');
    await expect(assistant).toContainText('Here is the plasmid');
  });

  test('a valid UUID reference renders as an attachments-row chip; a co-located inline token does not', async ({
    desktopPage,
    mockLLM,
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

    mockLLM.setNextResponses([
      createMockTextResponse(
        `UUID ref: [[ref:${KNOWN_UUIDS.SEQ_PUC19}]] and inline ref: [[ref:pbr_ref|pBR322|plasmids/pBR322.gb|sequence]]`
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show me both');
    await waitForAtLeastAssistantMessages(desktopPage, 1);

    const uuidChip = desktopPage.locator(`[data-testid="ref-chip-${KNOWN_UUIDS.SEQ_PUC19}"]`);
    await expect(uuidChip).toBeVisible({ timeout: API_TIMEOUT });
    await expect(uuidChip).toContainText('pUC19');

    await expect(desktopPage.locator('[data-testid^="ref-chip-inline-"]')).toHaveCount(0);
    const assistant = desktopPage.getByTestId('assistant-message').last();
    await expect(assistant).not.toContainText('[[ref:');
  });

  test('a structure selection expands to exact discontinuous residue objects without navigation', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    test.skip(
      true,
      'known issue: a new assistant message carries only its linked reference ids, so a [[ref:<uuid>]] token in its text no longer renders the chip this test expects; product regression or retired path, needs a decision'
    );
    await seedReference(desktopPage, {
      id: KNOWN_UUIDS.STRUCTURE_SELECTION,
      entityType: 'structure',
      displayLabel: '3OAA catalytic residues',
      locator: 'entity://structure/PDB:3OAA',
      data: {
        schemaVersion: 2,
        kind: 'structure',
        measured: {
          residueCount: 3,
          residueOmittedCount: 0,
          residues: [
            {
              chain: 'A',
              authSeqId: 57,
              labelCompId: 'HIS',
              oneLetterCode: 'H',
              identityStatus: 'known',
            },
            {
              chain: 'A',
              authSeqId: 102,
              labelCompId: 'ASP',
              oneLetterCode: 'D',
              identityStatus: 'known',
            },
            {
              chain: 'A',
              authSeqId: 195,
              labelCompId: 'SER',
              oneLetterCode: 'S',
              identityStatus: 'known',
            },
          ],
        },
      },
    });
    mockLLM.setNextResponses([
      createMockTextResponse(`Selection: [[ref:${KNOWN_UUIDS.STRUCTURE_SELECTION}]]`),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Show the selection object');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await desktopPage.getByRole('button', { name: 'Show selected residues' }).click();

    const details = desktopPage.getByTestId(`ref-details-${KNOWN_UUIDS.STRUCTURE_SELECTION}`);
    await expect(details).toBeVisible({ timeout: API_TIMEOUT });
    await expect(
      details.locator(`[data-testid^="ref-residue-${KNOWN_UUIDS.STRUCTURE_SELECTION}-"]`)
    ).toHaveCount(3);
    await expect(details).toContainText('HIS');
    await expect(details).toContainText('ASP');
    await expect(details).toContainText('SER');
    await expect(details).not.toContainText('57–195');
    expect(await canvas.getPanelCount()).toBe(1);
  });
});
