import { test, expect } from './evidence-fixtures';

test('@evidence indexed assembly exposes source-first workflow attachment', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await desktopPage.evaluate(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (
        String(input).includes('/external/ucsc/tracks/catalog') ||
        String(input).includes('/external/ucsc/tracks/search')
      ) {
        return new Response(
          JSON.stringify({
            tracks: [
              {
                track: 'knownGene',
                short_label: 'Known Genes',
                long_label: 'UCSC Known Genes',
                group: 'genes',
                type: 'bigGenePred',
                scientific_kind: 'transcript',
                format_id: 'bigbed',
                source_kind: 'ucsc-native',
              },
              {
                track: 'cpgIslandExt',
                short_label: 'CpG Islands',
                long_label: 'CpG Islands',
                group: 'regulation',
                type: 'bed 4 +',
                scientific_kind: 'interval',
                format_id: 'ucsc-native',
                source_kind: 'ucsc-native',
              },
              {
                track: 'wgEncodeReg4Epigenetics_ENCFF230LAU',
                short_label: 'ENCSR109DTU Signal',
                long_label: 'CpG-stimulated DNase signal',
                group: 'regulation',
                type: 'bigWig',
                scientific_kind: 'quantitative',
                format_id: 'bigwig',
                source_kind: 'ucsc-native',
                big_data_url: 'https://encode-public.s3.amazonaws.com/ENCFF230LAU.bigWig',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return nativeFetch(input, init);
    };
    const runtime = window as unknown as {
      __canvasStore?: { setState: (state: unknown) => void };
      __workspaceStore?: { setState: (state: unknown) => void };
      __mockUtils?: {
        setMockFileContent: (path: string, content: string | Uint8Array) => void;
      };
    };
    const store = (
      window as unknown as {
        __canvasStore?: { setState: (state: unknown) => void };
      }
    ).__canvasStore;
    if (!store) throw new Error('__canvasStore not exposed in browser mode');
    if (!runtime.__workspaceStore || !runtime.__mockUtils) {
      throw new Error('browser workspace mocks are unavailable');
    }

    runtime.__mockUtils.setMockFileContent('/mock/grch38/chr11.fa', '>chr11\nACGT\n');
    runtime.__mockUtils.setMockFileContent('/mock/grch38/chr11.fa.fai', 'chr11\t4\t7\t4\t5\n');
    runtime.__workspaceStore.setState({
      folders: [{ path: '/mock/grch38', name: 'grch38', addedAt: 1 }],
      selectedPath: '/mock/grch38/chr11.fa',
      isLoading: false,
    });

    const chr11Manifest = {
      chrom: 'chr11',
      fastaPath: '/mock/grch38/chr11.fa',
      faiPath: '/mock/grch38/chr11.fa.fai',
      gffPath: null,
      tbiPath: null,
      length: 135_086_622,
      circular: false,
    };
    store.setState({
      panels: {
        main: {
          id: 'main',
          tabs: [
            {
              id: 'e2e2241-indexed-assembly',
              type: 'sequence',
              entityId: 'assembly:grch38',
              sequenceDocument: {
                kind: 'indexed-sequence',
                documentId: 'assembly:grch38',
              },
              label: 'GRCh38',
              loadStatus: 'indexed',
              indexedGenome: {
                sourcePath: '/mock/grch38/chr11.fa',
                workspaceRoot: '/mock/grch38',
                sourceExt: 'fa',
                chrom: 'chr11',
                manifest: chr11Manifest,
                metadata: {
                  length: 135_086_622,
                  circular: false,
                  featureCount: 0,
                },
                indexedAt: 1,
                assembly: {
                  assemblyId: 'grch38',
                  displayName: 'GRCh38',
                  chromosomes: [
                    {
                      chrom: 'chr11',
                      displayName: 'chr11',
                      length: 135_086_622,
                      manifest: chr11Manifest,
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
          activeTabId: 'e2e2241-indexed-assembly',
        },
      },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
      oversizeScanComplete: true,
    });
  });

  await expect(desktopPage.getByTestId('track-gutter-add')).toBeVisible({ timeout: 10_000 });
  await desktopPage.getByTestId('track-gutter-add').dispatchEvent('click');
  const dialog = desktopPage.getByRole('dialog', { name: 'Add data' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('tab')).toHaveCount(6);
  await expect(dialog.getByTestId('add-data-files-tab')).toHaveText('Your files');
  await expect(dialog.getByRole('tab', { name: 'Remote cluster' })).toBeVisible();
  await expect(dialog).not.toContainText('Attach data to');
  await dialog.getByLabel('Search public genomic data').fill('cpg');
  const intervalFilter = dialog.getByTestId('ucsc-facet-scientificKind-interval');
  await expect(intervalFilter).toBeVisible();
  await intervalFilter.click();
  await expect(dialog.getByTestId('ucsc-track-result-cpgIslandExt')).toBeVisible();
  await expect(
    dialog.getByTestId('ucsc-track-result-wgEncodeReg4Epigenetics_ENCFF230LAU')
  ).toHaveCount(0);
  const publicBounds = await dialog.boundingBox();
  expect(publicBounds).not.toBeNull();

  await dialog.getByTestId('add-data-files-tab').click();
  await expect(dialog).toContainText('BAM, CRAM, BigWig');
  await expect(dialog).toContainText('.dnaforge-tracks.json');
  await expect(dialog.getByTestId('add-data-files-choose')).toHaveText('Choose files…');
  expect(await dialog.boundingBox()).toEqual(publicBounds);

  await dialog.getByTestId('add-track-link-toggle').click();
  await expect(dialog.getByLabel('Indexed track URL')).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(publicBounds);

  await dialog.getByRole('tab', { name: 'Remote cluster' }).click();
  await expect(dialog.getByTestId('add-track-remote-panel')).toContainText(
    'Login is independent of choosing files'
  );
  await expect(dialog.getByRole('button', { name: 'Manage Remote hosts' })).toBeVisible();
  await dialog.getByText('Ordinary SSH command', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Copy SSH command' })).toBeVisible();
  const connectRemote = dialog.getByRole('button', { name: 'Connect and attach' });
  await expect(connectRemote).toBeDisabled();
  await dialog.getByLabel('SSH target').fill('lab-hpc');
  await dialog.getByLabel('Remote alignment path').fill('/project/run/sample.bam');
  await expect(connectRemote).toBeEnabled();
  await dialog.getByLabel('Remote index path').fill('/project/run/sample.bam.bai');
  await expect(dialog).toContainText('Run any institution-required setup');
  await dialog.screenshot({ path: `${evidenceScreenshotDir}/remote-cluster-source.png` });
  expect(await dialog.boundingBox()).toEqual(publicBounds);

  await dialog.getByRole('tab').first().click();
  await dialog.getByTestId('ucsc-catalog-facets-clear-all').click();
  const signal = dialog.getByTestId('ucsc-track-result-wgEncodeReg4Epigenetics_ENCFF230LAU');
  await expect(signal).toBeVisible();

  let releaseAdmission!: () => void;
  let markAdmissionReached!: () => void;
  let markAdmissionHandled!: () => void;
  const admissionGate = new Promise<void>((resolve) => {
    releaseAdmission = resolve;
  });
  const admissionReached = new Promise<void>((resolve) => {
    markAdmissionReached = resolve;
  });
  const admissionHandled = new Promise<void>((resolve) => {
    markAdmissionHandled = resolve;
  });
  const admissionPattern = '**/external/ucsc/tracks/admit';
  await desktopPage.route(admissionPattern, async (route) => {
    markAdmissionReached();
    await admissionGate;
    await route.abort();
    markAdmissionHandled();
  });
  await signal.getByRole('button', { name: 'Add', exact: true }).click();
  await admissionReached;
  await expect(signal.getByRole('button', { name: 'Adding…' })).toBeDisabled();
  const close = dialog.getByRole('button', { name: 'Close data picker' });
  await expect(close).toBeEnabled();
  await close.click();
  await expect(dialog).toBeHidden();
  releaseAdmission();
  await admissionHandled;
  await desktopPage.unroute(admissionPattern);
});
