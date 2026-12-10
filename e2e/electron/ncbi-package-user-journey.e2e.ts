// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';

import {
  cacheHasPreparedBgzfGzipIndex,
  cacheHasPreparedFastaIndex,
  createNcbiDatasetsReferenceFixture,
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  createUnindexedBamFixture,
  recursiveFileNames,
  snapshotDirectory,
  snapshotFileTree,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import {
  isPositiveCoverageAndExactReads,
  readImportedBamLane,
  readPileupTruth,
} from './custom-reference-import/pileup-payload';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import { waitForViewerAlive } from './indexed-view/harness';
import type { useCanvasStore } from '../../apps/desktop/src/features/canvas/store';
import { normalizeIndexedViewportForPersistence } from '../../apps/desktop/src/features/sequence/indexed-viewport-command';
import type {
  ActivePixiLinearRendererOperationSnapshot,
  WebGLSnapshot,
} from '../../packages/core/genome-renderer/src/webgl-registry';

const ENABLED = process.env.WAYPOINT_NCBI_REFERENCE_JOURNEY_E2E === '1';
const READ_COUNT = 36;
const READ_LENGTH_BP = 100;
const READ_START_BP = 8_200;
const COLD_IMPORT_BUDGET_MS = 30_000;

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
  readonly referenceCacheRoot: string;
  readonly runtimeErrors: RuntimeErrors;

  readonly shellReadyAt: number;
}

interface RuntimeErrors {
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly failedRequests: string[];
  readonly errorResponses: string[];
  readonly errorResponseDetails: string[];
  readonly coverageOperationRequests: string[];
  readonly coverageOperationResponses: string[];
  readonly pendingResponseCaptures: Promise<void>[];
}

interface AnnotationPresentationTruth {
  readonly visibleInstanceCount: number;
  readonly genomeLength: number;
  readonly genomeFeatureCount: number;
  readonly selectedIdsSize: number;
  readonly annotationSearchFocus: {
    readonly trackId?: string;
    readonly canonicalIdentity?: string;
    readonly presentation?: string;
  } | null;
  readonly viewportRange: readonly [number, number] | null;
  readonly drawnFeatureCount: number;
  readonly prepackedVisibleInstanceCount: number;
  readonly visibleOwnerCount: number;
  readonly annotationSearchFocusMaskDrawCount: number;
  readonly annotationSearchFocusPrimitiveDrawCount: number;
  readonly annotationSearchFocusResolvedTrackId: string | null;
  readonly annotationSearchFocusResolvedCanonicalIdentity: string | null;
  readonly annotationSearchFocusPresentationLane: number | null;
  readonly frameCircuitCount: number;
}

interface PreparedAnnotationProductTruth {
  readonly availableTypes: readonly string[];
  readonly visibleTypes: readonly string[];
  readonly selectedSetPrepared: boolean;
  readonly selectedBroadSetInteractive: boolean;
  readonly defaultTrackDetailStatus: string | null;
  readonly defaultTrackDetailError: string | null;
  readonly preparationFailureVisible: boolean;
}

