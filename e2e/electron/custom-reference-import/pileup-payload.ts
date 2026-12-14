import { expect, type Page } from '@playwright/test';

export interface ImportedBamLane {
  readonly assemblyId: string;
  readonly trackId: string;
  readonly bamPath: string;
  readonly indexPath: string | null;
  readonly generationKey: string | null;
}

export interface PileupTruth {
  readonly activeCoverageBinSize: number;
  readonly coverageSignalMaxDepth: number;
  readonly coverageSignalNonzeroBinCount: number;
  readonly driverComposedRecordCount: number;
  readonly driverVisiblePayloadRecordCount: number;
  readonly driverStableBandReady: boolean;
  readonly driverReadyBandTileCount: number;
  readonly driverExpectedBandTileCount: number;
  readonly visibleReadSampleCount: number;
  readonly storeRecordCount: number;
  readonly paintedRecordCount: number;
  readonly rowsMeshRecordCount: number;
  readonly rowsVertexCount: number;
  readonly rowsMeshVisible: boolean;
  readonly rowsMeshAlpha: number;
  readonly readDisplayMode: string | null;
  readonly bounds: { readonly topPx: number; readonly heightPx: number } | null;
  readonly forensics: Readonly<Record<string, unknown>>;
}

export async function readImportedBamLane(
  page: Page,
  expectedBamPath: string
): Promise<ImportedBamLane | null> {
  return page.evaluate((bamPath) => {
    const store = (
      window as unknown as {
        __laneContractStore?: {
          getState: () => {
            lanesByOwnerId: Record<
              string,
              Array<{
                assemblyId: string;
                visible: boolean;
                dataset: {
                  trackId: string;
                  source?: { bamPath?: string; indexPath?: string; generation?: unknown };
                };
              }>
            >;
          };
        };
      }
    ).__laneContractStore;
    if (!store) return null;
    for (const lanes of Object.values(store.getState().lanesByOwnerId)) {
      const lane = lanes.find(
        (candidate) => candidate.visible && candidate.dataset.source?.bamPath === bamPath
      );
      if (lane) {
        return {
          assemblyId: lane.assemblyId,
          trackId: lane.dataset.trackId,
          bamPath: lane.dataset.source?.bamPath ?? '',
          indexPath: lane.dataset.source?.indexPath ?? null,
          generationKey: lane.dataset.source?.generation
            ? JSON.stringify(lane.dataset.source.generation)
            : null,
        };
      }
    }
    return null;
  }, expectedBamPath);
}

export async function frameAssemblyLocus(
  page: Page,
  range: Readonly<{ start: number; end: number }>
): Promise<void> {
  const accepted = await page.evaluate(({ start, end }) => {
    const runtime = window as unknown as {
      __test?: {
        workspaceViewer?: {
          setViewport?: (range: { start: number; end: number }) => void;
        };
      };
      __webglFireCameraChange?: (kind: string) => void;
      __webglRenderer?: { requestRender?: () => void };
    };
    const setViewport = runtime.__test?.workspaceViewer?.setViewport;
    if (!setViewport) return false;
    setViewport({ start, end });
    runtime.__webglFireCameraChange?.('zoom');
    runtime.__webglRenderer?.requestRender?.();
    return true;
  }, range);
  expect(accepted, 'indexed viewer viewport bridge is unavailable').toBe(true);
}

