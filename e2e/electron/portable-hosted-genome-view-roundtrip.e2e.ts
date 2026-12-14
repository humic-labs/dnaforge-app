// @electron-lane manual: needs the hosted reference service and WAYPOINT_HOSTED_REFERENCE_E2E=1
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page, Route } from '@playwright/test';
import {
  parsePortableGenomeViewDocument,
  type PortableGenomeViewDocument,
} from '../../packages/core/genome-data/src/portable-genome-view';

import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import {
  expect,
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { openHostedReferenceFromLibrary } from './fixtures/reference-library';
import { writeLegacyGenomeViewFixture } from './helpers/legacy-genome-view-fixture';

const ENABLED = process.env.WAYPOINT_HOSTED_REFERENCE_E2E === '1';
const SACCER3_CATALOG_ID = 'sacCer3';
const SACCER3_INTERVAL_TRACK_ID = 'ucsc:sacCer3-gold';
const SACCER3_BIGWIG_TRACK_ID = 'ucsc:sacCer3-gc5BaseBw';
const BIGWIG_COLOR = '#e11d48';
const PORTABLE_VIEW_SUFFIX = '.dnaforge-genome-view.json';
const CANCELLATION_SIGNAL_TIMEOUT_MS = 10_000;

interface TrackBand {
  readonly topPx: number;
  readonly heightPx: number;
}

interface ScientificRendererTruth {
  readonly interval: {
    readonly band: TrackBand;
    readonly dataRecordCount: number;
    readonly diagnosticRecordCount: number;
    readonly visibleRecordCount: number;
    readonly vertexCount: number;
  };
  readonly bigWig: {
    readonly band: TrackBand;
    readonly dataRecordCount: number;
    readonly diagnosticRecordCount: number;
    readonly barCount: number;
  };
  readonly cytoband: {
    readonly band: TrackBand;
    readonly chromosomeCount: number;
    readonly allocatedHeightPx: number;
  };
}

interface SaveDialogCall {
  readonly defaultPath: string | null;
  readonly filters: ReadonlyArray<{
    readonly name: string;
    readonly extensions: readonly string[];
  }>;
  readonly returnedPath: string | null;
}
type SaveDialogChoice = string | null | { error: string };

interface OpenDialogCall {
  readonly title: string | null;
  readonly properties: readonly string[];
  readonly filters: ReadonlyArray<{
    readonly name: string;
    readonly extensions: readonly string[];
  }>;
  readonly returnedPaths: readonly string[];
}

interface NativeDialogCalls {
  readonly save: readonly SaveDialogCall[];
  readonly open: readonly OpenDialogCall[];
}

interface BrowserErrors {
  readonly console: string[];
  readonly page: string[];
}

test.describe('hosted portable genome view save/open roundtrip', () => {
  test.describe.configure({ retries: 0 });
  test.skip(!ENABLED, 'opt-in: WAYPOINT_HOSTED_REFERENCE_E2E=1');

  test('@tripwire restores the exact hosted view through native dialogs and disk', async ({
    electronApp,
    page,
    workspace,
    workflowCollector,
  }, testInfo) => {
    test.setTimeout(15 * 60_000);
    const browserErrors = observeBrowserErrors(page);
    const selectedSavePath = join(workspace.dir, 'sacCer3-portable-roundtrip');
    const portableViewPath = `${selectedSavePath}${PORTABLE_VIEW_SUFFIX}`;
    const referenceDriftPath = join(workspace.dir, `reference-drift${PORTABLE_VIEW_SUFFIX}`);
    const referenceSourceDriftPath = join(
      workspace.dir,
      `reference-source-drift${PORTABLE_VIEW_SUFFIX}`
    );
    const referenceInventoryDriftPath = join(
      workspace.dir,
      `reference-inventory-drift${PORTABLE_VIEW_SUFFIX}`
    );
    const trackDriftPath = join(workspace.dir, `track-drift${PORTABLE_VIEW_SUFFIX}`);
    const trackReferenceDriftPath = join(
      workspace.dir,
      `track-reference-drift${PORTABLE_VIEW_SUFFIX}`
    );
    const workspaceReferencePath = join(
      workspace.dir,
      `workspace-reference${PORTABLE_VIEW_SUFFIX}`
    );
    const workspaceTrackPath = join(workspace.dir, `workspace-track${PORTABLE_VIEW_SUFFIX}`);
    const openPaths = [
      portableViewPath,
      portableViewPath,
      referenceDriftPath,
      referenceSourceDriftPath,
      referenceInventoryDriftPath,
      trackDriftPath,
      trackReferenceDriftPath,
      workspaceReferencePath,
      workspaceTrackPath,
      portableViewPath,
    ] as const;

    await installNativeDialogQueues(electronApp, {
      savePaths: [selectedSavePath],
      openSelections: openPaths.map((path) => [path]),
    });

    try {
      await openHostedReference(page, SACCER3_CATALOG_ID);
      await assertHostedViewerReady(page);
      await assertLegacyPreparationBannerAbsent(page);
      await addSacCer3PublicTracks(page);
      await configureDistinctAnnotationState(page);
      await configureDistinctViewport(page);

      const assemblyVisibility = page.getByRole('checkbox', { name: 'Show Assembly' });
      await expect(assemblyVisibility).toBeChecked();
      await assemblyVisibility.uncheck();
      await expect(assemblyVisibility).not.toBeChecked();

      const currentExportPath = testInfo.outputPath(
        `PCR959_PRIVATE_CURRENT${PORTABLE_VIEW_SUFFIX}`
      );
      const refusedExportPath = testInfo.outputPath(
        `PCR959_PRIVATE_DIRECTORY${PORTABLE_VIEW_SUFFIX}`
      );
      mkdirSync(refusedExportPath, { recursive: true });
      await workflowConsent(page);
      await installNativeDialogQueues(electronApp, { savePaths: [null], openSelections: [] });
      let exportCursor = workflowCollector.cursor();
      await page.getByTestId('portable-genome-view-save').click();
      const cancelledExport = await nativeWorkflowResult(workflowCollector, exportCursor, {
        workflow: 'file',
        action: 'export',
      });
      expect(cancelledExport).toMatchObject({
        action_phase: 'cancel',
        workflow_status: 'cancelled',
        success: false,
      });
      expect(existsSync(currentExportPath)).toBe(false);
      await installNativeDialogQueues(electronApp, {
        savePaths: [{ error: 'PCR959_PRIVATE_PORTABLE_DIALOG' }],
        openSelections: [],
      });
      exportCursor = workflowCollector.cursor();
      await page.getByTestId('portable-genome-view-save').click();
      const dialogFailure = await nativeWorkflowResult(workflowCollector, exportCursor, {
        workflow: 'file',
        action: 'export',
        outcome: 'export_dialog_failed',
      });
      expect(dialogFailure).toMatchObject({
        action_phase: 'error',
        workflow_status: 'failed',
        success: false,
      });
      expect(existsSync(currentExportPath)).toBe(false);
      await installNativeDialogQueues(electronApp, {
        savePaths: [refusedExportPath],
        openSelections: [],
      });
      exportCursor = workflowCollector.cursor();
      await page.getByTestId('portable-genome-view-save').click();
      const writeFailure = await nativeWorkflowResult(workflowCollector, exportCursor, {
        workflow: 'file',
        action: 'export',
      });
      expect(writeFailure).toMatchObject({
        action_phase: 'error',
        workflow_status: 'failed',
        success: false,
        error_class: 'write_failed',
      });
      expect(existsSync(currentExportPath)).toBe(false);
      await installNativeDialogQueues(electronApp, {
        savePaths: [currentExportPath],
        openSelections: [],
      });
      exportCursor = workflowCollector.cursor();
      await page.getByTestId('portable-genome-view-save').click();
      const currentSaved = await nativeWorkflowResult(workflowCollector, exportCursor, {
        workflow: 'file',
        action: 'export',
      });
      expect(currentSaved).toMatchObject({
        action_phase: 'result',
        workflow_status: 'saved',
        success: true,
      });
      expect(
        new Set([
          cancelledExport.action_id,
          dialogFailure.action_id,
          writeFailure.action_id,
          currentSaved.action_id,
        ]).size
      ).toBe(4);
      const currentExport = parsePortableGenomeViewDocument(
        readFileSync(currentExportPath, 'utf8')
      );
      await nativeWorkflowPrivacy(workflowCollector, [
        workspace.dir,
        currentExportPath,
        refusedExportPath,
        'PCR959_PRIVATE_PORTABLE_DIALOG',
      ]);
      await installNativeDialogQueues(electronApp, {
        savePaths: [selectedSavePath],
        openSelections: openPaths.map((path) => [path]),
      });
      await writeLegacyGenomeViewFixture(page);
      await expect
        .poll(() => existsSync(portableViewPath), {
          timeout: 30_000,
          message: 'portable genome view was not written through the real filesystem bridge',
        })
        .toBe(true);

      const document = parsePortableGenomeViewDocument(readFileSync(portableViewPath, 'utf8'));
      expect(currentExport.reference).toMatchObject({
        kind: document.reference.kind,
        catalogId: SACCER3_CATALOG_ID,
        assemblyId: SACCER3_CATALOG_ID,
      });
      expect(currentExport.annotation).toEqual(document.annotation);
      expect(currentExport.viewport).toEqual(document.viewport);
      expect(currentExport.tracks).toEqual(document.tracks);
      expect(document.reference).toMatchObject({
        kind: 'hosted-reference',
        catalogId: SACCER3_CATALOG_ID,
        assemblyId: SACCER3_CATALOG_ID,
      });
      if (document.reference.kind !== 'hosted-reference') {
        throw new Error('saved sacCer3 view did not retain a hosted-reference identity');
      }
      if (currentExport.reference.kind !== 'hosted-reference') {
        throw new Error('current Export view did not retain its intended hosted reference');
      }
      expect(currentExport.reference.bundleFingerprint).toBe(document.reference.bundleFingerprint);
      expect(currentExport.reference.sourceFingerprint).toBe(document.reference.sourceFingerprint);
      expect(currentExport.reference.inventoryFingerprint).toBe(
        document.reference.inventoryFingerprint
      );
      expect(document.reference.bundleFingerprint).toMatch(/^[0-9a-f]{64}$/u);
      expect(document.reference.sourceFingerprint).toMatch(/^[0-9a-f]{24}$/u);
      expect(document.reference.inventoryFingerprint).toMatch(/^[0-9a-f]{64}$/u);
      expect(document.annotation.policy).toEqual({ isoformMode: 'expanded', laneLimit: 8 });
      expect(document.annotation.orderedTrackIds.length).toBeGreaterThan(0);
      expect(document.annotation.orderedTrackIds).toContain('genomic DNA');
      expect(document.annotation.visibilityByTrackId['genomic DNA']).toBe(false);
      expect(Object.keys(document.annotation.visibilityByTrackId)).toEqual(
        document.annotation.orderedTrackIds
      );
      expect(Object.values(document.annotation.visibilityByTrackId).filter(Boolean)).toHaveLength(
        1
      );
      expect(document.viewport).toMatchObject({ kind: 'locus' });
      if (document.viewport.kind !== 'locus') {
        throw new Error('saved sacCer3 viewport was not a locus');
      }
      expect(document.viewport.chrom).toBeTruthy();
      expect(document.viewport.end0 - document.viewport.start0).toBeGreaterThan(1_000);
      expect(document.viewport.end0 - document.viewport.start0).toBeLessThanOrEqual(10_100);
      expect(document.tracks).toHaveLength(2);
      expect(document.tracks[0]).toMatchObject({
        trackId: SACCER3_INTERVAL_TRACK_ID,
        trackType: 'generic-interval',
        label: 'Assembly',
        order: 0,
        visible: false,
        source: {
          kind: 'hosted-track',
          provider: 'ucsc',
          catalogId: 'gold',
          assemblyId: SACCER3_CATALOG_ID,
        },
        presentation: { kind: 'annotation' },
      });
      expect(document.tracks[1]).toMatchObject({
        trackId: SACCER3_BIGWIG_TRACK_ID,
        trackType: 'quantitative',
        label: 'GC Percent',
        order: 1,
        visible: true,
        source: {
          kind: 'hosted-track',
          provider: 'ucsc',
          catalogId: 'gc5BaseBw',
          assemblyId: SACCER3_CATALOG_ID,
        },
        presentation: {
          kind: 'quantitative',
          color: BIGWIG_COLOR,
          scale: { kind: 'auto' },
        },
      });
      writeFailureFixtures({
        document,
        referenceDriftPath,
        referenceSourceDriftPath,
        referenceInventoryDriftPath,
        trackDriftPath,
        trackReferenceDriftPath,
        workspaceReferencePath,
        workspaceTrackPath,
      });

      await closeActiveTabThroughUserControl(page);
      await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);

      const picker = await openReferencePicker(page);
      await picker.getByTestId('reference-picker-open-saved-view').click();
      await assertHostedViewerReady(page);
      await expect(picker).not.toBeVisible();
      await assertLegacyPreparationBannerAbsent(page);

      const restored = await readActiveIndexedGenomeState(page);
      expect(restored.reference).toEqual({
        assemblyId: document.reference.assemblyId,
        bundleFingerprint: document.reference.bundleFingerprint,
        sourceFingerprint: document.reference.sourceFingerprint,
        inventoryFingerprint: document.reference.inventoryFingerprint,
      });
      expect(restored.annotationPolicy).toEqual(document.annotation.policy);
      expect(restored.annotationOrder).toEqual(document.annotation.orderedTrackIds);
      expect(restored.visibleAnnotationTrackIds).toEqual(
        document.annotation.orderedTrackIds.filter(
          (trackId) => document.annotation.visibilityByTrackId[trackId]
        )
      );
      expect(restored.viewport).toEqual({
        chrom: document.viewport.chrom,
        start0: document.viewport.start0,
        end0: document.viewport.end0,
      });
      expect(restored.scope).toEqual({
        kind: 'locus',
        chrom: document.viewport.chrom,
        start: document.viewport.start0,
        end: document.viewport.end0,
      });
      expectRestoredTracksToMatchDocument(restored.tracks, document.tracks);

      await expect(page.getByTestId('indexed-genome-identity')).toContainText('sacCer3');
      await expect(page.getByRole('button', { name: '✓ All isoforms' })).toBeVisible();
      await expect(page.getByRole('spinbutton', { name: 'Max lanes' })).toHaveValue('8');
      await expect(page.getByRole('checkbox', { name: 'Show Assembly' })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Show GC Percent' })).toBeChecked();
      await page.getByLabel('Open settings for GC Percent').click();
      await expect(page.getByRole('button', { name: 'Color for GC Percent' })).toHaveAttribute(
        'data-color',
        BIGWIG_COLOR
      );
      await expect(page.getByTestId('indexed-genome-live-range')).toHaveText(
        `${formatNumber(document.viewport.start0 + 1)}–${formatNumber(document.viewport.end0)}`
      );
      await expect(page.getByTestId('indexed-genome-live-span')).toHaveText(
        `${formatNumber(document.viewport.end0 - document.viewport.start0)} bp span`
      );
      await assertAnnotationPickerMatchesDocument(page, document.annotation);
      await assertRestoredScientificTracksAndCytoband(page);

      expect(restored.restoreCommandId).toEqual(expect.any(String));
      await navigateAwayFromSavedViewport(page, document.viewport);
      const secondPicker = await openReferencePicker(page);
      await secondPicker.getByTestId('reference-picker-open-saved-view').click();
      await assertHostedViewerReady(page);
      await expect(secondPicker).not.toBeVisible();
      await assertLegacyPreparationBannerAbsent(page);

      const restoredAgain = await readActiveIndexedGenomeState(page);
      expect(restoredAgain.restoreCommandId).toEqual(expect.any(String));
      expect(restoredAgain.restoreCommandId).not.toBe(restored.restoreCommandId);
      expect(restoredAgain.reference).toEqual(restored.reference);
      expect(restoredAgain.annotationPolicy).toEqual(document.annotation.policy);
      expect(restoredAgain.annotationOrder).toEqual(document.annotation.orderedTrackIds);
      expect(restoredAgain.visibleAnnotationTrackIds).toEqual(
        document.annotation.orderedTrackIds.filter(
          (trackId) => document.annotation.visibilityByTrackId[trackId]
        )
      );
      expect(restoredAgain.viewport).toEqual({
        chrom: document.viewport.chrom,
        start0: document.viewport.start0,
        end0: document.viewport.end0,
      });
      expect(restoredAgain.scope).toEqual(restored.scope);
      expect(restoredAgain.tracks).toEqual(restored.tracks);
      expectRestoredTracksToMatchDocument(restoredAgain.tracks, document.tracks);
      await expect(page.getByTestId('indexed-genome-live-range')).toHaveText(
        `${formatNumber(document.viewport.start0 + 1)}–${formatNumber(document.viewport.end0)}`
      );
      await expect(page.getByTestId('indexed-genome-live-span')).toHaveText(
        `${formatNumber(document.viewport.end0 - document.viewport.start0)} bp span`
      );
      await expect(page.getByRole('button', { name: '✓ All isoforms' })).toBeVisible();
      await expect(page.getByRole('spinbutton', { name: 'Max lanes' })).toHaveValue('8');
      await expect(page.getByRole('checkbox', { name: 'Show Assembly' })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Show GC Percent' })).toBeChecked();
      await page.getByLabel('Open settings for GC Percent').click();
      await expect(page.getByRole('button', { name: 'Color for GC Percent' })).toHaveAttribute(
        'data-color',
        BIGWIG_COLOR
      );
      await assertAnnotationPickerMatchesDocument(page, document.annotation);
      await assertRestoredScientificTracksAndCytoband(page);

      const mutationBaseline = await readPortableMutationSnapshot(page);
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /has changed since this view was saved/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /no longer has the source and annotation inventory saved by this view/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /no longer has the source and annotation inventory saved by this view/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /UCSC track Assembly changed since this view was saved/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /UCSC track Assembly changed since this view was saved/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /points to a workspace reference/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenRejectedWithoutMutation(page, {
        expectedError: /points to a workspace file/iu,
        baseline: mutationBaseline,
      });
      await assertPortableOpenCancellationDoesNotMutate(page, mutationBaseline);

      const dialogCalls = await readNativeDialogCalls(electronApp);
      expect(dialogCalls.save).toEqual([
        {
          defaultPath: expect.stringMatching(PORTABLE_VIEW_SUFFIX.replace('.', '[.]')),
          filters: [{ name: 'DNAForge genome view', extensions: ['dnaforge-genome-view.json'] }],
          returnedPath: selectedSavePath,
        },
      ]);
      expect(dialogCalls.open).toEqual(
        openPaths.map((path) => ({
          title: 'Open DNAForge genome view',
          properties: ['openFile'],
          filters: [{ name: 'DNAForge genome view', extensions: ['dnaforge-genome-view.json'] }],
          returnedPaths: [path],
        }))
      );
      expect(browserErrors.page).toEqual([]);
      expect(browserErrors.console).toEqual([]);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await assertLegacyPreparationBannerAbsent(page);
    } finally {
      await restoreNativeDialogs(electronApp).catch(() => undefined);
    }
  });
});

function observeBrowserErrors(page: Page): BrowserErrors {
  const errors: BrowserErrors = { console: [], page: [] };
  page.on('console', (message) => {
    if (message.type() === 'error') errors.console.push(message.text());
  });
  page.on('pageerror', (error) => errors.page.push(error.message));
  return errors;
}

async function openReferencePicker(page: Page) {
  const open = page.getByTestId('reference-picker-open');
  await expect(open).toBeVisible();
  await expect(open).toBeEnabled();
  const picker = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await picker.isVisible())) {
    await open.click();
  }
  await expect(picker).toBeVisible();
  return picker;
}