test.describe('NCBI package reference journeys', () => {
  test.describe.configure({ retries: 0 });
  test.skip(
    !ENABLED,
    'opt-in: WAYPOINT_NCBI_REFERENCE_JOURNEY_E2E=1 (native indexer + real sidecar)'
  );
  test.setTimeout(4 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('opens one multi-contig NCBI ZIP, searches rendered annotations, and paints an unindexed BAM', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'ncbi-reference-package-journey' });
    const reference = createNcbiDatasetsReferenceFixture(workspace.dir);
    const bam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'raw-bam-source',
      fileStem: 'chromosome-beta-reads',
      contigs: reference.contigs,
      readContig: reference.contigs[1].sourceSeqId,
      readStartBp: READ_START_BP,
      readCount: READ_COUNT,
      readLengthBp: READ_LENGTH_BP,
    });
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace);
      const activeJourney = journey;
      const runtimeErrors = journey.runtimeErrors;
      await installOpenDialogQueue(journey.app, [[reference.zipPath], [bam.bamPath]]);

      const progressTexts = await observeReferencePreparationProgress(journey.page);
      await expect(journey.page.getByTestId('indexed-genome-tab')).toHaveCount(0);
      await journey.page.getByTestId('reference-picker-open').click();
      const referenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      const coldImportStartedAt = Date.now();
      await addReferenceModal.getByTestId('reference-import-browse').click();

      const indexedTab = journey.page.getByTestId('indexed-genome-tab');
      const importError = journey.page.getByTestId('reference-import-error');
      await expect
        .poll(
          async () => {
            if (await indexedTab.isVisible().catch(() => false)) return 'ready';
            if (await importError.isVisible().catch(() => false)) {
              return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
            }
            return 'preparing';
          },
          {
            timeout: 120_000,
            intervals: [100, 250, 500, 1_000],
            message: 'waiting for the real NCBI ZIP preparation to open or fail visibly',
          }
        )
        .toBe('ready');
      await expect(referenceLibrary).not.toBeVisible();
      await expect(importError).toHaveCount(0);
      expect(
        await progressTexts(),
        'the visible import status never exposed source inspection/indexing'
      ).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /Inspecting selected reference source|NCBI Datasets ZIP recognized/i
          ),
          expect.stringMatching(/Indexing reference sequence and annotations/i),
        ])
      );

      await expect(journey.page.getByTestId('indexed-genome-toolbar')).toBeVisible({
        timeout: 60_000,
      });
      const identity = journey.page.getByTestId('indexed-genome-identity');
      await expect(identity).toContainText(
        `${reference.totalLengthBp.toLocaleString('en-US')} bp`,
        {
          timeout: 60_000,
        }
      );
      await expect(identity).toContainText('Indexed');
      const viewerAlive = await waitForViewerAlive(journey.page, 60_000);
      if (!viewerAlive) {
        console.error(
          '[ncbi-reference-viewer-startup-timeout]',
          JSON.stringify(await readViewerStartupTruth(journey.page), null, 2)
        );
      }
      expect(
        viewerAlive,
        'the imported multi-contig assembly never produced a live WebGL frame'
      ).toBe(true);
      const coldImportToLiveViewerMs = Date.now() - coldImportStartedAt;
      expect(
        coldImportToLiveViewerMs,
        'the small local package must become interactively visible within the product budget'
      ).toBeLessThan(COLD_IMPORT_BUDGET_MS);

      const annotationCount = journey.page.getByTestId('indexed-genome-annotation-count');
      await waitForAnnotationReadiness({
        page: journey.page,
        referenceCacheRoot: journey.referenceCacheRoot,
        timeoutMs: 120_000,
      });
      await expect(annotationCount).not.toHaveText('0 annotations');
      await expect
        .poll(() => readPreparedAnnotationProductTruth(activeJourney.page), {
          timeout: 30_000,
          intervals: [50, 100, 250, 500],
          message: 'waiting for the bacterial CDS source to publish its compound CDS track',
        })
        .toMatchObject({
          availableTypes: expect.arrayContaining(['CDS']),
          visibleTypes: ['CDS'],
          preparationFailureVisible: false,
        });
      const definition = readPreparedDefinition(journey.referenceCacheRoot);
      expect(definition.contract).toBe('dnaforge-prepared-reference-definition.v3');
      expect(definition.members).toHaveLength(2);
      expect(definition.members.map((member) => [member.sourceSeqId, member.lengthBp])).toEqual(
        reference.contigs.map((contig) => [contig.sourceSeqId, contig.lengthBp])
      );
      expect(snapshotDirectory(reference.directory)).toEqual(reference.initialDirectorySnapshot);

      const findButton = journey.page.getByRole('button', {
        name: 'Find sequence or annotations',
      });
      await expect(findButton).toBeEnabled({ timeout: 120_000 });
      await findButton.click();
      const findBar = journey.page.getByTestId('findbar-shell');
      await expect(findBar).toBeVisible();
      const dnaMode = journey.page.getByRole('button', { name: 'Search mode: DNA bases' });
      if (await dnaMode.isVisible().catch(() => false)) await dnaMode.click();
      await expect(
        journey.page.getByRole('button', { name: 'Search mode: AA and features' })
      ).toBeVisible();
      await journey.page.getByLabel('Search pattern').fill(reference.searchableAnnotation);
      const annotationResult = journey.page
        .getByTestId('findbar-aa-result-row')
        .filter({ hasText: reference.searchableAnnotation })
        .first();
      await expect(annotationResult).toBeVisible({ timeout: 120_000 });
      await expect(annotationResult).toContainText(reference.searchableAnnotation);
      await expect(annotationResult).toContainText('←');
      console.log(
        '[ncbi-reference-search-row]',
        JSON.stringify(
          await annotationResult.evaluate((element) => ({
            tagName: element.tagName,
            role: element.getAttribute('role'),
            disabled: (element as HTMLButtonElement).disabled,
            matchIndex: element.getAttribute('data-match-index'),
            text: element.textContent?.replace(/\s+/g, ' ').trim() ?? '',
          }))
        )
      );
      await annotationResult.click();

      const secondContigOffset = reference.contigs[0].lengthBp;
      let lastAnnotationTruth: AnnotationPresentationTruth | null = null;
      try {
        await expect
          .poll(
            async () => {
              const truth = await readAnnotationPresentationTruth(activeJourney.page);
              lastAnnotationTruth = truth;
              return {
                ...truth,
                presentationReady:
                  truth.annotationSearchFocus?.trackId === reference.searchableAnnotationTrackId &&
                  Boolean(truth.annotationSearchFocus.canonicalIdentity) &&
                  truth.annotationSearchFocusMaskDrawCount > 0 &&
                  truth.annotationSearchFocusPrimitiveDrawCount > 0 &&
                  truth.annotationSearchFocusResolvedTrackId ===
                    truth.annotationSearchFocus.trackId &&
                  truth.annotationSearchFocusResolvedCanonicalIdentity ===
                    truth.annotationSearchFocus.canonicalIdentity &&
                  truth.viewportRange !== null &&
                  truth.viewportRange[0] > secondContigOffset &&
                  truth.viewportRange[1] <= reference.totalLengthBp,
              };
            },
            {
              timeout: 30_000,
              message: 'waiting for the searched hidden chromosome-B annotation to reveal',
            }
          )
          .toMatchObject({
            visibleInstanceCount: 1,
            genomeLength: reference.totalLengthBp,
            presentationReady: true,
            frameCircuitCount: 0,
          });
      } catch (error) {
        console.log(
          '[ncbi-reference-annotation-truth-timeout]',
          JSON.stringify(lastAnnotationTruth)
        );
        throw error;
      }
      const annotationTruth =
        lastAnnotationTruth ?? (await readAnnotationPresentationTruth(activeJourney.page));
      console.log('[ncbi-reference-annotation-truth]', JSON.stringify(annotationTruth));
      expect(annotationTruth.annotationSearchFocusMaskDrawCount).toBeGreaterThan(0);
      expect(annotationTruth.annotationSearchFocusPrimitiveDrawCount).toBeGreaterThan(0);
      expect(annotationTruth.annotationSearchFocusResolvedTrackId).toBe(
        reference.searchableAnnotationTrackId
      );
      expect(annotationTruth.annotationSearchFocusResolvedCanonicalIdentity).toBe(
        annotationTruth.annotationSearchFocus?.canonicalIdentity
      );
      expect(annotationTruth.annotationSearchFocusPresentationLane).toBeNull();
      expect(annotationTruth.viewportRange?.[0]).toBeGreaterThan(secondContigOffset);
      expect(annotationTruth.viewportRange?.[1]).toBeLessThanOrEqual(reference.totalLengthBp);
      const temporaryReveal = journey.page.getByTestId('track-gutter-temporary-annotation-reveal');
      await expect(temporaryReveal).toContainText(reference.searchableAnnotationTrackId);
      await expect(
        temporaryReveal.getByRole('button', {
          name: `Show ${reference.searchableAnnotationTrackId} track`,
        })
      ).toBeVisible();
      const addTrack = journey.page.getByTestId('track-gutter-add').first();
      await addTrack.scrollIntoViewIfNeeded();
      await addTrack.click();
      const bamDialog = journey.page.getByRole('dialog', { name: 'Add data' });
      await expect(bamDialog).toBeVisible();
      await bamDialog.getByTestId('add-data-files-tab').click();
      await bamDialog.getByTestId('add-data-files-choose').click();
      await waitForBamImportSuccess(bamDialog.getByTestId('add-bam-track-notice'), runtimeErrors);

      const dialogCalls = await readOpenDialogCalls(journey.app);
      expect(dialogCalls).toHaveLength(2);
      expect(dialogCalls[0]).toMatchObject({
        title: 'Add reference',
        properties: ['openFile', 'openDirectory'],
        returnedPaths: [reference.zipPath],
      });
      expect(dialogCalls[0]?.filters).toEqual([
        {
          name: 'Reference sequence or NCBI package',
          extensions: ['fa', 'fasta', 'fna', 'ffn', 'frn', 'gz', 'zip'],
        },
      ]);
      expect(dialogCalls[1]?.properties).toEqual(
        expect.arrayContaining(['openFile', 'multiSelections'])
      );
      expect(dialogCalls[1]?.returnedPaths).toEqual([bam.bamPath]);

      await expect
        .poll(() => readImportedBamLane(activeJourney.page, bam.bamPath), {
          timeout: 30_000,
          message: 'waiting for the real BAM lane contract',
        })
        .not.toBeNull();
      const lane = await readImportedBamLane(activeJourney.page, bam.bamPath);
      if (!lane?.indexPath) {
        throw new Error(`Imported BAM has no managed index: ${JSON.stringify(lane)}`);
      }
      expect(lane.assemblyId).toBe(definition.id);
      expect(existsSync(lane.indexPath)).toBe(true);
      const managedIndexRoot = join(journey.userData, 'alignment-index-cache');
      const relativeIndexPath = relative(managedIndexRoot, lane.indexPath);
      expect(
        !relativeIndexPath.startsWith('..') && !isAbsolute(relativeIndexPath),
        `${lane.indexPath} must be owned by the isolated app-data index cache`
      ).toBe(true);
      expect(snapshotDirectory(bam.directory)).toEqual(bam.initialDirectorySnapshot);
      expect(
        Number(
          execFileSync(
            'samtools',
            [
              'view',
              '-c',
              '-X',
              bam.bamPath,
              lane.indexPath,
              `${bam.readContig}:${bam.readStartBp}-${bam.readStartBp + 500}`,
            ],
            { encoding: 'utf8' }
          ).trim()
        )
      ).toBe(READ_COUNT);

      await bamDialog.getByRole('button', { name: 'Close data picker' }).click();
      await journey.page.getByTestId('indexed-genome-visible-viewer').scrollIntoViewIfNeeded();
      const globalReadStart = secondContigOffset + bam.readStartBp;
      await frameAssemblyLocusThroughVisibleControls(journey.page, globalReadStart - 150);

      await expect
        .poll(
          async () => {
            if (runtimeErrors.errorResponses.some((entry) => entry.includes('/tiles/alignment/'))) {
              await Promise.allSettled(runtimeErrors.pendingResponseCaptures);
              throw new Error(
                `alignment tile failed before pileup presentation: ${JSON.stringify(runtimeErrors.errorResponseDetails)}`
              );
            }
            return isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, lane.trackId),
              bam.readCount
            );
          },
          {
            timeout: 90_000,
            intervals: [250, 500, 1_000],
            message: 'waiting for positive coverage and exact chromosome-B reads',
          }
        )
        .toBe(true);
      const pileupTruth = await readPileupTruth(journey.page, lane.trackId);
      expect(pileupTruth.coverageSignalMaxDepth).toBeGreaterThan(0);
      expect(pileupTruth.rowsMeshRecordCount).toBe(READ_COUNT);
      await expect
        .poll(() => runtimeErrors.coverageOperationResponses, {
          timeout: 30_000,
          message: 'waiting for managed coverage operation admission',
        })
        .toEqual(expect.arrayContaining([expect.stringMatching(/^202 /)]));

      await journey.page.getByTestId('jobs-button').click();
      const jobs = journey.page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const coverageRows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Prepare alignment coverage' });
      await expect(coverageRows).toHaveCount(1);
      await expect(coverageRows.first()).toContainText('Completed', { timeout: 90_000 });

      expect(snapshotDirectory(reference.directory)).toEqual(reference.initialDirectorySnapshot);
      expect(snapshotDirectory(bam.directory)).toEqual(bam.initialDirectorySnapshot);
      assertNoRelevantRuntimeErrors(runtimeErrors);

      await expect
        .poll(() => recursiveFileNames(join(activeJourney.referenceCacheRoot, '.import-staging')), {
          timeout: 30_000,
          message: 'waiting for custom-reference private staging to be fully retired',
        })
        .toEqual([]);
      const cacheBeforeRestart = snapshotFileTree(activeJourney.referenceCacheRoot, {
        ignoreReferenceGenerationLeases: true,
      });
      const alignmentIndexBeforeRestart = snapshotFileTree(managedIndexRoot);
      const coverageCacheRoots = [
        join(activeJourney.userData, 'coverage-cache'),
        join(activeJourney.userData, 'coverage-pyramid-cache'),
      ] as const;
      const coverageCachesBeforeRestart = coverageCacheRoots.map((root) => ({
        root,
        files: snapshotFileTree(root, { ignoreAtomicTemporaryFiles: true }),
      }));
      expect(
        coverageCachesBeforeRestart.reduce(
          (count, snapshot) => count + Object.keys(snapshot.files).length,
          0
        ),
        'the real pileup produced no durable coverage-cache files'
      ).toBeGreaterThan(0);
      expect(
        coverageCachesBeforeRestart.reduce(
          (count, snapshot) =>
            count + Object.keys(snapshot.files).filter((path) => path.endsWith('.npy')).length,
          0
        ),
        'background preparation did not publish one durable coverage pyramid per BAM contig'
      ).toBe(reference.contigs.length);
      const savedCamera = { start0: globalReadStart - 150, end0: globalReadStart + 350 };
      expect(savedCamera.start0).toBeGreaterThan(secondContigOffset);
      expect(savedCamera.end0).toBeLessThan(reference.totalLengthBp);
      let cameraBeforeRestart = await readCameraRestorationTruth(activeJourney.page, lane.trackId);
      try {
        await expect
          .poll(
            async () => {
              cameraBeforeRestart = await readCameraRestorationTruth(
                activeJourney.page,
                lane.trackId
              );
              return cameraBeforeRestart;
            },
            {
              timeout: 30_000,
              intervals: [50, 100, 250],
              message:
                'waiting for the nondefault camera to be presented and persisted before close',
            }
          )
          .toMatchObject({
            viewport: savedCamera,
            storedViewport: savedCamera,
            source: { assemblyId: lane.assemblyId },
            currentSourceBound: true,
            currentRendererPresented: true,
            exactPileupOnCurrentRenderer: true,
          });
      } finally {
        await testInfo.attach('camera-before-full-restart.json', {
          body: JSON.stringify(cameraBeforeRestart, null, 2),
          contentType: 'application/json',
        });
      }
      const unavailableSourceDirectory = join(workspace.dir, 'downloaded-ncbi-source-unavailable');
      renameSync(reference.directory, unavailableSourceDirectory);
      expect(existsSync(reference.zipPath)).toBe(false);
      expect(snapshotDirectory(unavailableSourceDirectory)).toEqual(
        reference.initialDirectorySnapshot
      );
      const userData = activeJourney.userData;
      await restoreOpenDialog(activeJourney.app);
      await activeJourney.app.close();
      journey = null;

      const restartStartedAt = Date.now();
      journey = await launchJourneyApp(workspace, {
        userData,
        preserveRestoredTabs: true,
      });
      const restartedErrors = journey.runtimeErrors;
      await expect(journey.page.getByTestId('indexed-genome-tab')).toBeVisible({
        timeout: 30_000,
      });
      expect(
        await waitForViewerAlive(journey.page, 30_000),
        'the prepared assembly did not restore after a full Electron restart'
      ).toBe(true);
      await expect(journey.page.getByTestId('indexed-genome-annotation-count')).toHaveAttribute(
        'data-count-state',
        'ready',
        { timeout: 30_000 }
      );
      await expect(
        journey.page.getByRole('button', { name: 'Find sequence or annotations' })
      ).toBeEnabled({ timeout: 30_000 });
      await expect
        .poll(() => readPreparedAnnotationProductTruth(journey!.page), {
          timeout: 30_000,
          intervals: [50, 100, 250, 500],
          message: 'waiting for the compound CDS annotation track after restart',
        })
        .toMatchObject({
          availableTypes: expect.arrayContaining(['CDS']),
          visibleTypes: ['CDS'],
          selectedSetPrepared: true,
          defaultTrackDetailStatus: 'loaded',
          defaultTrackDetailError: null,
          preparationFailureVisible: false,
        });

      const shellToLiveViewerMs = Date.now() - journey.shellReadyAt;
      const restartToLiveViewerMs = Date.now() - restartStartedAt;
      expect(
        snapshotFileTree(journey.referenceCacheRoot, { ignoreReferenceGenerationLeases: true }),
        'a prepared local reference must reopen from cache without rebuilding'
      ).toEqual(cacheBeforeRestart);

      let cameraAfterRestart = await readCameraRestorationTruth(journey.page, lane.trackId);
      try {
        await expect
          .poll(
            async () => {
              cameraAfterRestart = await readCameraRestorationTruth(journey!.page, lane.trackId);
              return cameraAfterRestart;
            },
            {
              timeout: 30_000,
              intervals: [50, 100, 250],
              message: 'waiting for the exact saved camera after full restart before any reframe',
            }
          )
          .toMatchObject({
            viewport: cameraBeforeRestart.viewport,
            renderedViewport: cameraBeforeRestart.renderedViewport,
            storedViewport: cameraBeforeRestart.storedViewport,
            source: cameraBeforeRestart.source,
            currentSourceBound: true,
            currentRendererPresented: true,
            exactPileupOnCurrentRenderer: true,
          });
        expect(cameraAfterRestart.renderer?.instanceId).not.toBe(
          cameraBeforeRestart.renderer?.instanceId
        );
      } finally {
        await testInfo.attach('camera-after-full-restart-before-reframe.json', {
          body: JSON.stringify(cameraAfterRestart, null, 2),
          contentType: 'application/json',
        });
      }

      await journey.page.getByTestId('reference-picker-open').click();
      const restartedReferenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(restartedReferenceLibrary).toBeVisible();
      const persistedEntries = await journey.page.evaluate(() =>
        window.electronAPI.referenceAssets.listLocal()
      );
      const persistedReference = persistedEntries.find((entry) => entry.id === definition.id);
      expect(persistedReference).toBeDefined();
      if (!persistedReference) throw new Error('Imported NCBI reference did not persist.');
      const persistedReferenceRow = restartedReferenceLibrary.getByTestId(
        `reference-local-${persistedReference.id}`
      );
      await expect(persistedReferenceRow).toBeVisible();
      await expect(persistedReferenceRow.getByRole('button', { name: /^Open /u })).toBeEnabled();
      await journey.page.getByTestId('files-button').click();
      await expect(restartedReferenceLibrary).not.toBeVisible();

      await expect
        .poll(() => readImportedBamLane(journey!.page, bam.bamPath), {
          timeout: 30_000,
          message: 'waiting for the same persisted BAM lane after restart',
        })
        .toMatchObject({
          assemblyId: lane.assemblyId,
          trackId: lane.trackId,
          bamPath: lane.bamPath,
          indexPath: lane.indexPath,
        });
      const restoredLane = await readImportedBamLane(journey.page, bam.bamPath);
      if (!restoredLane) throw new Error('Persisted BAM lane disappeared after restart.');
      expect(snapshotFileTree(managedIndexRoot)).toEqual(alignmentIndexBeforeRestart);

      await journey.page.getByTestId('indexed-genome-visible-viewer').scrollIntoViewIfNeeded();
      await frameAssemblyLocusThroughVisibleControls(journey.page, globalReadStart - 150);
      let lastRestoredPileupTruth: Awaited<ReturnType<typeof readPileupTruth>> | null = null;
      try {
        await expect
          .poll(
            async () => {
              lastRestoredPileupTruth = await readPileupTruth(journey!.page, restoredLane.trackId);
              return isPositiveCoverageAndExactReads(lastRestoredPileupTruth, bam.readCount);
            },
            {
              timeout: 90_000,
              intervals: [250, 500, 1_000],
              message: 'waiting for cached coverage and exact reads to repaint after restart',
            }
          )
          .toBe(true);
      } catch (cause) {
        await Promise.allSettled(restartedErrors.pendingResponseCaptures);
        throw new Error(
          [
            'Cached coverage and exact reads did not repaint after restart.',
            `Last pileup truth: ${JSON.stringify(lastRestoredPileupTruth)}`,
            `HTTP errors: ${JSON.stringify(restartedErrors.errorResponses)}`,
            `HTTP response details: ${JSON.stringify(restartedErrors.errorResponseDetails)}`,
          ].join('\n'),
          { cause }
        );
      }
      const shellToPileupMs = Date.now() - journey.shellReadyAt;
      const restartToPileupMs = Date.now() - restartStartedAt;
      const restoredPileupTruth = await readPileupTruth(journey.page, restoredLane.trackId);
      expect(restoredPileupTruth.coverageSignalMaxDepth).toBeGreaterThan(0);
      expect(restoredPileupTruth.rowsMeshRecordCount).toBe(READ_COUNT);

      expect(
        snapshotFileTree(journey.referenceCacheRoot, { ignoreReferenceGenerationLeases: true }),
        'restart rewrote or added prepared reference files instead of reusing the publication'
      ).toEqual(cacheBeforeRestart);
      expect(
        snapshotFileTree(managedIndexRoot),
        'restart rewrote the managed BAM index instead of reusing it'
      ).toEqual(alignmentIndexBeforeRestart);
      for (const cache of coverageCachesBeforeRestart) {
        const cacheAfterRestart = snapshotFileTree(cache.root, {
          ignoreAtomicTemporaryFiles: true,
        });
        expect(
          Object.fromEntries(
            Object.keys(cache.files).map((relativePath) => [
              relativePath,
              cacheAfterRestart[relativePath],
            ])
          ),
          `restart rewrote or removed existing coverage-cache files under ${cache.root}`
        ).toEqual(cache.files);
      }
      expect(recursiveFileNames(join(journey.referenceCacheRoot, '.import-staging'))).toEqual([]);
      expect(existsSync(reference.directory)).toBe(false);
      expect(snapshotDirectory(unavailableSourceDirectory)).toEqual(
        reference.initialDirectorySnapshot
      );
      expect(snapshotDirectory(bam.directory)).toEqual(bam.initialDirectorySnapshot);
      assertNoRelevantRuntimeErrors(restartedErrors, {
        allowRecoveredSidecarRestartFailures: true,
      });
      const timings = {
        contract: 'dnaforge.custom-reference-user-journey.v1',
        entrance: 'downloaded-ncbi-datasets-zip',
        assemblyId: definition.id,
        sourceSha256: reference.initialDirectorySnapshot[`${reference.accession}.zip`],
        sourceUnavailableBeforeRestart: true,
        storageBoundary: 'electron-userData/reference-assets',
        coldImportToLiveViewerMs,
        restartToLiveViewerMs,
        shellToLiveViewerMs,
        restartToPileupMs,
        shellToPileupMs,
        preparedFileCount: Object.keys(cacheBeforeRestart).length,
        managedIndexFileCount: Object.keys(alignmentIndexBeforeRestart).length,
        coverageCacheFileCount: coverageCachesBeforeRestart.reduce(
          (count, snapshot) => count + Object.keys(snapshot.files).length,
          0
        ),
        cacheWasByteAndMtimeIdentical: true,
      };
      await testInfo.attach('reference-journey-timings.json', {
        body: Buffer.from(`${JSON.stringify(timings, null, 2)}\n`),
        contentType: 'application/json',
      });
      console.log(`[ncbi-reference-journey] ${JSON.stringify(timings)}`);
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('opens a sequence-only NCBI package with DNA search and no invented annotation work', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'ncbi-sequence-only-package-journey' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace);
      await installOpenDialogQueue(journey.app, [[reference.zipPath]]);
      const progressTexts = await observeReferencePreparationProgress(journey.page);

      await journey.page.getByTestId('reference-picker-open').click();
      const referenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      const importStartedAt = Date.now();
      await addReferenceModal.getByTestId('reference-import-browse').click();

      const indexedTab = journey.page.getByTestId('indexed-genome-tab');
      const importError = journey.page.getByTestId('reference-import-error');
      await expect
        .poll(
          async () => {
            if (await indexedTab.isVisible().catch(() => false)) return 'ready';
            if (await importError.isVisible().catch(() => false)) {
              return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
            }
            return 'preparing';
          },
          {
            timeout: COLD_IMPORT_BUDGET_MS,
            intervals: [100, 250, 500],
            message: 'waiting for the sequence-only NCBI package to open or fail visibly',
          }
        )
        .toBe('ready');
      expect(
        await waitForViewerAlive(journey.page, COLD_IMPORT_BUDGET_MS),
        'the sequence-only package never produced a live WebGL frame'
      ).toBe(true);
      const importToLiveViewerMs = Date.now() - importStartedAt;
      expect(importToLiveViewerMs).toBeLessThan(COLD_IMPORT_BUDGET_MS);

      await expect(journey.page.getByTestId('indexed-genome-toolbar')).toBeVisible({
        timeout: 60_000,
      });
      const identity = journey.page.getByTestId('indexed-genome-identity');
      await expect(identity).toContainText(
        `${reference.totalLengthBp.toLocaleString('en-US')} bp`,
        {
          timeout: 60_000,
        }
      );
      await expect(identity).toContainText('Indexed');
      await expect(journey.page.getByTestId('indexed-genome-annotation-count')).toHaveAttribute(
        'data-count-state',
        'not-applicable'
      );
      await expect(journey.page.getByTestId('indexed-genome-annotation-count')).toHaveText(
        'No annotations'
      );
      await expect(journey.page.getByTestId('indexed-genome-search-readiness')).toHaveText(
        'Annotations not included'
      );

      const findButton = journey.page.getByRole('button', { name: 'Find DNA sequence' });
      await expect(findButton).toBeEnabled();
      await findButton.click();
      const dnaMode = journey.page.getByRole('button', { name: 'Search mode: DNA bases' });
      await expect(dnaMode).toBeDisabled();
      await journey.page.getByLabel('Search pattern').fill(reference.searchableDna);
      await expect(journey.page.getByRole('button', { name: 'Next match' })).toBeEnabled({
        timeout: 30_000,
      });
      const dnaRows = journey.page.getByTestId('findbar-aa-result-row');
      await expect(dnaRows.first()).toHaveAttribute('data-match-type', 'nucleotide');
      expect(await dnaRows.count()).toBeGreaterThan(0);
      await expect(
        journey.page.locator(
          '[data-testid="findbar-aa-result-row"][data-match-type="annotation"], [data-testid="findbar-aa-result-row"][data-match-type="protein"]'
        )
      ).toHaveCount(0);

      const cacheFiles = recursiveFileNames(journey.referenceCacheRoot);
      expect(cacheHasPreparedFastaIndex(cacheFiles)).toBe(true);
      expect(cacheHasPreparedBgzfGzipIndex(cacheFiles)).toBe(true);
      expect(cacheFiles.some((path) => /\.gff3?(?:\.gz)?(?:\.tbi)?$/i.test(path))).toBe(false);
      expect(readPreparedDefinition(journey.referenceCacheRoot).members).toHaveLength(2);
      expect(snapshotDirectory(reference.directory)).toEqual(reference.initialDirectorySnapshot);
      expect(
        await progressTexts(),
        'the visible import status never exposed source inspection or sequence preparation'
      ).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /Inspecting selected reference source|NCBI Datasets ZIP recognized/i
          ),

          expect.stringMatching(
            /Indexing reference sequence|Reference sequence and coordinates are ready/i
          ),
        ])
      );
      assertNoRelevantRuntimeErrors(journey.runtimeErrors);
      await testInfo.attach('sequence-only-reference-timing.json', {
        body: Buffer.from(`${JSON.stringify({ importToLiveViewerMs }, null, 2)}\n`),
        contentType: 'application/json',
      });
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });
});

