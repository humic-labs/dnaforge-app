import { expect, test } from './base-fixtures';

test('@evidence Mutation Navigator waits for indexed coordinate readiness', async ({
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
      throw new Error('browser indexed-assembly mocks are unavailable');
    }

    runtime.__mockUtils.setMockFileContent('/mock/reference/contig.fa', '>contig\nACGT\n');
    runtime.__mockUtils.setMockFileContent('/mock/reference/contig.fa.fai', 'contig\t4\t8\t4\t5\n');
    runtime.__workspaceStore.setState({
      folders: [{ path: '/mock/reference', name: 'reference', addedAt: 1 }],
      selectedPath: '/mock/reference/contig.fa',
      isLoading: false,
    });

    const manifest = {
      chrom: 'contig',
      fastaPath: '/mock/reference/contig.fa',
      faiPath: '/mock/reference/contig.fa.fai',
      gffPath: null,
      tbiPath: null,
      length: 4,
      circular: false,
    };
    runtime.__canvasStore.setState({
      panels: {
        main: {
          id: 'main',
          tabs: [
            {
              id: 'e2e2797-indexed-assembly',
              type: 'sequence',
              entityId: 'assembly:e2e2797',
              sequenceDocument: {
                kind: 'indexed-sequence',
                documentId: 'assembly:e2e2797',
              },
              label: 'E2E-2797 reference',
              loadStatus: 'indexed',
              indexedGenome: {
                sourcePath: '/mock/reference/contig.fa',
                workspaceRoot: '/mock/reference',
                sourceExt: 'fa',
                chrom: 'contig',
                manifest,
                metadata: { length: 4, circular: false, featureCount: 0 },
                indexedAt: 1,
                assembly: {
                  assemblyId: 'e2e2797',
                  displayName: 'E2E-2797 reference',
                  chromosomes: [
                    {
                      chrom: 'contig',
                      displayName: 'contig',
                      length: 4,
                      manifest,
                    },
                  ],
                },
                assemblySourceReadiness: 'pending',
                assemblyAnnotationProductsReadiness: 'pending',
                assemblySearchReadiness: 'pending',
                scope: { kind: 'all' },
                bamTracks: [],
              },
            },
          ],
          activeTabId: 'e2e2797-indexed-assembly',
        },
      },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
      oversizeScanComplete: true,
    });
  });

  const open = desktopPage.getByTestId('open-mutation-navigator');
  await expect(open).toBeVisible({ timeout: 10_000 });
  await expect(open).toHaveText('Mutations');
  await expect(open).toBeDisabled();
  await expect(desktopPage.getByText('Source pending', { exact: true })).toBeVisible();
  await expect(desktopPage.getByTestId('mutation-navigator')).toHaveCount(0);
});