async function openHostedReference(page: Page, catalogId: string): Promise<void> {
  const picker = await openReferencePicker(page);
  const reference = picker.getByTestId(`reference-hosted-${catalogId}`);
  await expect(reference).toBeVisible();
  await expect(reference).toBeEnabled();
  await openHostedReferenceFromLibrary(reference, { timeoutMs: 120_000 });
  await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
  await expect(picker).not.toBeVisible();
}

async function assertHostedViewerReady(page: Page): Promise<void> {
  const tab = page.getByTestId('indexed-genome-tab');
  await expect(tab).toBeVisible({ timeout: 120_000 });
  await expect(tab).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 120_000 });
  await expect(tab).toHaveAttribute('data-assembly-source-readiness', 'ready', {
    timeout: 120_000,
  });
  await expect(tab).toHaveAttribute('data-assembly-annotation-products-readiness', 'ready', {
    timeout: 5 * 60_000,
  });
  await expect(tab).toHaveAttribute('data-assembly-background-preparation', 'idle', {
    timeout: 5 * 60_000,
  });
  await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, { timeout: 120_000 });
  await expect(page.getByTestId('indexed-genome-visible-viewer')).toBeVisible({ timeout: 120_000 });
}

async function assertLegacyPreparationBannerAbsent(page: Page): Promise<void> {
  await expect(page.getByTestId('hosted-reference-background-preparation')).toHaveCount(0);
  await expect(page.getByText(/Checking prepared .* files/iu)).toHaveCount(0);
}