async function launchJourneyApp(
  workspace: TestWorkspace,
  options: Readonly<{
    userData?: string;
    preserveRestoredTabs?: boolean;
  }> = {}
): Promise<JourneyApp> {
  const userData =
    options.userData ??
    createWebGLUserData('ncbi-reference-package-journey', {
      sidecarMode: 'isolated',
    });
  const referenceCacheRoot = join(userData, 'reference-assets');
  let app: ElectronApplication | null = null;
  let shellReadyAt = 0;
  try {
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: referenceCacheRoot,
        WAYPOINT_ALIGNMENT_INDEX_DIR: join(userData, 'alignment-index-cache'),
        WAYPOINT_COVERAGE_CACHE_DIR: join(userData, 'coverage-cache'),
        WAYPOINT_COVERAGE_PYRAMID_CACHE_DIR: join(userData, 'coverage-pyramid-cache'),
      },
      timeout: 30_000,
    });
    await prepareWebGLElectron(app, userData);
    const page = await app.firstWindow();
    const runtimeErrors = collectRuntimeErrors(page);
    try {
      if (options.preserveRestoredTabs) {
        await prepareRestoredJourneyPage(page);
      } else {
        await prepareWebGLPage(page);
      }
      shellReadyAt = Date.now();
    } catch (error) {
      printWebGLElectronDiagnostics(app);
      throw error;
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 1200);
    });
    await page.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            __test?: { mountFolderInPlace?: unknown };
          }
        ).__test?.mountFolderInPlace === 'function',
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(async (workspaceRoot) => {
      await (
        window as unknown as {
          __test: { mountFolderInPlace: (path: string) => Promise<void> };
        }
      ).__test.mountFolderInPlace(workspaceRoot);
    }, workspace.dir);
    await page.waitForFunction(
      (workspaceRoot) =>
        (
          window as unknown as {
            __test?: { getWorkspaceRootPaths?: () => string[] };
          }
        ).__test
          ?.getWorkspaceRootPaths?.()
          .includes(workspaceRoot) ?? false,
      workspace.dir,
      { timeout: 30_000 }
    );
    await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglExposeForTests?: boolean;
        __webglTraceStart?: () => unknown;
      };
      runtime.__webglExposeForTests = true;
      runtime.__webglTraceStart?.();
    });
    return { app, page, userData, referenceCacheRoot, runtimeErrors, shellReadyAt };
  } catch (error) {
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

async function prepareRestoredJourneyPage(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
  await page.evaluate(() => {
    const scope = window as unknown as {
      __skipWelcome?: boolean;
      __webglExposeForTests?: boolean;
      __waypoint_clearToasts?: () => void;
    };
    scope.__skipWelcome = true;
    scope.__webglExposeForTests = true;
    scope.__waypoint_clearToasts?.();
  });
}

async function observeReferencePreparationProgress(
  page: Page
): Promise<() => Promise<readonly string[]>> {
  await page.evaluate(() => {
    const scope = window as unknown as {
      __ncbiReferenceProgressTexts?: string[];
      __ncbiReferenceProgressObserver?: MutationObserver;
    };
    scope.__ncbiReferenceProgressTexts = [];
    const capture = (): void => {
      const text = document
        .querySelector('[data-testid="reference-import-progress"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();
      if (text && scope.__ncbiReferenceProgressTexts?.at(-1) !== text) {
        scope.__ncbiReferenceProgressTexts?.push(text);
      }
    };
    scope.__ncbiReferenceProgressObserver = new MutationObserver(capture);
    scope.__ncbiReferenceProgressObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => {
      const scope = window as unknown as {
        __ncbiReferenceProgressTexts?: string[];
        __ncbiReferenceProgressObserver?: MutationObserver;
      };
      scope.__ncbiReferenceProgressObserver?.disconnect();
      return [...(scope.__ncbiReferenceProgressTexts ?? [])];
    });
}

function readPreparedDefinition(referenceCacheRoot: string): {
  readonly contract: string;
  readonly id: string;
  readonly members: ReadonlyArray<{
    readonly sourceSeqId: string;
    readonly lengthBp: number;
  }>;
} {
  const files = recursiveFileNames(referenceCacheRoot);
  const definitionRelativePath = files.find((path) =>
    path.endsWith('prepared-reference-definition.v1.json')
  );
  if (!definitionRelativePath) {
    throw new Error(
      `Prepared definition is missing from reference cache: ${JSON.stringify(files)}`
    );
  }
  return JSON.parse(readFileSync(join(referenceCacheRoot, definitionRelativePath), 'utf8')) as {
    readonly contract: string;
    readonly id: string;
    readonly members: ReadonlyArray<{
      readonly sourceSeqId: string;
      readonly lengthBp: number;
    }>;
  };
}

async function readCameraRestorationTruth(page: Page, trackId: string) {
  const camera = await page.evaluate(async () => {
    type RendererBinding = {
      runGeneration: string;
      webglInstanceId: string | null;
      webglInstanceCreatedAt: number | null;
    };
    const scope = window as Window & {
      __test?: { getCanvasStore?: () => ReturnType<typeof useCanvasStore.getState> };
      __indexedGenomeViewerDebug?: { instanceId: string; sessionId: string | null };
      __dnaforgeFullAssemblyInteractionReadiness?: RendererBinding;
      __e2e708FullAssemblyInteractionReadiness?: RendererBinding;
      __webglRendererOperationSnapshot?: () => ActivePixiLinearRendererOperationSnapshot;
      __webglStateSnapshot?: () => WebGLSnapshot;
    };
    const viewer = scope.__indexedGenomeViewerDebug;
    const session = viewer?.sessionId
      ? await window.electronAPI.genome.getSession(viewer.sessionId)
      : null;
    const store = scope.__test?.getCanvasStore?.();
    const panel = store?.focusedPanelId ? store.panels[store.focusedPanelId] : undefined;
    const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
    const active = scope.__webglRendererOperationSnapshot?.();
    const instance = scope
      .__webglStateSnapshot?.()
      .instances.find((candidate) => candidate.instanceId === active?.instanceId);
    const binding =
      '__dnaforgeFullAssemblyInteractionReadiness' in scope
        ? scope.__dnaforgeFullAssemblyInteractionReadiness
        : scope.__e2e708FullAssemblyInteractionReadiness;
    const domSessionId = document
      .querySelector('[data-testid="indexed-genome-tab"]')
      ?.getAttribute('data-session-id');
    const debug = instance?.renderer.rendererDebug;
    const value = debug && typeof debug === 'object' && 'camera' in debug ? debug.camera : null;
    const renderedViewport =
      value &&
      typeof value === 'object' &&
      'viewStartBp' in value &&
      typeof value.viewStartBp === 'number' &&
      'viewEndBp' in value &&
      typeof value.viewEndBp === 'number'
        ? { start: value.viewStartBp, end: value.viewEndBp }
        : null;
    const operation = instance?.renderer.operationOracle;
    return {
      observedAt: performance.now(),
      source:
        tab?.indexedGenome && session
          ? {
              tabId: tab.id,
              entityId: tab.entityId,
              sourcePath: tab.indexedGenome.sourcePath,
              assemblyId: tab.indexedGenome.assembly?.assemblyId ?? null,
              assetGeneration: tab.indexedGenome.assemblyAssetGeneration ?? null,
              nativeSourcePath: session.sourcePath,
              nativeSourceFingerprint: session.sourceFingerprint,
              nativeAssetGeneration: session.assemblyAssetGeneration ?? null,
            }
          : null,
      currentSourceBound: Boolean(
        viewer &&
        tab?.type === 'sequence' &&
        tab.indexedGenome?.assembly &&
        session?.coordinateReady &&
        session.preparedReferenceReadOnly &&
        session.sourceFingerprint &&
        session.sourcePath === tab.indexedGenome.sourcePath &&
        session.sessionId === viewer?.sessionId &&
        viewer.instanceId === scope.__indexedGenomeViewerDebug?.instanceId &&
        session.assemblyAssetGeneration &&
        session.assemblyAssetGeneration.sourceFingerprint ===
          tab.indexedGenome.assemblyAssetGeneration?.sourceFingerprint &&
        session.assemblyAssetGeneration.inventoryFingerprint ===
          tab.indexedGenome.assemblyAssetGeneration?.inventoryFingerprint &&
        session.assemblyAssetGeneration.themeMode ===
          tab.indexedGenome.assemblyAssetGeneration?.themeMode &&
        session.sessionId === domSessionId
      ),
      storedViewport: tab?.viewState?.indexedViewport ?? null,
      renderedViewport,
      genomeLength: instance?.genome?.length ?? 0,
      renderer: instance
        ? { instanceId: instance.instanceId, createdAt: instance.createdAt, operation }
        : null,
      viewer: viewer ?? null,
      binding: binding ?? null,
      currentRendererPresented: Boolean(
        viewer &&
        binding &&
        instance &&
        operation &&
        active?.verdict === 'exactly-one' &&
        binding.runGeneration === viewer.instanceId &&
        binding.webglInstanceId === instance.instanceId &&
        binding.webglInstanceCreatedAt === instance.createdAt &&
        active.instanceCreatedAt === instance.createdAt &&
        instance.visible &&
        instance.container.connected &&
        instance.app.alive &&
        instance.app.destroyed !== true &&
        instance.frameCircuit === null &&
        operation.completedFrameEpoch > 0 &&
        operation.presentedFrameEpoch === operation.completedFrameEpoch &&
        active.operationOracle &&
        active.operationOracle.rendererGeneration === operation.rendererGeneration &&
        active.operationOracle.presentedFrameEpoch === operation.presentedFrameEpoch
      ),
    };
  });
  const pileup = await readPileupTruth(page, trackId, camera.renderer);
  return {
    ...camera,
    viewport: normalizeIndexedViewportForPersistence(camera.renderedViewport, camera.genomeLength),
    exactPileupOnCurrentRenderer:
      pileup.forensics.visibleInstanceId === camera.renderer?.instanceId &&
      isPositiveCoverageAndExactReads(pileup, READ_COUNT),
    pileup,
  };
}

async function readAnnotationPresentationTruth(page: Page): Promise<AnnotationPresentationTruth> {
  return page.evaluate(() => {
    const snapshot = (
      window as unknown as {
        __webglStateSnapshot?: () => {
          instances?: Array<{
            visible?: boolean;
            frameCircuit?: unknown;
            genome?: { length?: number; featureCount?: number } | null;
            state?: {
              selectedIdsSize?: number;
              annotationSearchFocus?: {
                trackId?: string;
                canonicalIdentity?: string;
                presentation?: string;
              } | null;
              viewportRange?: readonly [number, number] | null;
            };
            renderer?: {
              rendererDebug?: {
                annotationOverlay?: {
                  drawnFeatureCount?: number;
                  prepackedAnnotationSceneVisibleInstanceCount?: number;
                  annotationPresentationOwners?: Array<{ visible?: boolean }>;
                  annotationSearchFocusMaskDrawCount?: number;
                  annotationSearchFocusPrimitiveDrawCount?: number;
                  annotationSearchFocusResolvedTrackId?: string | null;
                  annotationSearchFocusResolvedCanonicalIdentity?: string | null;
                  annotationSearchFocusPresentationLane?: number | null;
                };
              };
            };
          }>;
        };
      }
    ).__webglStateSnapshot?.();
    const visible = (snapshot?.instances ?? []).filter((instance) => instance.visible === true);
    const owner = visible[0];
    const overlay = owner?.renderer?.rendererDebug?.annotationOverlay;
    return {
      visibleInstanceCount: visible.length,
      genomeLength: owner?.genome?.length ?? 0,
      genomeFeatureCount: owner?.genome?.featureCount ?? 0,
      selectedIdsSize: owner?.state?.selectedIdsSize ?? 0,
      annotationSearchFocus: owner?.state?.annotationSearchFocus ?? null,
      viewportRange: owner?.state?.viewportRange ?? null,
      drawnFeatureCount: overlay?.drawnFeatureCount ?? 0,
      prepackedVisibleInstanceCount: overlay?.prepackedAnnotationSceneVisibleInstanceCount ?? 0,
      visibleOwnerCount:
        overlay?.annotationPresentationOwners?.filter((candidate) => candidate.visible === true)
          .length ?? 0,
      annotationSearchFocusMaskDrawCount: overlay?.annotationSearchFocusMaskDrawCount ?? 0,
      annotationSearchFocusPrimitiveDrawCount:
        overlay?.annotationSearchFocusPrimitiveDrawCount ?? 0,
      annotationSearchFocusResolvedTrackId: overlay?.annotationSearchFocusResolvedTrackId ?? null,
      annotationSearchFocusResolvedCanonicalIdentity:
        overlay?.annotationSearchFocusResolvedCanonicalIdentity ?? null,
      annotationSearchFocusPresentationLane: overlay?.annotationSearchFocusPresentationLane ?? null,
      frameCircuitCount: visible.filter((instance) => instance.frameCircuit != null).length,
    };
  });
}

async function readViewerStartupTruth(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="indexed-genome-tab"]');
    const snapshot = (
      window as unknown as {
        __webglStateSnapshot?: () => {
          instances?: Array<{
            app?: { alive?: boolean };
            visible?: boolean;
            container?: { connected?: boolean };
            frameCount?: number;
            msSinceLastFrame?: number | null;
          }>;
        };
      }
    ).__webglStateSnapshot?.();
    return {
      rootAttributes: root
        ? Object.fromEntries(
            [...root.attributes]
              .filter((attribute) => attribute.name.startsWith('data-'))
              .map((attribute) => [attribute.name, attribute.value])
          )
        : null,
      visibleViewerCount: document.querySelectorAll('[data-testid="indexed-genome-visible-viewer"]')
        .length,
      loadingText:
        document.querySelector<HTMLElement>('[data-testid="indexed-genome-loading"]')?.innerText ??
        null,
      errorText:
        document.querySelector<HTMLElement>('[data-testid="indexed-genome-tab"] [role="alert"]')
          ?.innerText ?? null,
      instances: (snapshot?.instances ?? []).map((instance) => ({
        alive: instance.app?.alive === true,
        visible: instance.visible === true,
        connected: instance.container?.connected === true,
        frameCount: instance.frameCount ?? 0,
        msSinceLastFrame: instance.msSinceLastFrame ?? null,
      })),
      viewerDebugDefined: Boolean(
        (window as unknown as { __indexedGenomeViewerDebug?: unknown }).__indexedGenomeViewerDebug
      ),
    };
  });
}