export async function readPileupTruth(
  page: Page,
  trackId: string,
  renderer: Readonly<{ instanceId: string }> | null = null
): Promise<PileupTruth> {
  const input = { expectedTrackId: trackId, expectedInstanceId: renderer?.instanceId ?? null };
  return page.evaluate(({ expectedTrackId, expectedInstanceId }) => {
    const runtime = window as unknown as {
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          laneContract?: {
            trackDiagnostics?: Record<string, Record<string, unknown>>;
            trackScreenBounds?: Record<string, { topPx: number; heightPx: number }>;
            trackDataRecordCounts?: Record<string, number>;
          };
          trackScreenBounds?: Record<string, { topPx: number; heightPx: number }>;
        };
      };
      __tileEngineDebug?: () => Record<string, unknown>;
      __tileEnginePublishedFeedSnapshot?: (trackId: string) => unknown;
      __tileEngineFeed?: unknown;
      __webglStateSnapshot?: () => {
        instances?: Array<{
          instanceId?: string;
          visible?: boolean;
          app?: { alive?: boolean };
          genome?: { name?: string; length?: number } | null;
          renderer?: { rendererDebug?: unknown };
        }>;
      };
      __laneContractStore?: {
        getState: () => {
          lanesByOwnerId: Record<string, Array<{ visible: boolean; dataset: { trackId: string } }>>;
        };
      };
    };
    const webglInstances = runtime.__webglStateSnapshot?.().instances ?? [];
    const visibleInstance = webglInstances.find(
      (instance) =>
        instance.visible === true &&
        instance.app?.alive === true &&
        (expectedInstanceId === null || instance.instanceId === expectedInstanceId)
    );
    const registrySnapshot = visibleInstance?.renderer?.rendererDebug as
      | {
          laneContract?: {
            trackDiagnostics?: Record<string, Record<string, unknown>>;
            trackScreenBounds?: Record<string, { topPx: number; heightPx: number }>;
            trackDataRecordCounts?: Record<string, number>;
          };
          trackScreenBounds?: Record<string, { topPx: number; heightPx: number }>;
        }
      | undefined;
    const snapshot =
      expectedInstanceId === null
        ? (runtime.__webglRenderer?.getRendererDebugSnapshot?.() ?? registrySnapshot)
        : registrySnapshot;
    const diagnostic = snapshot?.laneContract?.trackDiagnostics?.[expectedTrackId] ?? {};
    const bounds = snapshot?.trackScreenBounds ?? snapshot?.laneContract?.trackScreenBounds ?? {};
    const drivers = runtime.__tileEngineDebug?.() ?? {};
    const driver = drivers[expectedTrackId] as
      | {
          readComposition?: {
            composedRecordCount?: unknown;
            payloadReadCount?: unknown;
            stableBandReady?: unknown;
            readyBandTileCount?: unknown;
            expectedBandTileCount?: unknown;
          };
        }
      | undefined;
    const number = (value: unknown): number => (typeof value === 'number' ? value : 0);
    return {
      activeCoverageBinSize: number(diagnostic.activeCoverageBinSize),
      coverageSignalMaxDepth: number(diagnostic.coverageSignalMaxDepth),
      coverageSignalNonzeroBinCount: number(diagnostic.coverageSignalNonzeroBinCount),
      driverComposedRecordCount: number(driver?.readComposition?.composedRecordCount),
      driverVisiblePayloadRecordCount: number(driver?.readComposition?.payloadReadCount),
      driverStableBandReady: driver?.readComposition?.stableBandReady === true,
      driverReadyBandTileCount: number(driver?.readComposition?.readyBandTileCount),
      driverExpectedBandTileCount: number(driver?.readComposition?.expectedBandTileCount),
      visibleReadSampleCount: Array.isArray(diagnostic.visibleReadSamples)
        ? diagnostic.visibleReadSamples.length
        : 0,
      storeRecordCount: number(snapshot?.laneContract?.trackDataRecordCounts?.[expectedTrackId]),
      paintedRecordCount: number(diagnostic.recordCount),
      rowsMeshRecordCount: number(diagnostic.rowsMeshRecordCount),
      rowsVertexCount: number(diagnostic.rowsVertexCount),
      rowsMeshVisible: diagnostic.rowsMeshVisible === true,
      rowsMeshAlpha: number(diagnostic.rowsMeshAlpha),
      readDisplayMode:
        typeof diagnostic.readDisplayMode === 'string' ? diagnostic.readDisplayMode : null,
      bounds: bounds[expectedTrackId] ?? null,
      forensics: {
        diagnostic,
        driver: driver ?? null,
        publishedFeed: runtime.__tileEnginePublishedFeedSnapshot?.(expectedTrackId) ?? null,
        lastFeed: runtime.__tileEngineFeed ?? null,
        visibleInstanceId: visibleInstance?.instanceId ?? null,
        visibleGenome: visibleInstance?.genome ?? null,
        diagnosticTrackIds: Object.keys(snapshot?.laneContract?.trackDiagnostics ?? {}),
        driverTrackIds: Object.keys(drivers),
        laneBuckets: Object.fromEntries(
          Object.entries(runtime.__laneContractStore?.getState().lanesByOwnerId ?? {}).map(
            ([ownerId, lanes]) => [
              ownerId,
              lanes.map((lane) => ({ visible: lane.visible, trackId: lane.dataset.trackId })),
            ]
          )
        ),
      },
    };
  }, input);
}

export function isPositiveCoverageAndExactReads(
  truth: PileupTruth,
  expectedReadCount: number
): boolean {
  return (
    truth.coverageSignalMaxDepth > 0 &&
    truth.coverageSignalNonzeroBinCount > 0 &&
    isExactVisibleReadMesh(truth, expectedReadCount)
  );
}

export function isExactVisibleReadMesh(truth: PileupTruth, expectedReadCount: number): boolean {
  return (
    truth.driverComposedRecordCount === expectedReadCount &&
    truth.storeRecordCount === expectedReadCount &&
    truth.paintedRecordCount === expectedReadCount &&
    truth.rowsMeshRecordCount === expectedReadCount &&
    truth.rowsVertexCount > 0 &&
    truth.rowsMeshVisible &&
    truth.rowsMeshAlpha > 0.5 &&
    (truth.readDisplayMode === 'reads' || truth.readDisplayMode === 'blend') &&
    truth.bounds !== null &&
    truth.bounds.heightPx > 0
  );
}