async function addSacCer3PublicTracks(page: Page): Promise<void> {
  await page.getByTestId('track-gutter-add').click();
  const dialog = page.getByRole('dialog', { name: 'Add data' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Search public genomic data').fill('Assembly from Fragments');
  const result = dialog.getByTestId('ucsc-track-result-gold');
  await expect(result).toBeVisible({ timeout: 30_000 });
  await expect(result).toContainText('Assembly');
  await expect(result).toContainText('Interval');
  await result.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(result.getByTestId('ucsc-track-added-gold')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close data picker' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Show Assembly' })).toBeChecked();
  await expect
    .poll(
      () =>
        page.evaluate((trackId) => {
          const debug = (
            window as unknown as {
              __ucscTrackDebug?: {
                status?: string;
                recordCounts?: Record<string, number>;
              };
            }
          ).__ucscTrackDebug;
          return debug?.status === 'ready' && (debug.recordCounts?.[trackId] ?? 0) >= 1
            ? 'ready'
            : JSON.stringify(debug ?? { status: 'missing' });
        }, SACCER3_INTERVAL_TRACK_ID),
      { timeout: 30_000, message: 'waiting for the real UCSC gold track to become ready' }
    )
    .toBe('ready');

  await page.getByTestId('track-gutter-add').click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Search public genomic data').fill('gc5BaseBw');
  const bigWig = dialog.getByTestId('ucsc-track-result-gc5BaseBw');
  await expect(bigWig).toBeVisible({ timeout: 30_000 });
  await expect(bigWig).toContainText('GC Percent');
  await expect(bigWig).toContainText('Signal');
  await bigWig.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(bigWig.getByTestId('ucsc-track-added-gc5BaseBw')).toBeVisible({ timeout: 120_000 });
  await dialog.getByRole('button', { name: 'Close data picker' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Show GC Percent' })).toBeChecked();
  await page.getByLabel('Open settings for GC Percent').click();
  const colorControl = page.getByRole('button', { name: 'Color for GC Percent' });
  await colorControl.click();
  const colorDialog = page.getByRole('dialog', { name: 'Color picker for GC Percent' });
  await expect(colorDialog).toBeVisible();
  const colorHexInput = page.getByLabel('Hex color for GC Percent');
  await colorHexInput.fill(BIGWIG_COLOR);
  await colorHexInput.press('Enter');
  await expect(colorDialog).toHaveCount(0);
  await expect(colorControl).toHaveAttribute('data-color', BIGWIG_COLOR);
  await expect
    .poll(
      () =>
        page.evaluate((trackId) => {
          const debug = (
            window as unknown as {
              __ucscTrackDebug?: {
                status?: string;
                recordCounts?: Record<string, number>;
                compositionCounts?: Record<string, number>;
                message?: string;
              };
            }
          ).__ucscTrackDebug;
          return {
            status: debug?.status ?? 'missing',
            recordCount: debug?.recordCounts?.[trackId] ?? 0,
            compositionCount: debug?.compositionCounts?.[trackId] ?? 0,
            message: debug?.message ?? null,
          };
        }, SACCER3_BIGWIG_TRACK_ID),
      { timeout: 120_000, intervals: [100, 250, 500] }
    )
    .toMatchObject({
      status: 'ready',
      recordCount: expect.any(Number),
      compositionCount: expect.any(Number),
      message: null,
    });
  const initialBigWigTruth = await readUcscTrackTruth(page);
  expect(initialBigWigTruth.recordCounts[SACCER3_BIGWIG_TRACK_ID]).toBeGreaterThan(0);
  expect(initialBigWigTruth.compositionCounts[SACCER3_BIGWIG_TRACK_ID]).toBeGreaterThan(0);
}

function writeFailureFixtures(input: {
  readonly document: PortableGenomeViewDocument;
  readonly referenceDriftPath: string;
  readonly referenceSourceDriftPath: string;
  readonly referenceInventoryDriftPath: string;
  readonly trackDriftPath: string;
  readonly trackReferenceDriftPath: string;
  readonly workspaceReferencePath: string;
  readonly workspaceTrackPath: string;
}): void {
  if (input.document.reference.kind !== 'hosted-reference') {
    throw new Error('failure fixtures require the saved hosted reference');
  }
  const intervalTrack = input.document.tracks[0];
  if (!intervalTrack || intervalTrack.source.kind !== 'hosted-track') {
    throw new Error('failure fixtures require the saved hosted interval track');
  }

  writePortableFixture(input.referenceDriftPath, {
    ...input.document,
    reference: {
      ...input.document.reference,
      bundleFingerprint: driftFingerprint(input.document.reference.bundleFingerprint),
    },
  });
  writePortableFixture(input.referenceSourceDriftPath, {
    ...input.document,
    reference: {
      ...input.document.reference,
      sourceFingerprint: driftFingerprint(input.document.reference.sourceFingerprint),
    },
  });
  writePortableFixture(input.referenceInventoryDriftPath, {
    ...input.document,
    reference: {
      ...input.document.reference,
      inventoryFingerprint: driftFingerprint(input.document.reference.inventoryFingerprint),
    },
  });
  writePortableFixture(input.trackDriftPath, {
    ...input.document,
    tracks: input.document.tracks.map((track, index) =>
      index === 0
        ? {
            ...track,
            source: {
              ...intervalTrack.source,
              contentFingerprint: driftFingerprint(intervalTrack.source.contentFingerprint),
            },
          }
        : track
    ),
  });
  writePortableFixture(input.trackReferenceDriftPath, {
    ...input.document,
    tracks: input.document.tracks.map((track, index) =>
      index === 0
        ? {
            ...track,
            source: {
              ...intervalTrack.source,
              referenceSignature: driftFingerprint(intervalTrack.source.referenceSignature),
            },
          }
        : track
    ),
  });
  writePortableFixture(input.workspaceReferencePath, {
    ...input.document,
    reference: {
      kind: 'workspace-reference',
      entityId: 'workspace-reference-saccer3',
      assemblyId: SACCER3_CATALOG_ID,
      contentFingerprint: `sha256:${'2'.repeat(64)}`,
      referenceSignature: `sha256:${'3'.repeat(64)}`,
      relativePathHint: 'references/sacCer3.2bit',
    },
  });
  writePortableFixture(input.workspaceTrackPath, {
    ...input.document,
    tracks: input.document.tracks.map((track, index) =>
      index === 0
        ? {
            ...track,
            source: {
              kind: 'workspace-track',
              entityId: 'workspace-track-saccer3-gold',
              assemblyId: SACCER3_CATALOG_ID,
              contentFingerprint: intervalTrack.source.contentFingerprint,
              referenceSignature: intervalTrack.source.referenceSignature,
              relativePathHint: 'tracks/sacCer3-gold.bb',
            },
          }
        : track
    ),
  });
}

function driftFingerprint(fingerprint: string): string {
  const prefix = fingerprint.startsWith('sha256:') ? 'sha256:' : '';
  const hex = prefix ? fingerprint.slice(prefix.length) : fingerprint;
  if (!/^[0-9a-f]+$/u.test(hex)) {
    throw new Error(`cannot create a valid drift fixture from fingerprint ${fingerprint}`);
  }
  const replacement = hex[0] === '0' ? '1' : '0';
  return `${prefix}${replacement}${hex.slice(1)}`;
}

function writePortableFixture(path: string, document: object): void {
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
}

async function readUcscTrackTruth(page: Page) {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        __ucscTrackDebug?: {
          status?: string;
          recordCounts?: Record<string, number>;
          compositionCounts?: Record<string, number>;
          message?: string;
        };
      }
    ).__ucscTrackDebug;
    return {
      status: debug?.status ?? 'missing',
      recordCounts: { ...(debug?.recordCounts ?? {}) },
      compositionCounts: { ...(debug?.compositionCounts ?? {}) },
      message: debug?.message ?? null,
    };
  });
}