async function readPreparedAnnotationProductTruth(
  page: Page
): Promise<PreparedAnnotationProductTruth> {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        __indexedGenomeViewerDebug?: {
          availableTypes?: string[];
          visibleTypes?: string[];
          compiledAnnotationResidentReadiness?: {
            selectedSetPrepared?: boolean;
            selectedBroadSetInteractive?: boolean;
            tracks?: Array<{
              trackType?: string | null;
              viewportDetailStatus?: string | null;
              viewportDetailError?: string | null;
            }>;
          } | null;
        };
      }
    ).__indexedGenomeViewerDebug;
    const residentReadiness = debug?.compiledAnnotationResidentReadiness ?? null;
    const defaultTrack = residentReadiness?.tracks?.find((track) => track.trackType === 'CDS');
    return {
      availableTypes: [...(debug?.availableTypes ?? [])],
      visibleTypes: [...(debug?.visibleTypes ?? [])],
      selectedSetPrepared: residentReadiness?.selectedSetPrepared === true,
      selectedBroadSetInteractive: residentReadiness?.selectedBroadSetInteractive === true,
      defaultTrackDetailStatus: defaultTrack?.viewportDetailStatus ?? null,
      defaultTrackDetailError: defaultTrack?.viewportDetailError ?? null,
      preparationFailureVisible: document.body.innerText.includes('Annotation preparation failed'),
    };
  });
}

