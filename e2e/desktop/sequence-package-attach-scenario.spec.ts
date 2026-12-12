import { test, expect } from './scenario-fixtures';

const REFERENCE_PATH = '/mock/test/workspace/sequence-package-attach/sequences/pUC19/pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:package-attach-puc19';

test.describe('sequence package attach DevPanel scenario', () => {
  test('the Alignments group lists the one-click attach preset', async ({ desktopPage }) => {
    await desktopPage.getByTestId('dev-scenarios-button').click();
    const preset = desktopPage.getByTestId('devpanel-sequence-package-attach-two-clones');
    await expect(preset).toBeVisible();
    await expect(preset).toContainText('sequencePackageAttachTwoClones');
    await expect(preset).toContainText('clone-1-2.fasta');
  });

  test('Alignments drawer shows clone-1 and clone-1-2 once tracks exist', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: DOCUMENT_ID,
            label: 'pUC19.gb',
            sequenceDocument: { kind: 'catalog-sequence', entityId: DOCUMENT_ID },
          },
        ],
        activeTabIndex: 0,
      },
      sequences: {
        [DOCUMENT_ID]: {
          id: DOCUMENT_ID,
          name: 'pUC19',
          sequence: 'ACGT'.repeat(50),
          length: 200,
          circular: true,
          annotations: [],
        },
      },
      sequenceSources: { [DOCUMENT_ID]: { sourcePath: REFERENCE_PATH, name: 'pUC19' } },
      alignment: {
        documentId: DOCUMENT_ID,
        sourcePath: REFERENCE_PATH,
        isStale: false,
        activeSessionId: 'e2e-2229-attached',
        sessions: [
          {
            id: 'e2e-2229-attached',
            name: 'E2E-2229 attached clones',
            mode: 'one-per-clone',
            tracks: [
              {
                id: 'track-clone-1',
                queryPath:
                  '/mock/test/workspace/sequence-package-attach/sequences/pUC19/contents/clone-1.fasta',
                label: 'clone-1',
                alignment: {
                  alignedReference: 'ACGT',
                  alignedQuery: 'ACGT',
                  identity: 100,
                  coverageStart: 1,
                  coverageEnd: 4,
                  algorithm: 'minimap2',
                },
                status: 'pass',
              },
              {
                id: 'track-clone-1-2',
                queryPath:
                  '/mock/test/workspace/sequence-package-attach/sequences/pUC19/contents/clone-1-2.fasta',
                label: 'clone-1-2',
                alignment: {
                  alignedReference: 'ACGT',
                  alignedQuery: 'ACCT',
                  identity: 99.4,
                  coverageStart: 1,
                  coverageEnd: 4,
                  algorithm: 'minimap2',
                },
                status: 'variants',
              },
            ],
          },
        ],
      },
    });

    await desktopPage.getByTestId('toolbar-alignments').click();
    const rows = desktopPage.getByTestId('alignment-clone-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-track-label', 'clone-1');
    await expect(rows.nth(1)).toHaveAttribute('data-track-label', 'clone-1-2');
  });
});