async function assertRestoredScientificTracksAndCytoband(page: Page): Promise<void> {
  const assemblyVisibility = page.getByRole('checkbox', { name: 'Show Assembly' });
  await expect(assemblyVisibility).not.toBeChecked();
  await assemblyVisibility.check();
  await expect(assemblyVisibility).toBeChecked();
  try {
    await expect
      .poll(
        async () => {
          const truth = await readUcscTrackTruth(page);
          const intervalRecords = truth.recordCounts[SACCER3_INTERVAL_TRACK_ID] ?? 0;
          const intervalCompositions = truth.compositionCounts[SACCER3_INTERVAL_TRACK_ID] ?? 0;
          const bigWigRecords = truth.recordCounts[SACCER3_BIGWIG_TRACK_ID] ?? 0;
          const bigWigCompositions = truth.compositionCounts[SACCER3_BIGWIG_TRACK_ID] ?? 0;
          return truth.status === 'ready' &&
            intervalRecords > 0 &&
            intervalCompositions > 0 &&
            bigWigRecords > 0 &&
            bigWigCompositions > 0 &&
            truth.message === null
            ? 'ready'
            : JSON.stringify({
                ...truth,
                intervalRecords,
                intervalCompositions,
                bigWigRecords,
                bigWigCompositions,
              });
        },
        {
          timeout: 120_000,
          intervals: [100, 250, 500],
          message: 'restored UCSC tracks must decode and compose non-empty scientific records',
        }
      )
      .toBe('ready');

    await expect
      .poll(
        async () => {
          const truth = await readScientificRendererTruth(page);
          return isScientificRendererTruthReady(truth)
            ? 'ready'
            : JSON.stringify(truth ?? { status: 'missing-renderer-truth' });
        },
        {
          timeout: 120_000,
          intervals: [100, 250, 500],
          message:
            'restored interval, BigWig, and cytoband tracks must own non-empty renderer data and geometry',
        }
      )
      .toBe('ready');
    const rendererTruth = await readScientificRendererTruth(page);
    if (!isScientificRendererTruthReady(rendererTruth)) {
      throw new Error(
        `required scientific renderer truth disappeared: ${JSON.stringify(rendererTruth)}`
      );
    }
    for (const band of [
      rendererTruth.interval.band,
      rendererTruth.bigWig.band,
      rendererTruth.cytoband.band,
    ]) {
      await assertCanvasHasContentEventually(
        page,
        'indexed-genome-webgl-map',
        { bandTopY: band.topPx, bandHeight: band.heightPx, minNonBackground: 5 },
        { timeout: 120_000 }
      );
    }
  } finally {
    await assemblyVisibility.uncheck();
    await expect(assemblyVisibility).not.toBeChecked();
  }
}