async function waitForAnnotationReadiness(input: {
  readonly page: Page;
  readonly referenceCacheRoot: string;
  readonly timeoutMs: number;
}): Promise<void> {
  const readyHandoffBudgetMs = 10_000;
  let durableReadySeenAt: number | null = null;
  let lastState = 'unknown';
  let terminalFailure: Error | null = null;
  try {
    await expect
      .poll(
        async () => {
          const indexedTab = input.page.getByTestId('indexed-genome-tab');
          const [
            state,
            productReadiness,
            searchReadiness,
            sessionOpenReady,
            sessionProductReadiness,
            sessionSearchReadiness,
            backgroundPreparation,
            loadingState,
            tabProjection,
            mainSessionProjection,
          ] = await Promise.all([
            input.page
              .getByTestId('indexed-genome-annotation-count')
              .getAttribute('data-count-state'),
            indexedTab.getAttribute('data-assembly-annotation-products-readiness'),
            indexedTab.getAttribute('data-assembly-search-readiness'),
            indexedTab.getAttribute('data-session-open-ready'),
            indexedTab.getAttribute('data-session-assembly-annotation-products-readiness'),
            indexedTab.getAttribute('data-session-assembly-search-readiness'),
            indexedTab.getAttribute('data-assembly-background-preparation'),
            input.page.evaluate(() => {
              const element = document.querySelector('[data-testid="indexed-genome-loading"]');
              return element
                ? {
                    phase: element.getAttribute('data-load-phase'),
                    text: element.textContent?.trim() ?? '',
                  }
                : null;
            }),
            input.page.evaluate(() => {
              const testBridge = (
                window as unknown as {
                  __test?: {
                    getCanvasStore?: () => {
                      panels?: Record<
                        string,
                        {
                          tabs?: Array<{
                            type?: string;
                            indexedGenome?: {
                              assemblyAnnotationProductsReadiness?: string;
                              assemblySearchReadiness?: string;
                              assemblySearchSource?: unknown;
                              assemblyAssetGeneration?: unknown;
                              assemblyAnnotationTrackTypes?: readonly string[];
                            };
                          }>;
                        }
                      >;
                    };
                  };
                }
              ).__test;
              const tab = Object.values(testBridge?.getCanvasStore?.().panels ?? {})
                .flatMap((panel) => panel.tabs ?? [])
                .find((candidate) => candidate.type === 'sequence' && candidate.indexedGenome);
              const projection = tab?.indexedGenome;
              return projection
                ? {
                    annotationProductsReadiness:
                      projection.assemblyAnnotationProductsReadiness ?? null,
                    searchReadiness: projection.assemblySearchReadiness ?? null,
                    hasSearchSource: Boolean(projection.assemblySearchSource),
                    hasAssetGeneration: Boolean(projection.assemblyAssetGeneration),
                    trackTypes: [...(projection.assemblyAnnotationTrackTypes ?? [])],
                  }
                : null;
            }),
            input.page.evaluate(async () => {
              const sessionId = document
                .querySelector('[data-testid="indexed-genome-tab"]')
                ?.getAttribute('data-session-id');
              const genome = (
                window as unknown as {
                  electronAPI?: {
                    genome?: {
                      getSession?: (id: string) => Promise<{
                        openReady?: boolean;
                        coordinateReady?: boolean;
                        validationState?: string;
                        assemblyAnnotationProductsReadiness?: string;
                        assemblySearchReadiness?: string;
                      }>;
                    };
                  };
                }
              ).electronAPI?.genome;
              if (!sessionId || !genome?.getSession) return null;
              try {
                const session = await genome.getSession(sessionId);
                return {
                  sessionId,
                  openReady: session.openReady ?? false,
                  coordinateReady: session.coordinateReady ?? false,
                  validationState: session.validationState ?? null,
                  annotationProductsReadiness: session.assemblyAnnotationProductsReadiness ?? null,
                  searchReadiness: session.assemblySearchReadiness ?? null,
                };
              } catch (error) {
                return {
                  sessionId,
                  error: error instanceof Error ? error.message : String(error),
                };
              }
            }),
          ]);
          if (state === 'ready') return 'ready';
          if (
            (await indexedTab
              .getAttribute('data-assembly-background-preparation', { timeout: 250 })
              .catch(() => null)) === 'failed'
          ) {
            terminalFailure = new Error('Reference background preparation failed.');
            return 'terminal';
          }

          const stagingFiles = recursiveFileNames(
            join(input.referenceCacheRoot, '.import-staging')
          );
          const cacheFiles = recursiveFileNames(input.referenceCacheRoot);
          const durableStatusPath = cacheFiles.find((path) =>
            path.endsWith('local-preparation-status.v1.json')
          );
          const durableStatus = durableStatusPath
            ? (JSON.parse(
                readFileSync(join(input.referenceCacheRoot, durableStatusPath), 'utf8')
              ) as {
                readonly status?: string;
                readonly phase?: string;
                readonly label?: string;
                readonly updatedAtMs?: number;
              })
            : null;
          if (durableStatus?.status === 'failed') {
            terminalFailure = new Error(
              `Reference background preparation failed durably: ${durableStatus.label ?? durableStatus.phase ?? 'unknown failure'}`
            );
            return 'terminal';
          }
          if (durableStatus?.status === 'ready' && durableReadySeenAt === null) {
            durableReadySeenAt = Date.now();
          }
          lastState = JSON.stringify({
            annotationCountState: state,
            productReadiness,
            searchReadiness,
            sessionOpenReady,
            sessionProductReadiness,
            sessionSearchReadiness,
            backgroundPreparation,
            loadingState,
            tabProjection,
            mainSessionProjection,
            durableStatus,
            stagingFileCount: stagingFiles.length,
            cacheFileCount: cacheFiles.length,
            cacheFiles,
          });
          if (
            durableReadySeenAt !== null &&
            Date.now() - durableReadySeenAt > readyHandoffBudgetMs
          ) {
            terminalFailure = new Error(
              `Reference preparation was durably ready but the open tab did not adopt it within ${readyHandoffBudgetMs} ms: ${lastState}`
            );
            return 'terminal';
          }
          return 'pending';
        },
        {
          timeout: input.timeoutMs,
          intervals: [50, 100, 250, 500],
          message: 'waiting for the prepared annotation products to become visible',
        }
      )
      .not.toBe('pending');
  } catch (cause) {
    throw new Error(`Timed out waiting for annotation readiness: ${lastState}`, {
      cause,
    });
  }
  if (terminalFailure) throw terminalFailure;
}

