import { expect, test } from './base-fixtures';

test('@evidence a FASTA-only indexed genome opens in the indexed viewer', async ({
  desktopPage,
}) => {
  await desktopPage.evaluate(() => {
    const runtime = window as unknown as {
      __canvasStore?: { setState: (state: unknown) => void };
      __workspaceStore?: { setState: (state: unknown) => void };
      __mockUtils?: {
        setMockFileContent: (path: string, content: string | Uint8Array) => void;
      };
    };
    if (!runtime.__canvasStore || !runtime.__workspaceStore || !runtime.__mockUtils) {
      throw new Error('browser indexed-genome mocks are unavailable');
    }

    runtime.__mockUtils.setMockFileContent('/mock/reference/chrT.fa', '>chrT\nACGTACGT\n');
    runtime.__mockUtils.setMockFileContent('/mock/reference/chrT.fa.fai', 'chrT\t8\t6\t8\t9\n');
    runtime.__workspaceStore.setState({
      folders: [{ path: '/mock/reference', name: 'reference', addedAt: 1 }],
      selectedPath: '/mock/reference/chrT.fa',
      isLoading: false,
    });

    const manifest = {
      chrom: 'chrT',
      fastaPath: '/mock/reference/chrT.fa',
      faiPath: '/mock/reference/chrT.fa.fai',
      gffPath: null,
      tbiPath: null,
      length: 8,
      circular: false,
    };
    runtime.__canvasStore.setState({
      panels: {
        main: {
          id: 'main',
          tabs: [
            {
              id: 'e2e2979-fasta-only',
              type: 'sequence',
              entityId: '/mock/reference/chrT.fa',
              label: 'chrT',
              loadStatus: 'indexed',
              indexedGenome: {
                sourcePath: '/mock/reference/chrT.fa',
                workspaceRoot: '/mock/reference',
                sourceExt: 'fa',
                chrom: 'chrT',
                manifest,
                metadata: { length: 8, circular: false, featureCount: 0 },
                indexedAt: 1,
                scope: { kind: 'all' },
                bamTracks: [],
              },
            },
          ],
          activeTabId: 'e2e2979-fasta-only',
        },
      },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
      oversizeScanComplete: true,
    });
  });

  await expect(desktopPage.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 15_000 });
  await expect(desktopPage.getByTestId('indexed-genome-identity')).toContainText('chrT', {
    timeout: 15_000,
  });
  await expect(desktopPage.getByText(/Couldn.t open/)).toHaveCount(0);
});