function isScientificRendererTruthReady(
  truth: ScientificRendererTruth | null
): truth is ScientificRendererTruth {
  return Boolean(
    truth &&
    truth.interval.dataRecordCount > 0 &&
    truth.interval.diagnosticRecordCount > 0 &&
    truth.interval.visibleRecordCount > 0 &&
    truth.interval.vertexCount > 0 &&
    truth.bigWig.dataRecordCount > 0 &&
    truth.bigWig.diagnosticRecordCount > 0 &&
    truth.bigWig.barCount > 0 &&
    truth.cytoband.chromosomeCount > 0 &&
    truth.cytoband.allocatedHeightPx > 0
  );
}

async function readScientificRendererTruth(page: Page): Promise<ScientificRendererTruth | null> {
  return page.evaluate(
    ({ intervalTrackId, bigWigTrackId }) => {
      type TrackBand = { readonly topPx: number; readonly heightPx: number };
      type IntervalDiagnostic = {
        readonly recordCount?: number;
        readonly visibleRecordCount?: number;
        readonly vertexCount?: number;
      };
      type BigWigDiagnostic = {
        readonly recordCount?: number;
        readonly barCount?: number;
      };
      type CytobandDiagnostic = {
        readonly chromosomeCount?: number;
        readonly allocatedHeightPx?: number;
      };
      const renderers = window as unknown as {
        __webglRenderer?: {
          getRendererDebugSnapshot?: () => {
            laneContract?: {
              trackScreenBounds?: Record<string, TrackBand>;
              trackInstanceIds?: string[];
              trackDataRecordCounts?: Record<string, number>;
              trackDiagnostics?: Record<string, object>;
            };
          };
        };
        __webglRendererByProduct?: {
          indexed?: {
            getRendererDebugSnapshot?: () => {
              laneContract?: {
                trackScreenBounds?: Record<string, TrackBand>;
                trackInstanceIds?: string[];
                trackDataRecordCounts?: Record<string, number>;
                trackDiagnostics?: Record<string, object>;
              };
            };
          };
        };
      };
      const renderer = renderers.__webglRendererByProduct?.indexed ?? renderers.__webglRenderer;
      const laneContract = renderer?.getRendererDebugSnapshot?.()?.laneContract;
      const bounds = laneContract?.trackScreenBounds ?? {};
      const cytobandId = laneContract?.trackInstanceIds?.find((id) => id.startsWith('cytoband-'));
      const intervalBand = bounds[intervalTrackId];
      const bigWigBand = bounds[bigWigTrackId];
      const cytobandBand = cytobandId ? bounds[cytobandId] : undefined;
      const valid = (band: TrackBand | undefined): band is TrackBand =>
        Boolean(
          band && Number.isFinite(band.topPx) && Number.isFinite(band.heightPx) && band.heightPx > 0
        );
      if (!valid(intervalBand) || !valid(bigWigBand) || !valid(cytobandBand) || !cytobandId) {
        return null;
      }
      const diagnostics = laneContract?.trackDiagnostics ?? {};
      const intervalDiagnostic = diagnostics[intervalTrackId] as IntervalDiagnostic | undefined;
      const bigWigDiagnostic = diagnostics[bigWigTrackId] as BigWigDiagnostic | undefined;
      const cytobandDiagnostic = diagnostics[cytobandId] as CytobandDiagnostic | undefined;
      return {
        interval: {
          band: intervalBand,
          dataRecordCount: laneContract?.trackDataRecordCounts?.[intervalTrackId] ?? 0,
          diagnosticRecordCount: intervalDiagnostic?.recordCount ?? 0,
          visibleRecordCount: intervalDiagnostic?.visibleRecordCount ?? 0,
          vertexCount: intervalDiagnostic?.vertexCount ?? 0,
        },
        bigWig: {
          band: bigWigBand,
          dataRecordCount: laneContract?.trackDataRecordCounts?.[bigWigTrackId] ?? 0,
          diagnosticRecordCount: bigWigDiagnostic?.recordCount ?? 0,
          barCount: bigWigDiagnostic?.barCount ?? 0,
        },
        cytoband: {
          band: cytobandBand,
          chromosomeCount: cytobandDiagnostic?.chromosomeCount ?? 0,
          allocatedHeightPx: cytobandDiagnostic?.allocatedHeightPx ?? 0,
        },
      };
    },
    { intervalTrackId: SACCER3_INTERVAL_TRACK_ID, bigWigTrackId: SACCER3_BIGWIG_TRACK_ID }
  );
}