function collectRuntimeErrors(page: Page): RuntimeErrors {
  const runtime: RuntimeErrors = {
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
    errorResponses: [],
    errorResponseDetails: [],
    coverageOperationRequests: [],
    coverageOperationResponses: [],
    pendingResponseCaptures: [],
  };
  page.on('pageerror', (error) => runtime.pageErrors.push(error.message));
  page.on('console', (message) => {
    const text = message.text();
    if (
      message.type() === 'error' &&
      !/\/tiles\/coverage-corridor-floor.*status of 425 \(Too Early\)/i.test(text)
    ) {
      runtime.consoleErrors.push(text);
    }
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'unknown failure';
    if (
      /\/(?:genome|tiles|annotation|operations)(?:\/|\?|$)/i.test(request.url()) &&
      !/aborted|cancelled|canceled/i.test(reason)
    ) {
      runtime.failedRequests.push(`${reason} ${request.url()}`);
    }
  });
  page.on('request', (request) => {
    if (!/\/operations\/alignment-coverage-preparation(?:\?|$)/i.test(request.url())) return;
    runtime.coverageOperationRequests.push(
      `${request.method()} ${request.url()} ${request.postData()?.slice(0, 4_000) ?? ''}`.trim()
    );
  });
  page.on('response', (response) => {
    if (/\/operations\/alignment-coverage-preparation(?:\?|$)/i.test(response.url())) {
      runtime.coverageOperationResponses.push(`${response.status()} ${response.url()}`);
    }
    if (
      response.status() >= 400 &&
      /\/(?:genome|tiles|annotation|operations)(?:\/|\?|$)/i.test(response.url()) &&
      !(
        response.status() === 425 &&
        /\/tiles\/coverage-corridor-floor(?:\?|$)/i.test(response.url())
      )
    ) {
      runtime.errorResponses.push(`${response.status()} ${response.url()}`);
      const capture = response
        .text()
        .then((body) => {
          runtime.errorResponseDetails.push(
            `${response.status()} ${response.url()}\n${body.slice(0, 8_000)}`
          );
        })
        .catch((error) => {
          runtime.errorResponseDetails.push(
            `${response.status()} ${response.url()}\n<response body unavailable: ${String(error)}>`
          );
        });
      runtime.pendingResponseCaptures.push(capture);
    }
  });
  return runtime;
}

