import { test, expect } from './scenario-fixtures';
import { buildSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';

test.describe('File handling settings @scenario @evidence', () => {
  test('shows factual handlers and changes only the selected family', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      fileAssociations: {
        openSettings: true,
        handlerStatuses: [
          {
            familyId: 'genbank',
            state: 'other',
            handlerName: 'Preview',
            handlerPath: '/System/Applications/Preview.app',
            defaultAction: 'native',
            detail: null,
          },
          {
            familyId: 'snapgene',
            state: 'other',
            handlerName: 'SnapGene',
            handlerPath: '/Applications/SnapGene.app',
            defaultAction: 'native',
            detail: null,
          },
        ],
      },
    });

    await expect(desktopPage.getByTestId('settings-panel')).toBeVisible();
    await desktopPage.getByTestId('settings-nav-file-handling').click();
    const genbank = desktopPage.getByTestId('file-handler-genbank');
    const snapgene = desktopPage.getByTestId('file-handler-snapgene');
    await expect(genbank).toContainText('.gb, .gbk, .gbff, .genbank');
    await expect(genbank).toContainText('Default: Preview');
    await expect(snapgene).toContainText('Default: SnapGene');
    await expect(snapgene).toContainText('format compatibility is under review');
    await expect(snapgene).not.toContainText('E2E-1132');
    await expect(genbank.getByTestId('file-handler-preview-genbank')).toBeVisible();

    await genbank.getByRole('button', { name: 'Make DNAForge default' }).click();

    await expect(genbank).toContainText('DNAForge is default');
    await expect(snapgene).toContainText('Default: SnapGene');
    await expect(desktopPage.getByTestId('toast-success')).toContainText(
      'DNAForge is now the default app for GenBank files.'
    );
  });

  test('shows a Quick Look sequence as read-only and opens the embedded import picker', async ({
    desktopPage,
    applyScenario,
  }) => {
    const packageId = 'browser-quick-look-puc19';
    const productPath = '/browser-quick-look/pUC19.gb/pUC19.gb';
    const sourcePath = '/Users/scientist/Downloads/pUC19.gb';
    const quickLookSource = {
      sourcePath,
      sourceFileName: 'pUC19.gb',
      familyId: 'genbank' as const,
      contentHash: 'browser-evidence',
      packageRoot: '/browser-quick-look/pUC19.gb',
      productPath,
      records: [
        {
          recordId: 'browser-quick-look-puc19',
          ordinal: 0,
          displayName: 'pUC19',
          sequenceLength: 200,
          circular: true,
          productPath,
        },
      ],
    };
    const packageDocument = buildSequencePackageDocument({
      id: packageId,
      name: 'pUC19',
      product: { file: 'pUC19.gb', topology: 'circular' },
    });
    await applyScenario({
      files: {
        [`${quickLookSource.packageRoot}/.forge/plasmid.json`]: JSON.stringify(packageDocument),
        [productPath]:
          'LOCUS       pUC19       200 bp    DNA     circular\nORIGIN\n        1 acgt\n//\n',
      },
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: packageId,
            label: 'pUC19.gb',
            readOnly: true,
            quickLookSource,
            sequenceDocument: {
              kind: 'managed-sequence',
              packageId,
              packageRoot: quickLookSource.packageRoot,
            },
          },
        ],
      },
      sequences: {
        [packageId]: {
          id: 'quick-look-puc19',
          name: 'pUC19',
          sequence: 'ACGT'.repeat(50),
          length: 200,
          circular: true,
          annotations: [],
        },
      },
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'Research' }],
      },
    });

    const infoBar = desktopPage.getByTestId('sequence-info-bar');
    await expect(desktopPage.getByTestId('sequence-info-path')).toHaveText('Quick Look / pUC19');
    await expect(infoBar).toContainText('Read Only');
    await expect(infoBar).toContainText('Import to Edit');
    await expect(infoBar).not.toContainText(sourcePath);
    await expect(infoBar).not.toContainText(productPath);
    await expect(desktopPage.getByTestId('sequence-info-bar')).toHaveCount(1);
    await desktopPage.getByTestId('quick-look-import-button').click();

    const dialog = desktopPage.getByTestId('quick-look-import-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading')).toHaveText('Import to Edit');
    await expect(dialog.getByText('Choose where DNAForge should create')).toBeVisible();
    await expect(dialog.getByTestId('dest-new-workspace')).toBeVisible();
    await expect(dialog.getByText('Research')).toBeVisible();
    await expect(dialog.getByTestId('dest-registry')).toHaveCount(0);
    await expect(dialog.getByTestId('quick-look-import-confirm')).toBeDisabled();
  });
});