async function configureDistinctAnnotationState(page: Page): Promise<void> {
  const summary = page.getByTestId('annotation-type-picker-summary');
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await summary.click();
  const options = page.getByTestId('annotation-type-picker-options');
  await expect(options).toBeVisible();
  await page.getByTestId('annotation-type-preset-none').click();
  const trackTypes = await options
    .locator('button[data-testid^="annotation-type-"]')
    .evaluateAll((buttons) =>
      buttons
        .map((button) => button.getAttribute('data-testid')?.replace('annotation-type-', ''))
        .filter((value): value is string => Boolean(value))
    );
  expect(trackTypes.length).toBeGreaterThan(1);
  await page.getByTestId(`annotation-type-${trackTypes[0]}`).click();
  await expect(page.getByTestId(`annotation-type-${trackTypes[0]}`)).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.getByTestId('annotation-type-picker-summary-expanded').click();

  const isoformToggle = page.getByRole('button', { name: 'Primary only' });
  await expect(isoformToggle).toBeEnabled({ timeout: 30_000 });
  await isoformToggle.click();
  await expect(page.getByRole('button', { name: '✓ All isoforms' })).toBeEnabled({
    timeout: 120_000,
  });
  const lanes = page.getByRole('spinbutton', { name: 'Max lanes' });
  await lanes.fill('8');
  await lanes.press('Enter');
  await expect(lanes).toHaveValue('8', { timeout: 120_000 });
  await expect(page.getByTestId('annotation-policy-preparation-state')).toHaveCount(0, {
    timeout: 120_000,
  });
}

async function configureDistinctViewport(page: Page): Promise<void> {
  await page.getByLabel('Window size').selectOption('10000', { force: true });
  const coordinate = page.getByLabel('Go to coordinate');
  await coordinate.fill('100000');
  await coordinate.press('Enter');
  await expect(page.getByTestId('indexed-genome-live-span')).toContainText('10,000 bp span', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('indexed-genome-live-range')).not.toContainText(/^1–/u);
}

async function navigateAwayFromSavedViewport(
  page: Page,
  savedViewport: { readonly start0: number; readonly end0: number }
): Promise<void> {
  const savedRange = `${formatNumber(savedViewport.start0 + 1)}–${formatNumber(
    savedViewport.end0
  )}`;
  const coordinate = page.getByLabel('Go to coordinate');
  await coordinate.fill('150000');
  await coordinate.press('Enter');
  await expect(page.getByTestId('indexed-genome-live-range')).not.toHaveText(savedRange, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('indexed-genome-live-range')).toContainText(/^150,000–/u);
}

async function closeActiveTabThroughUserControl(page: Page): Promise<void> {
  const activeTab = page.locator('[role="tab"][aria-selected="true"]');
  await expect(activeTab).toBeVisible();
  await activeTab.getByRole('button', { name: /^Close /u }).click();
}

async function assertAnnotationPickerMatchesDocument(
  page: Page,
  annotation: ReturnType<typeof parsePortableGenomeViewDocument>['annotation']
): Promise<void> {
  await page.getByTestId('annotation-type-picker-summary').click();
  const options = page.getByTestId('annotation-type-picker-options');
  await expect(options).toBeVisible();
  const renderedVisibility = await options
    .locator('button[data-testid^="annotation-type-"]')
    .evaluateAll((buttons) =>
      Object.fromEntries(
        buttons.map((button) => {
          const testId = button.getAttribute('data-testid');
          const pressed = button.getAttribute('aria-pressed');
          if (!testId?.startsWith('annotation-type-') || pressed === null) {
            throw new Error('Annotation type control is missing its behavioral identity.');
          }
          return [testId.slice('annotation-type-'.length), pressed === 'true'];
        })
      )
    );
  expect(renderedVisibility).toEqual(annotation.visibilityByTrackId);
  await page.getByTestId('annotation-type-picker-summary-expanded').click();
}