async function waitForBamImportSuccess(notice: Locator, runtime: RuntimeErrors): Promise<void> {
  // Adding an unindexed BAM indexes it and attaches the track; overview coverage is
  // prepared later, when the visible view asks for a missing coverage tile.
  const acceptedSuccess = 'Indexed 1 BAM file. Added 1 aligned-read track.';
  let lastText = '';
  let terminalFailure: Error | null = null;
  try {
    await expect
      .poll(
        async () => {
          lastText =
            (await notice.textContent().catch(() => null))?.replace(/\s+/g, ' ').trim() ?? '';
          if (lastText === acceptedSuccess) return 'ready';
          if (/could not|failed|failure|error/i.test(lastText)) {
            await Promise.allSettled(runtime.pendingResponseCaptures);
            terminalFailure = new Error(
              [
                `BAM import reached a terminal visible failure: ${lastText}`,
                `coverage operation requests: ${JSON.stringify(runtime.coverageOperationRequests)}`,
                `HTTP errors: ${JSON.stringify(runtime.errorResponses)}`,
                `HTTP response details: ${JSON.stringify(runtime.errorResponseDetails)}`,
              ].join('\n')
            );
            return 'terminal';
          }
          return 'pending';
        },
        {
          timeout: 120_000,
          intervals: [50, 100, 250, 500],
          message: 'waiting for the visible BAM import outcome',
        }
      )
      .not.toBe('pending');
  } catch (cause) {
    throw new Error(
      `Timed out waiting for BAM import success. Last visible notice: ${JSON.stringify(lastText)}`,
      { cause }
    );
  }
  if (terminalFailure) throw terminalFailure;
}

