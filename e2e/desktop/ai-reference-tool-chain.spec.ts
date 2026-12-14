import {
  test,
  expect,
  createMockToolResponse,
  createMockTextResponse,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  getReferencesFromDB,
  assertSequenceTabLoaded,
  API_TIMEOUT,
} from './fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('Layer 3: Full Tool Chain', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('create_reference tool with documentId inserts DB row', async ({ desktopPage, mockLLM }) => {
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
        'Let me create a reference to pUC19.'
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Create a reference to pUC19');
    await mockLLM.waitForIdle();

    const refs = await getReferencesFromDB(desktopPage);
    expect(refs.length).toBeGreaterThanOrEqual(1);
    const ref = refs.find((r) => r.locator === documentId);
    expect(ref).toBeTruthy();
    expect(ref!.entity_type).toBe('sequence');
    expect(ref!.locator).toBe(documentId);
  });

  test('create_reference with locator param (non-file entities) still works', async ({
    desktopPage,
    mockLLM,
  }) => {
    await desktopPage.evaluate(async () => {
      const seed = window.__test!.seedNotebookPrimerArtifact;
      if (!seed) throw new Error('Canonical primer fixture owner is unavailable.');
      const result = await seed({
        artifactId: 'primer-001',
        workspaceRoot: '/mock/test/workspace',
        name: 'GFP_F1',
        sequence: 'ATGGTGAGCAAGGGCGAG',
      });
      if (result.registryEntityId !== 'primer-001')
        throw new Error('Canonical primer fixture identity changed.');
    });
    mockLLM.setNextResponses([
      createMockToolResponse(
        [
          {
            name: 'create_reference',
            input: {
              entityType: 'primer',
              displayLabel: 'GFP_F1',
              locator: 'entity://primer/primer-001',
            },
          },
        ],
        'Creating a primer reference.'
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Create a primer reference');
    await mockLLM.waitForIdle();

    const refs = await getReferencesFromDB(desktopPage);
    const ref = refs.find((r) => r.display_label === 'GFP_F1');
    expect(ref).toBeTruthy();
    expect(ref!.locator).toBe('entity://primer/primer-001');
  });

  test('two-turn flow: create reference then click opens loaded content', async ({
    desktopPage,
    mockLLM,
    canvas,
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
        'Creating reference...'
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Create a reference to pUC19');
    await mockLLM.waitForIdle();

    const refs = await getReferencesFromDB(desktopPage);
    const createdRef = refs.find((r) => r.locator === documentId);
    expect(createdRef).toBeTruthy();
    const uuid = createdRef!.id;

    mockLLM.setNextResponses([createMockTextResponse(`Here it is: [[ref:${uuid}]]`)]);

    await sendAIMessage(desktopPage, 'Now show me the reference');
    await waitForAtLeastAssistantMessages(desktopPage, 2);

    const chip = desktopPage.locator(`[data-testid="ref-chip-${uuid}"]`).last();
    await expect(chip).toBeVisible({ timeout: API_TIMEOUT });
    await expect(chip).toContainText('pUC19');

    await chip.click();
    await expect(canvas.getTabByLabel('pUC19')).toBeVisible({
      timeout: API_TIMEOUT,
    });
    await assertSequenceTabLoaded(desktopPage);
  });
});