async function readActiveIndexedGenomeState(page: Page) {
  return page.evaluate(() => {
    const state = window.__test?.getCanvasStore?.();
    if (!state) throw new Error('canvas-store test bridge is unavailable');
    const tabs = Object.values(state.panels).flatMap((panel) => panel.tabs);
    const tab = tabs.find(
      (candidate) => candidate.indexedGenome?.assembly?.assemblyId === 'sacCer3'
    );
    const indexed = tab?.indexedGenome;
    const command = tab?.viewState?.indexedGenomeViewRestoreCommand;
    const generation =
      indexed?.assemblyAssetGeneration ??
      indexed?.assemblyAssetGenerationsByTheme?.light ??
      indexed?.assemblyAssetGenerationsByTheme?.dark;
    if (!tab || !indexed || !command || !generation) {
      throw new Error('restored sacCer3 tab is missing portable state');
    }
    const viewport = command.viewport;
    const portableColor = (color: number): string =>
      `#${Math.round(color).toString(16).padStart(6, '0')}`;
    return {
      reference: {
        assemblyId: indexed.assembly?.assemblyId ?? null,
        bundleFingerprint: indexed.assemblyPortableBundleFingerprint ?? null,
        sourceFingerprint: generation.sourceFingerprint,
        inventoryFingerprint: generation.inventoryFingerprint,
      },
      annotationPolicy: tab.initialAnnotationMapperPolicy ?? command.annotationPolicy,
      annotationOrder: command.orderedAnnotationTrackIds,
      visibleAnnotationTrackIds: command.visibleAnnotationTrackIds,
      restoreCommandId: command.id,
      viewport:
        viewport.kind === 'locus'
          ? { chrom: viewport.chrom, start0: viewport.start0, end0: viewport.end0 }
          : null,
      scope: indexed.scope ?? null,
      tracks: (indexed.dataTracks ?? []).map((track) => {
        const presentation = (() => {
          if (track.trackType === 'generic-interval') {
            return {
              kind: 'annotation' as const,
              color: portableColor(track.color),
              trackHeightPx: track.trackPx,
              laneHeightPx: track.laneHeightPx ?? null,
              maxLanes: track.maxLanes ?? null,
            };
          }
          if (track.trackType === 'quantitative') {
            return {
              kind: 'quantitative' as const,
              color: portableColor(track.color),
              trackHeightPx: track.trackPx,
              scale: { kind: 'auto' as const },
            };
          }
          throw new Error(`unexpected portable hosted track type ${track.trackType}`);
        })();
        return {
          trackId: track.trackId,
          trackType: track.trackType,
          label: track.label,
          order: track.order,
          visible: track.visible,
          assemblyId: track.source.assemblyId,
          provider: track.source.provenance.provider ?? null,
          catalogId: track.source.provenance.track ?? null,
          contentFingerprint: track.source.fingerprint,
          referenceSignature: track.source.referenceReceipt.referenceSignature,
          presentation,
        };
      }),
    };
  });
}

type RestoredTrackState = Awaited<
  ReturnType<typeof readActiveIndexedGenomeState>
>['tracks'][number];

function expectRestoredTracksToMatchDocument(
  restoredTracks: readonly RestoredTrackState[],
  documentTracks: PortableGenomeViewDocument['tracks']
): void {
  expect(
    restoredTracks.map((track) => ({
      ...track,
      contentFingerprint: portableFingerprint(track.contentFingerprint),
      referenceSignature: portableFingerprint(track.referenceSignature),
    }))
  ).toEqual(
    documentTracks.map((track) => ({
      trackId: track.trackId,
      trackType: track.trackType,
      label: track.label,
      order: track.order,
      visible: track.visible,
      assemblyId: track.source.assemblyId,
      provider: track.source.kind === 'hosted-track' ? track.source.provider : null,
      catalogId: track.source.kind === 'hosted-track' ? track.source.catalogId : null,
      contentFingerprint: track.source.contentFingerprint,
      referenceSignature: track.source.referenceSignature,
      presentation: track.presentation,
    }))
  );
}

async function readPortableMutationSnapshot(page: Page) {
  return page.evaluate(() => {
    const canvas = window.__test?.getCanvasStore?.();
    if (!canvas) throw new Error('canvas-store test bridge is unavailable');
    const laneStore = (
      window as unknown as {
        __laneContractStore?: {
          getState: () => {
            lanesByOwnerId: Record<string, ReadonlyArray<unknown>>;
            activeDatasets: ReadonlyArray<unknown>;
            activeDataset: unknown;
          };
        };
      }
    ).__laneContractStore?.getState();
    if (!laneStore) throw new Error('lane-contract test bridge is unavailable');

    const normalize = (value: unknown): unknown => {
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        return value;
      }
      if (Array.isArray(value)) return value.map((entry) => normalize(entry));
      if (typeof value !== 'object') return null;
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, entry]) => entry !== undefined && typeof entry !== 'function')
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, entry]) => [key, normalize(entry)])
      );
    };

    return {
      canvas: normalize({
        panels: Object.fromEntries(
          Object.entries(canvas.panels).map(([id, panel]) => [
            id,
            {
              id: panel.id,
              tabs: panel.tabs,
            },
          ])
        ),
        layout: canvas.layout,
        oversizeScanComplete: canvas.oversizeScanComplete,
      }),
      laneStore: normalize({
        lanesByOwnerId: laneStore.lanesByOwnerId,
        activeDatasets: laneStore.activeDatasets,
        activeDataset: laneStore.activeDataset,
      }),
    };
  });
}

type PortableMutationSnapshot = Awaited<ReturnType<typeof readPortableMutationSnapshot>>;

async function assertPortableOpenRejectedWithoutMutation(
  page: Page,
  input: {
    readonly expectedError: RegExp;
    readonly baseline: PortableMutationSnapshot;
  }
): Promise<void> {
  const picker = await openReferencePicker(page);
  await picker.getByTestId('reference-picker-open-saved-view').click();
  await expect(picker.getByTestId('reference-picker-open-saved-view-error')).toContainText(
    input.expectedError,
    { timeout: 120_000 }
  );
  expect(await readPortableMutationSnapshot(page)).toEqual(input.baseline);
  await closeActiveTabThroughUserControl(page);
  await expect(picker).not.toBeVisible();
}

function createDeferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: () => {
      if (!resolvePromise) throw new Error('deferred promise was not initialized');
      resolvePromise();
    },
  };
}