async function frameAssemblyLocusThroughVisibleControls(
  page: Page,
  requestedStartBp0: number
): Promise<void> {
  const windowSize = 500;
  const startBp0 = Math.max(0, Math.floor(requestedStartBp0));
  await page.getByLabel('Window size').selectOption(String(windowSize), { force: true });
  await page.getByLabel('Go to coordinate').fill(String(startBp0 + 1));
  await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
  await expect
    .poll(async () => (await readAnnotationPresentationTruth(page)).viewportRange, {
      timeout: 30_000,
      intervals: [50, 100, 250],
      message: `waiting for visible Go controls to frame ${startBp0 + 1}-${startBp0 + windowSize}`,
    })
    .toEqual([startBp0, startBp0 + windowSize]);
}

function assertNoRelevantRuntimeErrors(
  runtime: RuntimeErrors,
  options: Readonly<{ allowRecoveredSidecarRestartFailures?: boolean }> = {}
): void {
  expect(runtime.pageErrors, 'uncaught renderer errors').toEqual([]);

  const failedRequests = options.allowRecoveredSidecarRestartFailures
    ? runtime.failedRequests.filter(
        (line) => !/^net::ERR_CONNECTION_REFUSED http:\/\/127\.0\.0\.1:\d+\/tiles\//i.test(line)
      )
    : runtime.failedRequests;
  expect(failedRequests, 'failed indexed-view requests').toEqual([]);
  expect(runtime.errorResponses, 'indexed-view HTTP errors').toEqual([]);
  expect(
    runtime.consoleErrors.filter((line) =>
      /reference|assembly|annotation|genome|index|tile|bam|pileup|coverage|couldn.t open|required compiled/i.test(
        line
      )
    ),
    'relevant renderer console errors'
  ).toEqual([]);
}