async function waitForCancellationSignal(
  promise: Promise<void>,
  failureMessage: string
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error(failureMessage)),
          CANCELLATION_SIGNAL_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function assertPortableOpenCancellationDoesNotMutate(
  page: Page,
  baseline: PortableMutationSnapshot
): Promise<void> {
  const routePattern = '**/external/ucsc/tracks/search**';
  const requestObserved = createDeferred();
  const releaseRequest = createDeferred();
  const requestContinued = createDeferred();
  let heldFirstRequest = false;
  const routeHandler = async (route: Route): Promise<void> => {
    if (heldFirstRequest) {
      await route.continue();
      return;
    }
    heldFirstRequest = true;
    requestObserved.resolve();
    await releaseRequest.promise;
    try {
      await route.continue();
    } finally {
      requestContinued.resolve();
    }
  };
  await page.route(routePattern, routeHandler);
  try {
    const picker = await openReferencePicker(page);
    await picker.getByTestId('reference-picker-open-saved-view').click();
    await waitForCancellationSignal(
      requestObserved.promise,
      'Cancellation test did not intercept the UCSC track-search request within 10 seconds.'
    );
    await closeActiveTabThroughUserControl(page);
    await expect(picker).not.toBeVisible();
    expect(await readPortableMutationSnapshot(page)).toEqual(baseline);

    releaseRequest.resolve();
    await waitForCancellationSignal(
      requestContinued.promise,
      'Cancellation test did not release the intercepted UCSC track-search request within 10 seconds.'
    );
    await expect
      .poll(() => readPortableMutationSnapshot(page), { timeout: 30_000 })
      .toEqual(baseline);

    const reopened = await openReferencePicker(page);
    await expect(reopened.getByTestId('reference-picker-open-saved-view')).toBeEnabled();
    await expect(reopened.getByTestId('reference-picker-open-saved-view-error')).toHaveCount(0);
    await closeActiveTabThroughUserControl(page);
    await expect(reopened).not.toBeVisible();
  } finally {
    releaseRequest.resolve();
    await page.unroute(routePattern, routeHandler);
  }
}

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function portableFingerprint(identity: string): string {
  return /^sha256:[0-9a-f]{64}$/u.test(identity)
    ? identity
    : `sha256:${createHash('sha256').update(identity, 'utf8').digest('hex')}`;
}

async function installNativeDialogQueues(
  app: ElectronApplication,
  input: {
    readonly savePaths: ReadonlyArray<SaveDialogChoice>;
    readonly openSelections: ReadonlyArray<ReadonlyArray<string>>;
  }
): Promise<void> {
  await app.evaluate(
    ({ dialog }, queues) => {
      const scope = globalThis as typeof globalThis & {
        __portableViewOriginalShowSaveDialog?: typeof dialog.showSaveDialog;
        __portableViewOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
        __portableViewSaveQueue?: SaveDialogChoice[];
        __portableViewOpenQueue?: string[][];
        __portableViewSaveDialogCalls?: SaveDialogCall[];
        __portableViewOpenDialogCalls?: OpenDialogCall[];
      };
      scope.__portableViewOriginalShowSaveDialog ??= dialog.showSaveDialog.bind(dialog);
      scope.__portableViewOriginalShowOpenDialog ??= dialog.showOpenDialog.bind(dialog);
      scope.__portableViewSaveQueue = [...queues.savePaths];
      scope.__portableViewOpenQueue = queues.openSelections.map((paths) => [...paths]);
      scope.__portableViewSaveDialogCalls = [];
      scope.__portableViewOpenDialogCalls = [];

      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as Electron.SaveDialogOptions;
        const returnedPath = scope.__portableViewSaveQueue?.shift();
        if (returnedPath === undefined) {
          throw new Error(`No deterministic save-dialog result for ${options.defaultPath}`);
        }
        if (returnedPath !== null && typeof returnedPath === 'object') {
          throw new Error(returnedPath.error);
        }
        scope.__portableViewSaveDialogCalls?.push({
          defaultPath: options.defaultPath ?? null,
          filters: (options.filters ?? []).map((filter) => ({
            name: filter.name,
            extensions: [...filter.extensions],
          })),
          returnedPath,
        });
        return { canceled: returnedPath === null, filePath: returnedPath ?? undefined };
      }) as typeof dialog.showSaveDialog;

      dialog.showOpenDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as Electron.OpenDialogOptions;
        const returnedPaths = scope.__portableViewOpenQueue?.shift();
        if (!returnedPaths) {
          throw new Error(`No deterministic open-dialog result for ${options.title}`);
        }
        scope.__portableViewOpenDialogCalls?.push({
          title: options.title ?? null,
          properties: [...(options.properties ?? [])],
          filters: (options.filters ?? []).map((filter) => ({
            name: filter.name,
            extensions: [...filter.extensions],
          })),
          returnedPaths: [...returnedPaths],
        });
        return { canceled: returnedPaths.length === 0, filePaths: returnedPaths };
      }) as typeof dialog.showOpenDialog;
    },
    {
      savePaths: [...input.savePaths],
      openSelections: input.openSelections.map((paths) => [...paths]),
    }
  );
}

async function readNativeDialogCalls(app: ElectronApplication): Promise<NativeDialogCalls> {
  return app.evaluate(() => {
    const scope = globalThis as typeof globalThis & {
      __portableViewSaveDialogCalls?: SaveDialogCall[];
      __portableViewOpenDialogCalls?: OpenDialogCall[];
    };
    return {
      save: scope.__portableViewSaveDialogCalls ?? [],
      open: scope.__portableViewOpenDialogCalls ?? [],
    };
  });
}

async function restoreNativeDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const scope = globalThis as typeof globalThis & {
      __portableViewOriginalShowSaveDialog?: typeof dialog.showSaveDialog;
      __portableViewOriginalShowOpenDialog?: typeof dialog.showOpenDialog;
      __portableViewSaveQueue?: unknown;
      __portableViewOpenQueue?: unknown;
      __portableViewSaveDialogCalls?: unknown;
      __portableViewOpenDialogCalls?: unknown;
    };
    if (scope.__portableViewOriginalShowSaveDialog) {
      dialog.showSaveDialog = scope.__portableViewOriginalShowSaveDialog;
      delete scope.__portableViewOriginalShowSaveDialog;
    }
    if (scope.__portableViewOriginalShowOpenDialog) {
      dialog.showOpenDialog = scope.__portableViewOriginalShowOpenDialog;
      delete scope.__portableViewOriginalShowOpenDialog;
    }
    delete scope.__portableViewSaveQueue;
    delete scope.__portableViewOpenQueue;
    delete scope.__portableViewSaveDialogCalls;
    delete scope.__portableViewOpenDialogCalls;
  });
}
