import type { Feature } from '../../../types';
import type { UnifiedLayout } from '../shared/track-layout';
import type {
  CompiledBroadSurfaceAdmissionProvenanceV1,
  CompiledBroadSurfaceManifestV2,
} from '../overview/bounded-annotation-broad-surface';
import type { CompiledBroadSurfacePixiPresenterV2 } from '../overview/compiled-broad-surface-pixi-presenter';
import type {
  PrepackedAnnotationSceneMetadata,
  PrepackedAnnotationSceneOwnerSnapshot,
  PrepackedAnnotationSceneStatus,
} from '../overview/prepacked-annotation-scene';
import type { AnnotationPolicyGpuRuntimeV1 } from '../overview/annotation-policy-gpu-instances-v1';
import type { PrebuiltAnnotationRasterContractMatch } from '../overview/prebuilt-annotation-raster-contract';
import { getRetainedLinearTranscriptPackDebugSnapshot } from '../overview/retained-linear-transcript-layer';
import { PREPACKED_ANNOTATION_INTERACTION_INDEX_V2 } from '../overview/prepacked-annotation-interaction-index-v2';
import {
  isOutlineOnlyFeature,
  normalizeAnnotationLayerTypes as annotationFeatureNormalizeLayerTypes,
} from './annotation-feature-semantics';
import { visualGroupsForLayerTypes } from './annotation-presentation-owners';
import {
  annotationDebugLayoutSnapshot,
  type AnnotationPresentationDebugSnapshot,
} from './annotation-presentation-debug';
import type { AnnotationDrawAuditSnapshot } from './annotation-draw-audit';
import type {
  CompiledBroadSurfaceSteadyRosterV2,
  CompiledBroadSurfaceTrackOwnerV2,
} from './indexed-compiled-broad-frame';
import {
  ANNOTATION_OVERLAY_COLD_GESTURE_SNAPSHOT_V1,
  type AnnotationColdGestureOwnerId,
  type AnnotationOverlayColdGestureSnapshot,
  type AnnotationOverlayDebugSnapshot,
} from './annotation-overlay-types';

const EMPTY_COLD_GESTURE_STRING_VALUES = Object.freeze([]) as readonly string[];
const EMPTY_COLD_GESTURE_NUMBER_VALUES = Object.freeze([]) as readonly number[];

export type AnnotationSnapshotResident = {
  ownerKey: string;
  policyGeneration?: number;
  viewportDetailPresentationAdmitted?: boolean;
  visiblePartitionCount?: number;
  visibleInstanceCount?: number;
  metadata: Pick<
    PrepackedAnnotationSceneMetadata,
    'trackType' | 'artifactKey' | 'genomeIdentity' | 'genomeLengthBp'
  > &
    Partial<PrepackedAnnotationSceneMetadata>;
  input?: {
    gpuReadyScene?: { featureIndices?: ArrayLike<number> } | null;
    viewportDetail?: {
      coverageStartBp?: number | null;
      coverageEndBp?: number | null;
      handoffStartBp?: number | null;
      handoffEndBp?: number | null;
    } | null;
    interactionIndex?: {
      featureCount: number;
      primitiveCount: number;
    } | null;
  };
  layer?: {
    isGpuPrepared?: boolean;
    isPresenting?: boolean;
    getSubmissionDebug?(): {
      activeMode: string | null;
      hiddenByIsoformMembershipInstanceCount: number;
      hiddenByLaneCapInstanceCount: number;
    };
    getPresentationLayoutDebug?(): {
      screenAnchorYCssPx: number;
      viewportWidthCssPx: number;
      viewportHeightCssPx: number;
    };
    getAdmissionValidationDebug?(): {
      trustedV4Admission: boolean;
      trustedDetailPacketAdmission: boolean;
      directFineIndexValidationCount: number;
      directFineIndexRecordScanCardinality: number;
    };
  };
};

export type AnnotationSnapshotMap<T> = {
  readonly size: number;
  get(key: string): T | undefined;
  has(key: string): boolean;
  keys(): Iterable<string>;
  values(): Iterable<T>;
};

export type AnnotationSnapshotSources = {
  retained: {
    prebuiltRasterContractForLastFrame: PrebuiltAnnotationRasterContractMatch;
    presentationVisible: boolean;
    genomeWideTextureCacheLayer: {
      runtimeTexturePresenting?: boolean;
      prebuiltTexturePresenting?: boolean;
      prebuiltCompositeCount?: number;
      prebuiltWidthPx?: number;
      prebuiltResolution?: number;
      hasPrebuilt(): boolean;
    } | null;
    prebuiltRasterEligibleForLastFrame: boolean;
    retainedLinearTranscriptLayer: { isPresenting?: boolean } | null;
    retainedLinearTranscriptBlockCount: number;
    retainedLinearFeatureLayer: { isPresenting?: boolean } | null;
    retainedLinearBinCount: number;
    lastDrawnFeatureCount: number;
    lastImmediateDrawnLayerTypes: ReadonlySet<string>;
    retainedLinearDataBuilds: number;
    retainedLinearTranscriptBuilds: number;
    buildPresentationDebugSnapshot(): AnnotationPresentationDebugSnapshot;
    overviewBinDrawCount: number;
    retainedLinearTranscriptStaleHolds: number;
    retainedLinearTranscriptLastBuildCause: string;
    retainedLinearTranscriptVisibleFeatureCount: number;
    lastRetainedTranscriptDecorationsDrawn: boolean;
    retainedLinearSourceWindow: {
      startBp: number;
      endBp: number;
      features: Feature[];
    } | null;
    renderCallCount: number;
    geometryRebuildCount: number;
    geometryCacheHitCount: number;
    lastRenderMode: AnnotationOverlayDebugSnapshot['lastRenderMode'];
    lastGeometryRebuildReasons: string[];
    lastOverviewAggregationEnabled: boolean;
    lastOverviewAggregationCacheHit: boolean;
    lastOverviewPassthroughFeatureCount: number;
    lastOverviewDensityAtlasBinBp: number;
    lastOverviewDensityAtlasSampleScreenPx: number;
    lastOverviewDensityAtlasLevelCount: number;
    lastOverviewDensityAtlasEstimatedBinCount: number;
    lastOverviewDensityAtlasWasCoarsened: boolean;
    lastOverviewDensityAtlasBudgetExceeded: boolean;
    lastOverviewLodCompressionBlend: number;
    lastOverviewLodFullShapeBlend: number;
    lastOverviewCacheMs: number;
    lastOverviewImmediateBlendMs: number;
    lastDrawAudit: AnnotationDrawAuditSnapshot | null;
  };
  prepacked: {
    prepackedAnnotationSceneLastCompleteOwnerKeys: ReadonlyArray<string>;
    prepackedAnnotationSceneResidents: AnnotationSnapshotMap<AnnotationSnapshotResident>;
    prepackedAnnotationPolicyGeneration: number;
    prepackedAnnotationSceneOwnerMetadata: PrepackedAnnotationSceneMetadata | null;
    prepackedAnnotationRuntimePolicy: AnnotationPolicyGpuRuntimeV1 | null;
    prepackedAnnotationSceneOwnerGeneration: number;
    prepackedAnnotationSceneOwnerKey: string | null;
    prepackedAnnotationSceneResidentGeneration: number;
    prepackedAnnotationSceneLayer: {
      isGpuPrepared?: boolean;
      getAdmissionValidationDebug(): {
        trustedV4Admission: boolean;
        trustedDetailPacketAdmission: boolean;
        directFineIndexValidationCount: number;
        directFineIndexRecordScanCardinality: number;
      };
    } | null;
    prepackedAnnotationSceneInput: object | null;
    prepackedAnnotationSceneStatus: PrepackedAnnotationSceneStatus;
    prepackedAnnotationSceneLayerCreates: number;
    prepackedAnnotationSceneLayerDestroys: number;
    prepackedAnnotationSceneGpuPreparations: number;
    prepackedAnnotationSceneVisiblePartitionCount: number;
    prepackedAnnotationSceneVisibleInstanceCount: number;
    prepackedAnnotationSceneStartupBuilds: number;
    retiredPrepackedAnnotationSceneLayers: { readonly size: number };
    prepackedAnnotationSceneCameraUpdates: number;
    prepackedAnnotationInteractionCouplingValidationCount: number;
    prepackedAnnotationInteractionCouplingPrimitiveScanCardinality: number;
    prepackedAnnotationTrustedV4AdmissionCount: number;
  };
  compiled: {
    compiledBroadSurfaceManifest: CompiledBroadSurfaceManifestV2 | null;
    compiledBroadSurfaceProvenance: CompiledBroadSurfaceAdmissionProvenanceV1 | null;
    compiledBroadSurfacePresenter: CompiledBroadSurfacePixiPresenterV2 | null;
    compiledBroadSurfaceTrackOwners: { values(): Iterable<CompiledBroadSurfaceTrackOwnerV2> };
    compiledBroadSurfacePresentingLayerTypes(): string[];
    compiledBroadSurfaceOwnerForTrack(trackType: string): CompiledBroadSurfaceTrackOwnerV2 | null;
    compiledBroadSurfaceProvenanceIsCurrent(
      manifest: CompiledBroadSurfaceManifestV2 | null,
      provenance: CompiledBroadSurfaceAdmissionProvenanceV1 | null
    ): boolean;
    requestedPrepackedAnnotationSceneResidentForTrack(
      trackType: string
    ): AnnotationSnapshotResident | null;
    compiledBroadAnnotationInteractionResidentGeneration: number;
    compiledBroadSurfaceSteadyRoster: Pick<
      CompiledBroadSurfaceSteadyRosterV2,
      'isoformMode' | 'laneLimit'
    > | null;
    compiledBroadSurfacePlanStatus: AnnotationOverlayDebugSnapshot['compiledBroadSurfacePlanStatus'];
    compiledBroadAnnotationInteractionResidents: Pick<
      AnnotationSnapshotMap<unknown>,
      'has' | 'keys'
    >;
    compiledBroadSurfaceRgbaAdmissions: number;
    compiledBroadSurfaceGpuPreuploads: number;
    compiledBroadSurfaceExplicitRgbaCopyBytes: number;
    compiledBroadSurfaceGpuPreuploadedBytes: number;
    compiledBroadSurfacePostPresentGpuUploads: number;
    compiledBroadSurfacePostPresentGpuUploadBytes: number;
    compiledBroadSurfacePlanDerivationCount: number;
    compiledBroadSurfaceCameraContractCreateCount: number;
    compiledBroadSurfaceFastCameraMailboxCreateCount: number;
    compiledBroadSurfaceGpuPreuploadFailures: number;
  };
  layout: {
    genomeLength: number;
    features: ReadonlyArray<Pick<Feature, 'type'>>;
    _layout: UnifiedLayout | null;
    maxAnnotationLane: number;
    maxCdsLane: number;
  };
  searchFocus: {
    annotationSearchFocusMaskDrawCount: number;
    annotationSearchFocusPrimitiveDrawCount: number;
    annotationSearchFocusResolvedTrackId: string | null;
    annotationSearchFocusResolvedCanonicalIdentity: string | null;
    annotationSearchFocusPresentationLane: number | null;
  };
  hits: {
    hitCache: { length: number };
    prepackedAnnotationInteractionQueries: number;
    prepackedAnnotationInteractionLastVisitedNodes: number;
    prepackedAnnotationInteractionMaxVisitedNodes: number;
    prepackedAnnotationInteractionLastPrimitiveCandidates: number;
    prepackedAnnotationInteractionP99Ms(): number;
    prepackedAnnotationInteractionMaxMs: number;
  };
  outlines: {
    lastInteractionOutlineCommandCount: number;
  };
  residentPages: {
    annotationResidentPageStore: {
      residentPageCount: number;
      residentByteCount: number;
    } | null;
    residentAnnotationPageSnapshotApplies: number;
    residentAnnotationPageFlatGraphSkips: number;
    residentAnnotationViewportSelectionStatus: 'unavailable' | 'ready' | 'incomplete';
    residentAnnotationViewportSelectionQueries: number;
    residentAnnotationViewportSelectedPageCount: number;
    residentAnnotationViewportSelectedFeatureCount: number;
    residentAnnotationViewportExpectedPageCount: number;
    residentAnnotationViewportMissingPageCount: number;
    residentAnnotationViewportCoverageComplete: boolean;
    residentAnnotationViewportProducerCoverageComplete: boolean;
  };
  tilePyramid: {
    rtt: {
      isPresenting?: boolean;
      visibleLayerCount?: number;
      presentingTileCount?: number;
      buildCount?: number;
      compositeCount?: number;
      drawLevel?: number | null;
      targetLevel?: number | null;
    } | null;
    vector: {
      isPresenting?: boolean;
      visibleLayerCount?: number;
      presentingBlockCount?: number;
      coverageComplete?: boolean;
    } | null;
  };
  leftover: {
    annotationLayerTypesForPresentation(): string[];
    annotationRequestedLayerTypes: readonly string[];
    prepackedAnnotationScenePresentingResidents(): AnnotationSnapshotResident[];
    graphics: { visible: boolean };
    currentGenomeIdentity: string;
    currentAnnotationSourceFingerprint: string | null;
    currentAnnotationPlacementFingerprint: string | null;
    retainedTranscriptDecorationBuilds: number;
    getPrepackedAnnotationSceneOwnerSnapshot(): PrepackedAnnotationSceneOwnerSnapshot;
    labelIndex: number;
    labelPool: ReadonlyArray<{ alpha: number; resolution: number }>;
    curvedLabels: {
      destroy?(): void;
      reset?(): void;
      activeCount?: number;
      activeRotations?: number[];
      activeFontSizes?: number[];
      activeScales?: number[];
      activeResolutions?: number[];
      activePositions?: Array<{ x: number; y: number }>;
    };
    featureEnvelope(feature: Feature): unknown;
  };
};

export type AnnotationSnapshotHost = AnnotationSnapshotSources['retained'] &
  AnnotationSnapshotSources['prepacked'] &
  AnnotationSnapshotSources['compiled'] &
  AnnotationSnapshotSources['layout'] &
  AnnotationSnapshotSources['searchFocus'] &
  AnnotationSnapshotSources['hits'] &
  AnnotationSnapshotSources['outlines'] &
  AnnotationSnapshotSources['residentPages'] &
  AnnotationSnapshotSources['leftover'] & {
    tilePyramidVectorCompositor: AnnotationSnapshotSources['tilePyramid']['vector'];
    rttGlyphTilePyramidCompositor: AnnotationSnapshotSources['tilePyramid']['rtt'];
  };

function coldGestureRequestedRoster(
  sources: AnnotationSnapshotSources,
  requestedLayerTypes: readonly string[]
): {
  lastCompleteLayerTypes: string[];
  requestedCompiledRosterComplete: boolean;
  requestedLayerM_RNAOnly: boolean;
  prepackedRequestedResidents: Array<AnnotationSnapshotResident | null>;
  prepackedRequestedResidentCount: number;
  requestedResidentTracks: ReadonlyArray<{
    trackType: string;
    ownerKey: string | null;
    prepared: boolean;
    admitted: boolean;
    payloadFeatureCount: number;
    visiblePartitionCount: number;
    visibleInstanceCount: number;
    presenting: boolean;
    activeMode: string | null;
    hiddenByIsoformMembershipInstanceCount: number;
    hiddenByLaneCapInstanceCount: number;
    coverageStartBp: number | null;
    coverageEndBp: number | null;
  }>;
  prepackedRequestedResidentRosterReady: boolean;
  prepackedRequestedSingleResident: AnnotationSnapshotResident | null;
} {
  const { prepacked, compiled, leftover } = sources;
  const lastCompleteLayerTypes = prepacked.prepackedAnnotationSceneLastCompleteOwnerKeys.flatMap(
    (ownerKey) => {
      const resident = prepacked.prepackedAnnotationSceneResidents.get(ownerKey);
      return resident ? [resident.metadata.trackType] : [];
    }
  );
  const requestedCompiledRosterComplete = requestedLayerTypes.every((trackType) => {
    const owner = compiled.compiledBroadSurfaceOwnerForTrack(trackType);
    return Boolean(
      owner &&
      owner.presenter.isPresenting &&
      compiled.compiledBroadSurfaceProvenanceIsCurrent(owner.manifest, owner.provenance) &&
      owner.presenter.missingCellCount === 0
    );
  });
  const prepackedRequestedResidents = requestedLayerTypes.map((trackType) =>
    compiled.requestedPrepackedAnnotationSceneResidentForTrack(trackType)
  );
  const prepackedRequestedResidentCount = prepackedRequestedResidents.filter(
    (resident): resident is AnnotationSnapshotResident => resident !== null
  ).length;
  const requestedResidentTracks = requestedLayerTypes.map((trackType, index) => {
    const resident = prepackedRequestedResidents[index];
    const submission = resident?.layer?.getSubmissionDebug?.();
    return Object.freeze({
      trackType,
      ownerKey: resident?.ownerKey ?? null,
      prepared: resident?.layer?.isGpuPrepared ?? false,
      admitted: resident?.viewportDetailPresentationAdmitted ?? false,
      payloadFeatureCount: resident?.input?.gpuReadyScene?.featureIndices?.length ?? 0,
      visiblePartitionCount: resident?.visiblePartitionCount ?? 0,
      visibleInstanceCount: resident?.visibleInstanceCount ?? 0,
      presenting: resident?.layer?.isPresenting ?? false,
      activeMode: submission?.activeMode ?? null,
      hiddenByIsoformMembershipInstanceCount:
        submission?.hiddenByIsoformMembershipInstanceCount ?? 0,
      hiddenByLaneCapInstanceCount: submission?.hiddenByLaneCapInstanceCount ?? 0,
      coverageStartBp: resident?.input?.viewportDetail?.coverageStartBp ?? null,
      coverageEndBp: resident?.input?.viewportDetail?.coverageEndBp ?? null,
    });
  });
  const prepackedRequestedResidentRosterReady =
    requestedLayerTypes.length > 0 &&
    prepackedRequestedResidentCount === requestedLayerTypes.length &&
    prepackedRequestedResidents.every(
      (resident) =>
        resident !== null &&
        resident.layer?.isGpuPrepared === true &&
        resident.policyGeneration === prepacked.prepackedAnnotationPolicyGeneration
    );
  return {
    lastCompleteLayerTypes,
    requestedCompiledRosterComplete,
    requestedLayerM_RNAOnly:
      leftover.annotationRequestedLayerTypes.length === 1 &&
      leftover.annotationRequestedLayerTypes[0] === 'mRNA',
    prepackedRequestedResidents,
    prepackedRequestedResidentCount,
    requestedResidentTracks,
    prepackedRequestedResidentRosterReady,
    prepackedRequestedSingleResident:
      prepackedRequestedResidentRosterReady && prepackedRequestedResidents.length === 1
        ? prepackedRequestedResidents[0]
        : null,
  };
}

function coldGestureActiveIdentity(args: {
  sources: AnnotationSnapshotSources;
  soleOwnerCount: number;
  soleOwnerLayerTypes: readonly string[];
  compiledBroadRasterVisible: boolean;
  prepackedVisible: boolean;
  prepackedPresentingResidents: ReturnType<
    AnnotationSnapshotSources['leftover']['prepackedAnnotationScenePresentingResidents']
  >;
  runtimePolicy: AnnotationSnapshotSources['prepacked']['prepackedAnnotationRuntimePolicy'];
}): {
  activeSingleTrackType: string | null;
  activeOwnerKey: string | null;
  activeArtifactKey: string | null;
  activeOwnerGeneration: number;
  activeRuntimePolicy:
    | AnnotationSnapshotSources['prepacked']['prepackedAnnotationRuntimePolicy']
    | {
        isoformMode: string;
        laneLimit: number | null;
      };
} {
  const { compiled, prepacked } = args.sources;
  const activeSingleTrackType =
    args.soleOwnerCount === 1 && args.soleOwnerLayerTypes.length === 1
      ? args.soleOwnerLayerTypes[0]
      : null;
  const activeCompiledOwner =
    activeSingleTrackType === null
      ? null
      : compiled.compiledBroadSurfaceOwnerForTrack(activeSingleTrackType);
  const activePrepackedResident =
    args.prepackedPresentingResidents.length === 1 ? args.prepackedPresentingResidents[0] : null;
  return {
    activeSingleTrackType,
    activeOwnerKey: args.compiledBroadRasterVisible
      ? (activeCompiledOwner?.provenance.prepackedOwnerKey ?? null)
      : args.prepackedVisible
        ? (activePrepackedResident?.ownerKey ?? null)
        : null,
    activeArtifactKey: args.compiledBroadRasterVisible
      ? (activeCompiledOwner?.provenance.prepackedArtifactKey ?? null)
      : args.prepackedVisible
        ? (activePrepackedResident?.metadata.artifactKey ?? null)
        : null,
    activeOwnerGeneration: args.compiledBroadRasterVisible
      ? compiled.compiledBroadAnnotationInteractionResidentGeneration
      : args.prepackedVisible
        ? prepacked.prepackedAnnotationSceneOwnerGeneration
        : 0,
    activeRuntimePolicy:
      args.compiledBroadRasterVisible && compiled.compiledBroadSurfaceSteadyRoster
        ? {
            isoformMode: compiled.compiledBroadSurfaceSteadyRoster.isoformMode,
            laneLimit: compiled.compiledBroadSurfaceSteadyRoster.laneLimit,
          }
        : args.runtimePolicy,
  };
}

function compiledBroadColdReads(sources: AnnotationSnapshotSources): {
  compiledBroadLoadedOwners: CompiledBroadSurfaceTrackOwnerV2[];
  compiledBroadRasterLayerTypes: readonly string[];
  compiledBroadPrimaryOwner: CompiledBroadSurfaceTrackOwnerV2 | null;
  compiledBroadPresenter: CompiledBroadSurfaceTrackOwnerV2['presenter'] | null;
  compiledBroadProvenance: CompiledBroadSurfaceTrackOwnerV2['provenance'] | null;
  compiledBroadCold: ReturnType<
    CompiledBroadSurfaceTrackOwnerV2['presenter']['getColdGestureSnapshot']
  > | null;
  compiledBroadRasterVisible: boolean;
  compiledBroadRasterProvenanceValid: boolean;
} {
  const { compiled, retained } = sources;
  const compiledBroadLoadedOwners = [
    compiled.compiledBroadSurfaceManifest &&
    compiled.compiledBroadSurfaceProvenance &&
    compiled.compiledBroadSurfacePresenter
      ? {
          manifest: compiled.compiledBroadSurfaceManifest,
          provenance: compiled.compiledBroadSurfaceProvenance,
          presenter: compiled.compiledBroadSurfacePresenter,
        }
      : null,
    ...compiled.compiledBroadSurfaceTrackOwners.values(),
  ].filter((owner): owner is CompiledBroadSurfaceTrackOwnerV2 => owner !== null);
  const compiledBroadPrimaryOwner =
    compiledBroadLoadedOwners.find(
      ({ presenter }) => presenter === compiled.compiledBroadSurfacePresenter
    ) ??
    compiledBroadLoadedOwners[0] ??
    null;
  const compiledBroadRasterLayerTypes = compiled.compiledBroadSurfacePresentingLayerTypes();
  return {
    compiledBroadLoadedOwners,
    compiledBroadRasterLayerTypes,
    compiledBroadPrimaryOwner,
    compiledBroadPresenter: compiledBroadPrimaryOwner?.presenter ?? null,
    compiledBroadProvenance: compiledBroadPrimaryOwner?.provenance ?? null,
    compiledBroadCold: compiledBroadPrimaryOwner?.presenter?.getColdGestureSnapshot() ?? null,
    compiledBroadRasterVisible:
      retained.presentationVisible && compiledBroadRasterLayerTypes.length > 0,
    compiledBroadRasterProvenanceValid:
      compiledBroadLoadedOwners.length > 0 &&
      compiledBroadLoadedOwners.every(({ manifest, provenance }) =>
        compiled.compiledBroadSurfaceProvenanceIsCurrent(manifest, provenance)
      ),
  };
}

function coldGestureSurfaceVisibility(
  sources: AnnotationSnapshotSources,
  compiledBroadRasterVisible: boolean
): {
  runtimeGenomeWideTextureVisible: boolean;
  legacyPrebuiltRasterVisible: boolean;
  prebuiltRasterVisible: boolean;
  rasterOwnerCount: number;
  overviewGlyphTilesVisible: boolean;
  overviewGlyphTilesCoverageComplete: boolean;
  compiledVectorVisible: boolean;
  compiledVectorCoverageComplete: boolean;
  prepackedPresentingResidents: ReturnType<
    AnnotationSnapshotSources['leftover']['prepackedAnnotationScenePresentingResidents']
  >;
  prepackedSubmittedPartitionCount: number;
  prepackedSubmittedInstanceCount: number;
  prepackedVisible: boolean;
  retainedTranscriptVisible: boolean;
  retainedSourceShapeVisible: boolean;
  retainedVisible: boolean;
  immediateLiveVisible: boolean;
  soleOwnerCount: number;
} {
  const { retained, tilePyramid, leftover } = sources;
  const runtimeGenomeWideTextureVisible =
    retained.presentationVisible &&
    (retained.genomeWideTextureCacheLayer?.runtimeTexturePresenting ?? false);
  const legacyPrebuiltRasterVisible =
    retained.presentationVisible &&
    (retained.genomeWideTextureCacheLayer?.prebuiltTexturePresenting ?? false);
  const prebuiltRasterVisible = legacyPrebuiltRasterVisible || compiledBroadRasterVisible;
  const rasterOwnerCount = Number(legacyPrebuiltRasterVisible) + Number(compiledBroadRasterVisible);
  const overviewGlyphTilesVisible =
    retained.presentationVisible &&
    (tilePyramid.rtt?.isPresenting ?? false) &&
    (tilePyramid.rtt?.visibleLayerCount ?? 0) > 0;
  const compiledVectorVisible =
    retained.presentationVisible &&
    (tilePyramid.vector?.isPresenting ?? false) &&
    (tilePyramid.vector?.visibleLayerCount ?? 0) > 0 &&
    (tilePyramid.vector?.presentingBlockCount ?? 0) > 0;
  const prepackedPresentingResidents = leftover.prepackedAnnotationScenePresentingResidents();
  const prepackedPresenting =
    retained.presentationVisible && prepackedPresentingResidents.length > 0;
  const prepackedSubmittedPartitionCount = prepackedPresenting
    ? prepackedPresentingResidents.reduce(
        (count, resident) => count + (resident.visiblePartitionCount ?? 0),
        0
      )
    : 0;
  const prepackedSubmittedInstanceCount = prepackedPresenting
    ? prepackedPresentingResidents.reduce(
        (count, resident) => count + (resident.visibleInstanceCount ?? 0),
        0
      )
    : 0;
  const prepackedVisible =
    prepackedPresenting &&
    prepackedSubmittedPartitionCount > 0 &&
    prepackedSubmittedInstanceCount > 0;
  const retainedTranscriptVisible =
    retained.presentationVisible &&
    (retained.retainedLinearTranscriptLayer?.isPresenting ?? false) &&
    retained.retainedLinearTranscriptBlockCount > 0;
  const retainedSourceShapeVisible =
    retained.presentationVisible &&
    (retained.retainedLinearFeatureLayer?.isPresenting ?? false) &&
    retained.retainedLinearBinCount > 0;
  const retainedVisible = retainedTranscriptVisible || retainedSourceShapeVisible;
  const immediateLiveVisible =
    retained.presentationVisible && leftover.graphics.visible && retained.lastDrawnFeatureCount > 0;
  return {
    runtimeGenomeWideTextureVisible,
    legacyPrebuiltRasterVisible,
    prebuiltRasterVisible,
    rasterOwnerCount,
    overviewGlyphTilesVisible,
    overviewGlyphTilesCoverageComplete: overviewGlyphTilesVisible,
    compiledVectorVisible,
    compiledVectorCoverageComplete:
      compiledVectorVisible && (tilePyramid.vector?.coverageComplete ?? false),
    prepackedPresentingResidents,
    prepackedSubmittedPartitionCount,
    prepackedSubmittedInstanceCount,
    prepackedVisible,
    retainedTranscriptVisible,
    retainedSourceShapeVisible,
    retainedVisible,
    immediateLiveVisible,
    soleOwnerCount:
      rasterOwnerCount +
      Number(overviewGlyphTilesVisible) +
      Number(compiledVectorVisible) +
      Number(prepackedVisible) +
      Number(retainedVisible) +
      Number(immediateLiveVisible),
  };
}

type ColdGestureSoleOwner = {
  soleOwnerId: AnnotationColdGestureOwnerId | null;
  soleOwnerRole: 'floor' | 'exact' | 'live' | null;
  soleOwnerLayerTypes: readonly string[];
  soleOwnerCoverageComplete: boolean;
};

function resolveColdGestureSoleOwner(args: {
  soleOwnerCount: number;
  compiledBroadRasterVisible: boolean;
  legacyPrebuiltRasterVisible: boolean;
  compiledBroadRasterLayerTypes: readonly string[];
  rasterLayers: readonly string[];
  compiledBroadRasterProvenanceValid: boolean;
  requestedCompiledRosterComplete: boolean;
  prebuiltRasterEligibleForLastFrame: boolean;
  prebuiltRasterContractMatch: boolean;
  legacyPrebuiltRasterArtifactM_RNAOnly: boolean;
  overviewGlyphTilesVisible: boolean;
  requestedLayerTypes: readonly string[];
  overviewGlyphTilesCoverageComplete: boolean;
  compiledVectorVisible: boolean;
  compiledVectorCoverageComplete: boolean;
  prepackedVisible: boolean;
  prepackedPresentingResidents: readonly AnnotationSnapshotResident[];
  prepackedAnnotationPolicyGeneration: number;
  prepackedSubmittedPartitionCount: number;
  prepackedSubmittedInstanceCount: number;
  retainedVisible: boolean;
  retainedTranscriptVisible: boolean;
  retainedSourceShapeVisible: boolean;
  immediateLiveVisible: boolean;
  lastImmediateDrawnLayerTypes: ReadonlySet<string>;
}): ColdGestureSoleOwner {
  if (args.soleOwnerCount !== 1) {
    return {
      soleOwnerId: null,
      soleOwnerRole: null,
      soleOwnerLayerTypes: EMPTY_COLD_GESTURE_STRING_VALUES,
      soleOwnerCoverageComplete: false,
    };
  }
  if (args.compiledBroadRasterVisible || args.legacyPrebuiltRasterVisible) {
    return {
      soleOwnerId: args.compiledBroadRasterVisible
        ? 'compiled-broad-raster-surface'
        : 'compiled-raster-surface',
      soleOwnerRole: args.compiledBroadRasterVisible
        ? 'exact'
        : args.prebuiltRasterEligibleForLastFrame
          ? 'exact'
          : 'floor',
      soleOwnerLayerTypes: args.compiledBroadRasterVisible
        ? args.compiledBroadRasterLayerTypes
        : args.rasterLayers,
      soleOwnerCoverageComplete: args.compiledBroadRasterVisible
        ? args.compiledBroadRasterProvenanceValid && args.requestedCompiledRosterComplete
        : args.prebuiltRasterContractMatch && args.legacyPrebuiltRasterArtifactM_RNAOnly,
    };
  }
  if (args.overviewGlyphTilesVisible) {
    return {
      soleOwnerId: 'overview-glyph-tile-surface',
      soleOwnerRole: 'exact',
      soleOwnerLayerTypes: args.requestedLayerTypes,
      soleOwnerCoverageComplete: args.overviewGlyphTilesCoverageComplete,
    };
  }
  if (args.compiledVectorVisible) {
    return {
      soleOwnerId: 'compiled-vector-surface',
      soleOwnerRole: 'exact',
      soleOwnerLayerTypes: args.requestedLayerTypes,
      soleOwnerCoverageComplete: args.compiledVectorCoverageComplete,
    };
  }
  if (args.prepackedVisible) {
    return {
      soleOwnerId: 'prepacked-partitioned-vector-surface',
      soleOwnerRole: 'exact',
      soleOwnerLayerTypes: annotationFeatureNormalizeLayerTypes(
        args.prepackedPresentingResidents.map(
          ({ metadata: residentMetadata }) => residentMetadata.trackType
        )
      ),
      soleOwnerCoverageComplete:
        args.prepackedPresentingResidents.every(
          (resident) =>
            resident.layer?.isGpuPrepared === true &&
            resident.policyGeneration === args.prepackedAnnotationPolicyGeneration
        ) &&
        args.prepackedSubmittedPartitionCount > 0 &&
        args.prepackedSubmittedInstanceCount > 0,
    };
  }
  if (args.retainedVisible) {
    return {
      soleOwnerId: 'active-segment-retained-surface',
      soleOwnerRole: 'exact',
      soleOwnerLayerTypes: args.requestedLayerTypes,
      soleOwnerCoverageComplete: args.retainedTranscriptVisible && !args.retainedSourceShapeVisible,
    };
  }
  if (args.immediateLiveVisible) {
    return {
      soleOwnerId: 'single-chrom-live-surface',
      soleOwnerRole: 'live',
      soleOwnerLayerTypes: annotationFeatureNormalizeLayerTypes([
        ...args.lastImmediateDrawnLayerTypes,
      ]),
      soleOwnerCoverageComplete:
        args.lastImmediateDrawnLayerTypes.size === 1 &&
        args.lastImmediateDrawnLayerTypes.has('mRNA'),
    };
  }
  return {
    soleOwnerId: null,
    soleOwnerRole: null,
    soleOwnerLayerTypes: EMPTY_COLD_GESTURE_STRING_VALUES,
    soleOwnerCoverageComplete: false,
  };
}

function coldGestureSoleOwnerContractValid(args: {
  requestedLayerTypes: readonly string[];
  soleOwnerLayerTypes: readonly string[];
  soleOwnerCount: number;
  soleOwnerRole: ColdGestureSoleOwner['soleOwnerRole'];
  soleOwnerCoverageComplete: boolean;
  runtimeGenomeWideTextureVisible: boolean;
}): boolean {
  return (
    args.requestedLayerTypes.length > 0 &&
    args.requestedLayerTypes.length === args.soleOwnerLayerTypes.length &&
    args.requestedLayerTypes.every(
      (trackType, index) => args.soleOwnerLayerTypes[index] === trackType
    ) &&
    args.soleOwnerCount === 1 &&
    args.soleOwnerRole !== 'floor' &&
    args.soleOwnerCoverageComplete &&
    !args.runtimeGenomeWideTextureVisible
  );
}

function coldGesturePrebuiltRasterSnapshotFields(args: {
  sources: AnnotationSnapshotSources;
  rasterOwnerCount: number;
  compiledBroadRasterVisible: boolean;
  compiledBroadRasterProvenanceValid: boolean;
  compiledBroadLoadedOwners: CompiledBroadSurfaceTrackOwnerV2[];
  compiledBroadProvenance: CompiledBroadSurfaceTrackOwnerV2['provenance'] | null;
  compiledBroadPresenter: CompiledBroadSurfaceTrackOwnerV2['presenter'] | null;
  prebuiltRasterVisible: boolean;
  legacyPrebuiltRasterVisible: boolean;
  prebuiltRasterArtifactM_RNAOnly: boolean;
}): Pick<
  AnnotationOverlayColdGestureSnapshot,
  | 'prebuiltRasterLoaded'
  | 'prebuiltRasterVisible'
  | 'legacyPrebuiltRasterVisible'
  | 'rasterOwnerCount'
  | 'prebuiltRasterEligible'
  | 'prebuiltRasterContractMatch'
  | 'prebuiltRasterSourceMatch'
  | 'prebuiltRasterPlacementMatch'
  | 'prebuiltRasterArtifactM_RNAOnly'
  | 'prebuiltRasterSourceFingerprint'
  | 'prebuiltRasterPlacementFingerprint'
  | 'prebuiltRasterCompositeCount'
> {
  const { retained } = args.sources;
  const compiledMatch = args.compiledBroadRasterProvenanceValid;
  const legacy = retained.prebuiltRasterContractForLastFrame;
  return {
    prebuiltRasterLoaded:
      (retained.genomeWideTextureCacheLayer?.hasPrebuilt() ?? false) ||
      (args.compiledBroadLoadedOwners.length > 0 && compiledMatch),
    prebuiltRasterVisible: args.prebuiltRasterVisible,
    legacyPrebuiltRasterVisible: args.legacyPrebuiltRasterVisible,
    rasterOwnerCount: args.rasterOwnerCount,
    prebuiltRasterEligible:
      retained.prebuiltRasterEligibleForLastFrame || args.compiledBroadRasterVisible,
    prebuiltRasterContractMatch:
      args.rasterOwnerCount === 1 &&
      (args.compiledBroadRasterVisible ? compiledMatch : legacy.contractMatch),
    prebuiltRasterSourceMatch:
      args.rasterOwnerCount === 1 &&
      (args.compiledBroadRasterVisible ? compiledMatch : legacy.sourceMatch),
    prebuiltRasterPlacementMatch:
      args.rasterOwnerCount === 1 &&
      (args.compiledBroadRasterVisible ? compiledMatch : legacy.placementMatch),
    prebuiltRasterArtifactM_RNAOnly: args.prebuiltRasterArtifactM_RNAOnly,
    prebuiltRasterSourceFingerprint:
      args.compiledBroadRasterVisible && args.rasterOwnerCount === 1
        ? (args.compiledBroadProvenance?.sourceFingerprint ?? null)
        : legacy.artifactSourceFingerprint,
    prebuiltRasterPlacementFingerprint:
      args.compiledBroadRasterVisible && args.rasterOwnerCount === 1
        ? (args.compiledBroadProvenance?.placementFingerprint ?? null)
        : legacy.artifactPlacementFingerprint,
    prebuiltRasterCompositeCount:
      (retained.genomeWideTextureCacheLayer?.prebuiltCompositeCount ?? 0) +
      (args.compiledBroadPresenter?.atomicCommitCount ?? 0),
  };
}

function coldGestureCompiledBroadSnapshotFields(args: {
  sources: AnnotationSnapshotSources;
  compiledBroadLoadedOwners: CompiledBroadSurfaceTrackOwnerV2[];
  compiledBroadRasterVisible: boolean;
  compiledBroadRasterProvenanceValid: boolean;
  compiledBroadProvenance: CompiledBroadSurfaceTrackOwnerV2['provenance'] | null;
  compiledBroadPresenter: CompiledBroadSurfaceTrackOwnerV2['presenter'] | null;
  compiledBroadCold: ReturnType<
    CompiledBroadSurfaceTrackOwnerV2['presenter']['getColdGestureSnapshot']
  > | null;
  compiledBroadInteractionRequestedOwnerKey: string | null;
}): Pick<
  AnnotationOverlayColdGestureSnapshot,
  | 'compiledBroadRasterLoaded'
  | 'compiledBroadRasterVisible'
  | 'compiledBroadRasterProvenanceValid'
  | 'compiledBroadRasterProvenanceManifestFingerprint'
  | 'compiledBroadRasterProvenanceSourceFingerprint'
  | 'compiledBroadRasterProvenancePlacementFingerprint'
  | 'compiledBroadRasterProvenancePrepackedOwnerKey'
  | 'compiledBroadRasterProvenancePrepackedArtifactKey'
  | 'compiledBroadRasterHoldingLastGood'
  | 'compiledBroadRasterPlanStatus'
  | 'compiledBroadRasterResidentCellCount'
  | 'compiledBroadRasterSubmittedCellCount'
  | 'compiledBroadRasterMissingCellCount'
  | 'compiledBroadRasterActiveLevelIds'
  | 'compiledBroadRasterActiveMipWeights'
  | 'compiledBroadRasterActiveResidentCellIds'
  | 'compiledBroadRasterSubmittedCellIds'
  | 'compiledBroadRasterVectorSubmissionCount'
  | 'compiledBroadRasterRuntimeCellCompileCount'
  | 'compiledBroadRasterRuntimeDurableWriteCount'
  | 'compiledBroadInteractionResidentGeneration'
  | 'compiledBroadInteractionRequestedOwnerPresent'
  | 'compiledBroadRasterMeshCreationCount'
  | 'compiledBroadRasterShaderCreationCount'
  | 'compiledBroadRasterGeometryCreationCount'
> {
  const { compiled } = args.sources;
  const provenance = args.compiledBroadProvenance;
  const presenter = args.compiledBroadPresenter;
  const cold = args.compiledBroadCold;
  return {
    compiledBroadRasterLoaded:
      args.compiledBroadLoadedOwners.length > 0 && args.compiledBroadRasterProvenanceValid,
    compiledBroadRasterVisible: args.compiledBroadRasterVisible,
    compiledBroadRasterProvenanceValid: args.compiledBroadRasterProvenanceValid,
    compiledBroadRasterProvenanceManifestFingerprint: provenance?.manifestFingerprint ?? null,
    compiledBroadRasterProvenanceSourceFingerprint: provenance?.sourceFingerprint ?? null,
    compiledBroadRasterProvenancePlacementFingerprint: provenance?.placementFingerprint ?? null,
    compiledBroadRasterProvenancePrepackedOwnerKey: provenance?.prepackedOwnerKey ?? null,
    compiledBroadRasterProvenancePrepackedArtifactKey: provenance?.prepackedArtifactKey ?? null,
    compiledBroadRasterHoldingLastGood: presenter?.holdingLastGood ?? false,
    compiledBroadRasterPlanStatus: compiled.compiledBroadSurfacePlanStatus,
    compiledBroadRasterResidentCellCount: presenter?.residentCellCount ?? 0,
    compiledBroadRasterSubmittedCellCount: presenter?.submittedCellCount ?? 0,
    compiledBroadRasterMissingCellCount: presenter?.missingCellCount ?? 0,
    compiledBroadRasterActiveLevelIds: cold?.activeLevelIds ?? EMPTY_COLD_GESTURE_STRING_VALUES,
    compiledBroadRasterActiveMipWeights: cold?.activeMipWeights ?? EMPTY_COLD_GESTURE_NUMBER_VALUES,
    compiledBroadRasterActiveResidentCellIds:
      cold?.activeResidentCellIds ?? EMPTY_COLD_GESTURE_STRING_VALUES,
    compiledBroadRasterSubmittedCellIds: cold?.submittedCellIds ?? EMPTY_COLD_GESTURE_STRING_VALUES,
    compiledBroadRasterVectorSubmissionCount: 0,
    compiledBroadRasterRuntimeCellCompileCount: cold?.runtimeCellCompileCount ?? 0,
    compiledBroadRasterRuntimeDurableWriteCount: cold?.runtimeDurableWriteCount ?? 0,
    compiledBroadInteractionResidentGeneration:
      compiled.compiledBroadAnnotationInteractionResidentGeneration,
    compiledBroadInteractionRequestedOwnerPresent:
      args.compiledBroadInteractionRequestedOwnerKey !== null &&
      compiled.compiledBroadAnnotationInteractionResidents.has(
        args.compiledBroadInteractionRequestedOwnerKey
      ),
    compiledBroadRasterMeshCreationCount: presenter?.meshCreationCount ?? 0,
    compiledBroadRasterShaderCreationCount: presenter?.shaderCreationCount ?? 0,
    compiledBroadRasterGeometryCreationCount: presenter?.geometryCreationCount ?? 0,
  };
}

function coldGesturePrepackedSnapshotFields(args: {
  sources: AnnotationSnapshotSources;
  metadata: AnnotationSnapshotSources['prepacked']['prepackedAnnotationSceneOwnerMetadata'];
  runtimePolicy: AnnotationSnapshotSources['prepacked']['prepackedAnnotationRuntimePolicy'];
  prepackedRequestedResidentCount: number;
  prepackedRequestedResidentRosterReady: boolean;
  prepackedRequestedSingleResident: AnnotationSnapshotResident | null;
  prepackedSubmittedPartitionCount: number;
  prepackedSubmittedInstanceCount: number;
}): Pick<
  AnnotationOverlayColdGestureSnapshot,
  | 'prepackedOwnerKey'
  | 'prepackedOwnerGeneration'
  | 'prepackedResidentRosterGeneration'
  | 'prepackedRequestedResidentCount'
  | 'prepackedRequestedResidentRosterReady'
  | 'prepackedRequestedSingleResidentOwnerKey'
  | 'prepackedRequestedSingleResidentArtifactKey'
  | 'prepackedRequestedSingleResidentCoverageStartBp'
  | 'prepackedRequestedSingleResidentCoverageEndBp'
  | 'prepackedRequestedSingleResidentHandoffStartBp'
  | 'prepackedRequestedSingleResidentHandoffEndBp'
  | 'prepackedRequestedSingleResidentPresentationAdmitted'
  | 'prepackedLoaded'
  | 'prepackedStatus'
  | 'prepackedGpuPrepared'
  | 'prepackedMetadataGenomeIdentity'
  | 'prepackedMetadataGenomeLengthBp'
  | 'prepackedMetadataPartitionSpanBp'
  | 'prepackedMetadataArtifactKey'
  | 'prepackedMetadataThemeMode'
  | 'prepackedMetadataTrackType'
  | 'prepackedMetadataAnnotationBarHeightPx'
  | 'prepackedMetadataLaneAlgorithmToken'
  | 'prepackedMetadataMapperContractToken'
  | 'prepackedMetadataGeometryContractToken'
  | 'prepackedMetadataInteractionContractToken'
  | 'prepackedRuntimeIsoformMode'
  | 'prepackedRuntimeLaneLimit'
  | 'prepackedPolicyGeneration'
  | 'prepackedSubmittedPartitionCount'
  | 'prepackedSubmittedInstanceCount'
  | 'prepackedSceneLayerCreates'
  | 'prepackedSceneLayerDestroys'
  | 'prepackedSceneGpuPreparations'
  | 'prepackedSceneVisiblePartitionCount'
  | 'prepackedSceneVisibleInstanceCount'
  | 'prepackedSceneStartupBuilds'
> {
  const { prepacked } = args.sources;
  const { metadata, runtimePolicy, prepackedRequestedSingleResident: resident } = args;
  return {
    prepackedOwnerKey: prepacked.prepackedAnnotationSceneOwnerKey,
    prepackedOwnerGeneration: prepacked.prepackedAnnotationSceneOwnerGeneration,
    prepackedResidentRosterGeneration: prepacked.prepackedAnnotationSceneResidentGeneration,
    prepackedRequestedResidentCount: args.prepackedRequestedResidentCount,
    prepackedRequestedResidentRosterReady: args.prepackedRequestedResidentRosterReady,
    prepackedRequestedSingleResidentOwnerKey: resident?.ownerKey ?? null,
    prepackedRequestedSingleResidentArtifactKey: resident?.metadata.artifactKey ?? null,
    prepackedRequestedSingleResidentCoverageStartBp:
      resident?.input?.viewportDetail?.coverageStartBp ?? null,
    prepackedRequestedSingleResidentCoverageEndBp:
      resident?.input?.viewportDetail?.coverageEndBp ?? null,
    prepackedRequestedSingleResidentHandoffStartBp:
      resident?.input?.viewportDetail?.handoffStartBp ?? null,
    prepackedRequestedSingleResidentHandoffEndBp:
      resident?.input?.viewportDetail?.handoffEndBp ?? null,
    prepackedRequestedSingleResidentPresentationAdmitted:
      resident?.viewportDetailPresentationAdmitted ?? null,
    prepackedLoaded:
      prepacked.prepackedAnnotationSceneLayer !== null &&
      prepacked.prepackedAnnotationSceneInput !== null &&
      prepacked.prepackedAnnotationSceneOwnerKey !== null,
    prepackedStatus: prepacked.prepackedAnnotationSceneStatus,
    prepackedGpuPrepared: prepacked.prepackedAnnotationSceneLayer?.isGpuPrepared ?? false,
    prepackedMetadataGenomeIdentity: metadata?.genomeIdentity ?? null,
    prepackedMetadataGenomeLengthBp: metadata?.genomeLengthBp ?? null,
    prepackedMetadataPartitionSpanBp: metadata?.partitionSpanBp ?? null,
    prepackedMetadataArtifactKey: metadata?.artifactKey ?? null,
    prepackedMetadataThemeMode: metadata?.themeMode ?? null,
    prepackedMetadataTrackType: metadata?.trackType ?? null,
    prepackedMetadataAnnotationBarHeightPx: metadata?.annotationBarHeightPx ?? null,
    prepackedMetadataLaneAlgorithmToken: metadata?.laneAlgorithmToken ?? null,
    prepackedMetadataMapperContractToken: metadata?.mapperContractToken ?? null,
    prepackedMetadataGeometryContractToken: metadata?.geometryContractToken ?? null,
    prepackedMetadataInteractionContractToken: metadata?.interactionContractToken ?? null,
    prepackedRuntimeIsoformMode: runtimePolicy?.isoformMode ?? null,
    prepackedRuntimeLaneLimit: runtimePolicy?.laneLimit ?? null,
    prepackedPolicyGeneration: prepacked.prepackedAnnotationPolicyGeneration,
    prepackedSubmittedPartitionCount: args.prepackedSubmittedPartitionCount,
    prepackedSubmittedInstanceCount: args.prepackedSubmittedInstanceCount,
    prepackedSceneLayerCreates: prepacked.prepackedAnnotationSceneLayerCreates,
    prepackedSceneLayerDestroys: prepacked.prepackedAnnotationSceneLayerDestroys,
    prepackedSceneGpuPreparations: prepacked.prepackedAnnotationSceneGpuPreparations,
    prepackedSceneVisiblePartitionCount: prepacked.prepackedAnnotationSceneVisiblePartitionCount,
    prepackedSceneVisibleInstanceCount: prepacked.prepackedAnnotationSceneVisibleInstanceCount,
    prepackedSceneStartupBuilds: prepacked.prepackedAnnotationSceneStartupBuilds,
  };
}

export function getColdGestureSnapshot(
  sources: AnnotationSnapshotSources
): AnnotationOverlayColdGestureSnapshot {
  const { leftover, retained, prepacked, layout, tilePyramid } = sources;
  const {
    compiledBroadLoadedOwners,
    compiledBroadRasterLayerTypes,
    compiledBroadPresenter,
    compiledBroadProvenance,
    compiledBroadCold,
    compiledBroadRasterVisible,
    compiledBroadRasterProvenanceValid,
  } = compiledBroadColdReads(sources);
  const requestedLayerTypes = leftover.annotationLayerTypesForPresentation();
  const {
    lastCompleteLayerTypes,
    requestedCompiledRosterComplete,
    requestedLayerM_RNAOnly,
    requestedResidentTracks,
    prepackedRequestedResidentCount,
    prepackedRequestedResidentRosterReady,
    prepackedRequestedSingleResident,
  } = coldGestureRequestedRoster(sources, requestedLayerTypes);
  const rasterLayers = retained.prebuiltRasterContractForLastFrame.artifactLayerTypes;
  const compiledBroadInteractionRequestedOwnerKey =
    compiledBroadProvenance?.prepackedOwnerKey ?? null;
  const legacyPrebuiltRasterArtifactM_RNAOnly =
    rasterLayers.length === 1 && rasterLayers[0] === 'mRNA';
  const compiledBroadRasterArtifactM_RNAOnly =
    compiledBroadRasterProvenanceValid && requestedLayerM_RNAOnly;
  const {
    runtimeGenomeWideTextureVisible,
    legacyPrebuiltRasterVisible,
    prebuiltRasterVisible,
    rasterOwnerCount,
    overviewGlyphTilesVisible,
    overviewGlyphTilesCoverageComplete,
    compiledVectorVisible,
    compiledVectorCoverageComplete,
    prepackedPresentingResidents,
    prepackedSubmittedPartitionCount,
    prepackedSubmittedInstanceCount,
    prepackedVisible,
    retainedTranscriptVisible,
    retainedSourceShapeVisible,
    retainedVisible,
    immediateLiveVisible,
    soleOwnerCount,
  } = coldGestureSurfaceVisibility(sources, compiledBroadRasterVisible);
  const prebuiltRasterArtifactM_RNAOnly =
    rasterOwnerCount === 1 &&
    (compiledBroadRasterVisible
      ? compiledBroadRasterArtifactM_RNAOnly
      : legacyPrebuiltRasterArtifactM_RNAOnly);
  const { soleOwnerId, soleOwnerRole, soleOwnerLayerTypes, soleOwnerCoverageComplete } =
    resolveColdGestureSoleOwner({
      soleOwnerCount,
      compiledBroadRasterVisible,
      legacyPrebuiltRasterVisible,
      compiledBroadRasterLayerTypes,
      rasterLayers,
      compiledBroadRasterProvenanceValid,
      requestedCompiledRosterComplete,
      prebuiltRasterEligibleForLastFrame: retained.prebuiltRasterEligibleForLastFrame,
      prebuiltRasterContractMatch: retained.prebuiltRasterContractForLastFrame.contractMatch,
      legacyPrebuiltRasterArtifactM_RNAOnly,
      overviewGlyphTilesVisible,
      requestedLayerTypes,
      overviewGlyphTilesCoverageComplete,
      compiledVectorVisible,
      compiledVectorCoverageComplete,
      prepackedVisible,
      prepackedPresentingResidents,
      prepackedAnnotationPolicyGeneration: prepacked.prepackedAnnotationPolicyGeneration,
      prepackedSubmittedPartitionCount,
      prepackedSubmittedInstanceCount,
      retainedVisible,
      retainedTranscriptVisible,
      retainedSourceShapeVisible,
      immediateLiveVisible,
      lastImmediateDrawnLayerTypes: retained.lastImmediateDrawnLayerTypes,
    });
  const metadata = prepacked.prepackedAnnotationSceneOwnerMetadata;
  const runtimePolicy = prepacked.prepackedAnnotationRuntimePolicy;
  const packReceipt = getRetainedLinearTranscriptPackDebugSnapshot();
  const soleOwnerContractValid = coldGestureSoleOwnerContractValid({
    requestedLayerTypes,
    soleOwnerLayerTypes,
    soleOwnerCount,
    soleOwnerRole,
    soleOwnerCoverageComplete,
    runtimeGenomeWideTextureVisible,
  });
  const activeIdentity = coldGestureActiveIdentity({
    sources,
    soleOwnerCount,
    soleOwnerLayerTypes,
    compiledBroadRasterVisible,
    prepackedVisible,
    prepackedPresentingResidents,
    runtimePolicy,
  });
  const {
    activeSingleTrackType,
    activeOwnerKey,
    activeArtifactKey,
    activeOwnerGeneration,
    activeRuntimePolicy,
  } = activeIdentity;

  return {
    contract: ANNOTATION_OVERLAY_COLD_GESTURE_SNAPSHOT_V1,
    genomeIdentity: leftover.currentGenomeIdentity,
    genomeLengthBp: layout.genomeLength,
    presentationVisible: retained.presentationVisible,
    requestedLayerTypes,
    lastCompleteLayerTypes,
    requestedResidentTracks,
    requestedLayerM_RNAOnly,
    soleOwnerCount,
    soleOwnerId,
    soleOwnerRole,
    soleOwnerLayerTypes,
    soleOwnerVisualGroups: visualGroupsForLayerTypes(soleOwnerLayerTypes),
    soleOwnerCoverageComplete,
    soleOwnerContractValid,
    activeOwnerKey,
    activeOwnerGeneration,
    activeArtifactKey,
    activeSourceIdentity: activeOwnerKey === null ? null : leftover.currentGenomeIdentity,
    activeTrackType: activeSingleTrackType,
    activeRuntimeIsoformMode: activeRuntimePolicy?.isoformMode ?? null,
    activeRuntimeLaneLimit: activeRuntimePolicy?.laneLimit ?? null,
    activePolicyGeneration: prepacked.prepackedAnnotationPolicyGeneration,
    activeSourceFingerprint:
      activeOwnerKey !== null ? leftover.currentAnnotationSourceFingerprint : null,
    activePlacementFingerprint:
      activeOwnerKey !== null ? leftover.currentAnnotationPlacementFingerprint : null,
    runtimeGenomeWideTextureVisible,
    ...coldGesturePrebuiltRasterSnapshotFields({
      sources,
      rasterOwnerCount,
      compiledBroadRasterVisible,
      compiledBroadRasterProvenanceValid,
      compiledBroadLoadedOwners,
      compiledBroadProvenance,
      compiledBroadPresenter,
      prebuiltRasterVisible,
      legacyPrebuiltRasterVisible,
      prebuiltRasterArtifactM_RNAOnly,
    }),
    ...coldGestureCompiledBroadSnapshotFields({
      sources,
      compiledBroadLoadedOwners,
      compiledBroadRasterVisible,
      compiledBroadRasterProvenanceValid,
      compiledBroadProvenance,
      compiledBroadPresenter,
      compiledBroadCold,
      compiledBroadInteractionRequestedOwnerKey,
    }),
    overviewGlyphTilesVisible,
    overviewGlyphTilesCoverageComplete,
    overviewGlyphTilesBuildCount: tilePyramid.rtt?.buildCount ?? 0,
    overviewGlyphTilesCompositeCount: tilePyramid.rtt?.compositeCount ?? 0,
    compiledVectorVisible,
    compiledVectorCoverageComplete,
    retainedTranscriptVisible,
    retainedSourceShapeVisible,
    immediateLiveVisible,
    ...coldGesturePrepackedSnapshotFields({
      sources,
      metadata,
      runtimePolicy,
      prepackedRequestedResidentCount,
      prepackedRequestedResidentRosterReady,
      prepackedRequestedSingleResident,
      prepackedSubmittedPartitionCount,
      prepackedSubmittedInstanceCount,
    }),
    retainedLinearDataBuilds: retained.retainedLinearDataBuilds,
    retainedLinearTranscriptBuilds: retained.retainedLinearTranscriptBuilds,
    retainedLinearTranscriptPacks: packReceipt.count,
    retainedTranscriptDecorationBuilds: leftover.retainedTranscriptDecorationBuilds,
  };
}

function currentCompiledSurfaceProvenanceValid(
  compiled: AnnotationSnapshotSources['compiled']
): boolean {
  const { compiledBroadSurfaceManifest, compiledBroadSurfaceProvenance } = compiled;
  return compiled.compiledBroadSurfaceProvenanceIsCurrent(
    compiledBroadSurfaceManifest,
    compiledBroadSurfaceProvenance
  );
}

export function getDebugSnapshot(
  sources: AnnotationSnapshotSources
): AnnotationOverlayDebugSnapshot {
  const {
    retained,
    leftover,
    prepacked,
    residentPages,
    compiled,
    outlines,
    searchFocus,
    layout,
    hits,
    tilePyramid,
  } = sources;
  const presentation = retained.buildPresentationDebugSnapshot();
  const presentingPrepackedResidents = leftover.prepackedAnnotationScenePresentingResidents();
  const activatedPrepackedResident = prepacked.prepackedAnnotationSceneOwnerKey
    ? (prepacked.prepackedAnnotationSceneResidents.get(
        prepacked.prepackedAnnotationSceneOwnerKey
      ) ?? null)
    : null;
  const diagnosticPrepackedResidents =
    presentingPrepackedResidents.length > 0
      ? presentingPrepackedResidents
      : activatedPrepackedResident
        ? [activatedPrepackedResident]
        : [];
  const diagnosticPrepackedInteractionReady =
    diagnosticPrepackedResidents.length > 0 &&
    diagnosticPrepackedResidents.every(({ input }) => input?.interactionIndex != null);
  const sourceWindowFeatureSamples =
    retained.retainedLinearSourceWindow?.features.slice(0, 8).map((feature) => ({
      id: feature.id,
      type: feature.type,
      start: feature.start,
      end: feature.end,
      lane: feature.lane,
      cdsLane: feature.cdsLane ?? null,
      exonCount: feature.exons?.length ?? 0,
      cdsCount: feature.cds?.length ?? 0,
      outlineOnly: isOutlineOnlyFeature(feature),
      laneEnvelopeResolved: leftover.featureEnvelope(feature) !== null,
    })) ?? [];
  return {
    straightLabelCount: leftover.labelIndex,
    straightLabelAlphas: leftover.labelPool
      .slice(0, leftover.labelIndex)
      .map((label) => label.alpha),
    straightLabelResolutions: leftover.labelPool
      .slice(0, leftover.labelIndex)
      .map((label) => label.resolution),
    curvedGlyphCount: leftover.curvedLabels.activeCount ?? 0,
    curvedGlyphRotations: leftover.curvedLabels.activeRotations ?? [],
    curvedGlyphFontSizes: leftover.curvedLabels.activeFontSizes ?? [],
    curvedGlyphScales: leftover.curvedLabels.activeScales ?? [],
    curvedGlyphResolutions: leftover.curvedLabels.activeResolutions ?? [],
    curvedGlyphPositions: leftover.curvedLabels.activePositions ?? [],
    overviewBinDrawCount: retained.overviewBinDrawCount,
    retainedLinearDataBuilds: retained.retainedLinearDataBuilds,
    retainedLinearBinCount: retained.retainedLinearBinCount,
    retainedLinearTranscriptBuilds: retained.retainedLinearTranscriptBuilds,
    retainedLinearTranscriptPacks: getRetainedLinearTranscriptPackDebugSnapshot().count,
    residentAnnotationPageCount: residentPages.annotationResidentPageStore?.residentPageCount ?? 0,
    residentAnnotationPageBytes: residentPages.annotationResidentPageStore?.residentByteCount ?? 0,
    residentAnnotationPageSnapshotApplies: residentPages.residentAnnotationPageSnapshotApplies,
    residentAnnotationPageFlatGraphSkips: residentPages.residentAnnotationPageFlatGraphSkips,
    residentAnnotationViewportSelectionStatus:
      residentPages.residentAnnotationViewportSelectionStatus,
    residentAnnotationViewportSelectionQueries:
      residentPages.residentAnnotationViewportSelectionQueries,
    residentAnnotationViewportSelectedPageCount:
      residentPages.residentAnnotationViewportSelectedPageCount,
    residentAnnotationViewportSelectedFeatureCount:
      residentPages.residentAnnotationViewportSelectedFeatureCount,
    residentAnnotationViewportExpectedPageCount:
      residentPages.residentAnnotationViewportExpectedPageCount,
    residentAnnotationViewportMissingPageCount:
      residentPages.residentAnnotationViewportMissingPageCount,
    residentAnnotationViewportCoverageComplete:
      residentPages.residentAnnotationViewportCoverageComplete,
    residentAnnotationViewportProducerCoverageComplete:
      residentPages.residentAnnotationViewportProducerCoverageComplete,
    retainedLinearTranscriptBlockCount: retained.retainedLinearTranscriptBlockCount,
    retainedLinearTranscriptStaleHolds: retained.retainedLinearTranscriptStaleHolds,
    retainedLinearTranscriptLastBuildCause: retained.retainedLinearTranscriptLastBuildCause,
    retainedTranscriptDecorationBuilds: leftover.retainedTranscriptDecorationBuilds,
    prebuiltGenomeWideTextureLoaded: retained.genomeWideTextureCacheLayer?.hasPrebuilt() ?? false,
    prebuiltGenomeWideTextureContractMatch:
      retained.prebuiltRasterContractForLastFrame.contractMatch,
    prebuiltGenomeWideTextureSourceMatch: retained.prebuiltRasterContractForLastFrame.sourceMatch,
    prebuiltGenomeWideTexturePlacementMatch:
      retained.prebuiltRasterContractForLastFrame.placementMatch,
    prebuiltGenomeWideTextureSourceFingerprint:
      retained.prebuiltRasterContractForLastFrame.artifactSourceFingerprint,
    prebuiltGenomeWideTexturePlacementFingerprint:
      retained.prebuiltRasterContractForLastFrame.artifactPlacementFingerprint,
    prebuiltGenomeWideTextureLayerTypes: [
      ...retained.prebuiltRasterContractForLastFrame.artifactLayerTypes,
    ],
    prebuiltGenomeWideTextureWidthPx: retained.genomeWideTextureCacheLayer?.prebuiltWidthPx ?? 0,
    prebuiltGenomeWideTextureResolution:
      retained.genomeWideTextureCacheLayer?.prebuiltResolution ?? 1,
    prebuiltGenomeWideComposites: retained.genomeWideTextureCacheLayer?.prebuiltCompositeCount ?? 0,
    compiledBroadSurfacePlanStatus: compiled.compiledBroadSurfacePlanStatus,
    compiledBroadSurfaceDiagnostics: compiled.compiledBroadSurfacePresenter?.diagnostics() ?? null,
    compiledBroadSurfaceProvenanceValid: currentCompiledSurfaceProvenanceValid(compiled),
    compiledBroadSurfaceProvenanceManifestFingerprint:
      compiled.compiledBroadSurfaceProvenance?.manifestFingerprint ?? null,
    compiledBroadSurfaceProvenanceSourceFingerprint:
      compiled.compiledBroadSurfaceProvenance?.sourceFingerprint ?? null,
    compiledBroadSurfaceProvenancePlacementFingerprint:
      compiled.compiledBroadSurfaceProvenance?.placementFingerprint ?? null,
    compiledBroadSurfaceProvenancePrepackedOwnerKey:
      compiled.compiledBroadSurfaceProvenance?.prepackedOwnerKey ?? null,
    compiledBroadSurfaceProvenancePrepackedArtifactKey:
      compiled.compiledBroadSurfaceProvenance?.prepackedArtifactKey ?? null,
    compiledBroadSurfaceRgbaAdmissions: compiled.compiledBroadSurfaceRgbaAdmissions,
    compiledBroadSurfaceGpuPreuploads: compiled.compiledBroadSurfaceGpuPreuploads,
    compiledBroadSurfaceExplicitRgbaCopyBytes: compiled.compiledBroadSurfaceExplicitRgbaCopyBytes,
    compiledBroadSurfaceGpuPreuploadedBytes: compiled.compiledBroadSurfaceGpuPreuploadedBytes,
    compiledBroadSurfacePostPresentGpuUploads: compiled.compiledBroadSurfacePostPresentGpuUploads,
    compiledBroadSurfacePostPresentGpuUploadBytes:
      compiled.compiledBroadSurfacePostPresentGpuUploadBytes,
    compiledBroadSurfacePlanDerivationCount: compiled.compiledBroadSurfacePlanDerivationCount,
    compiledBroadSurfaceCameraContractCreateCount:
      compiled.compiledBroadSurfaceCameraContractCreateCount,
    compiledBroadSurfaceFastCameraMailboxCreateCount:
      compiled.compiledBroadSurfaceFastCameraMailboxCreateCount,
    compiledBroadSurfaceGpuPreuploadFailures: compiled.compiledBroadSurfaceGpuPreuploadFailures,
    retainedLinearTranscriptVisibleFeatureCount:
      retained.retainedLinearTranscriptVisibleFeatureCount,
    retainedTranscriptDecorationsDrawn: retained.lastRetainedTranscriptDecorationsDrawn,
    retainedLinearSourceWindowStartBp: retained.retainedLinearSourceWindow?.startBp ?? null,
    retainedLinearSourceWindowEndBp: retained.retainedLinearSourceWindow?.endBp ?? null,
    retainedLinearSourceWindowFeatureCount:
      retained.retainedLinearSourceWindow?.features.length ?? 0,
    retainedLinearSourceWindowFeatureSamples: sourceWindowFeatureSamples,
    lastInteractionOutlineCommandCount: outlines.lastInteractionOutlineCommandCount,
    annotationSearchFocusMaskDrawCount: searchFocus.annotationSearchFocusMaskDrawCount,
    annotationSearchFocusPrimitiveDrawCount: searchFocus.annotationSearchFocusPrimitiveDrawCount,
    annotationSearchFocusResolvedTrackId: searchFocus.annotationSearchFocusResolvedTrackId,
    annotationSearchFocusResolvedCanonicalIdentity:
      searchFocus.annotationSearchFocusResolvedCanonicalIdentity,
    annotationSearchFocusPresentationLane: searchFocus.annotationSearchFocusPresentationLane,
    featureCount: layout.features.length,
    drawnFeatureCount: retained.lastDrawnFeatureCount,
    immediateDrawnLayerTypes: [...retained.lastImmediateDrawnLayerTypes].sort((a, b) =>
      a.localeCompare(b)
    ),
    hitRecords: hits.hitCache.length,
    renderCalls: retained.renderCallCount,
    geometryRebuilds: retained.geometryRebuildCount,
    geometryCacheHits: retained.geometryCacheHitCount,
    lastRenderMode: retained.lastRenderMode,
    lastGeometryRebuildReasons: retained.lastGeometryRebuildReasons,
    overviewAggregationEnabled: retained.lastOverviewAggregationEnabled,
    overviewAggregationCacheHit: retained.lastOverviewAggregationCacheHit,
    overviewPassthroughFeatureCount: retained.lastOverviewPassthroughFeatureCount,
    overviewDensityAtlasBinBp: retained.lastOverviewDensityAtlasBinBp,
    overviewDensityAtlasSampleScreenPx: retained.lastOverviewDensityAtlasSampleScreenPx,
    overviewDensityAtlasLevelCount: retained.lastOverviewDensityAtlasLevelCount,
    overviewDensityAtlasEstimatedBinCount: retained.lastOverviewDensityAtlasEstimatedBinCount,
    overviewDensityAtlasWasCoarsened: retained.lastOverviewDensityAtlasWasCoarsened,
    overviewDensityAtlasBudgetExceeded: retained.lastOverviewDensityAtlasBudgetExceeded,
    overviewLodCompressionBlend: retained.lastOverviewLodCompressionBlend,
    overviewLodFullShapeBlend: retained.lastOverviewLodFullShapeBlend,
    overviewCacheMs: retained.lastOverviewCacheMs,
    overviewImmediateBlendMs: retained.lastOverviewImmediateBlendMs,
    ...presentation,
    overviewGlyphTilesPresenting: tilePyramid.rtt?.isPresenting ?? false,
    overviewGlyphTilesDrawLevel: tilePyramid.rtt?.drawLevel ?? null,
    overviewGlyphTilesTargetLevel: tilePyramid.rtt?.targetLevel ?? null,
    overviewGlyphTilesPresentingTileCount: tilePyramid.rtt?.presentingTileCount ?? 0,
    overviewGlyphTilesBuildCount: tilePyramid.rtt?.buildCount ?? 0,
    overviewGlyphTilesCompositeCount: tilePyramid.rtt?.compositeCount ?? 0,
    prepackedAnnotationSceneLoaded: prepacked.prepackedAnnotationSceneLayer !== null,
    prepackedAnnotationSceneOwner: leftover.getPrepackedAnnotationSceneOwnerSnapshot(),
    prepackedAnnotationSceneStatus: prepacked.prepackedAnnotationSceneStatus,
    prepackedAnnotationSceneLayerCreates: prepacked.prepackedAnnotationSceneLayerCreates,
    prepackedAnnotationSceneLayerDestroys: prepacked.prepackedAnnotationSceneLayerDestroys,
    prepackedAnnotationSceneRetiredLayerCount: prepacked.retiredPrepackedAnnotationSceneLayers.size,
    prepackedAnnotationSceneGpuPreparations: prepacked.prepackedAnnotationSceneGpuPreparations,
    prepackedAnnotationSceneResidentGeneration:
      prepacked.prepackedAnnotationSceneResidentGeneration,
    prepackedAnnotationSceneResidentOwnerCount: prepacked.prepackedAnnotationSceneResidents.size,
    prepackedAnnotationScenePreparedOwnerKeys: [
      ...prepacked.prepackedAnnotationSceneResidents.keys(),
    ].sort((left, right) => left.localeCompare(right)),
    compiledBroadAnnotationInteractionResidentGeneration:
      compiled.compiledBroadAnnotationInteractionResidentGeneration,
    compiledBroadAnnotationInteractionPreparedOwnerKeys: [
      ...compiled.compiledBroadAnnotationInteractionResidents.keys(),
    ].sort((left, right) => left.localeCompare(right)),
    prepackedAnnotationSceneVisibleResidentOwnerKeys: [
      ...prepacked.prepackedAnnotationSceneResidents.values(),
    ]
      .filter(({ layer }) => layer?.isPresenting)
      .map(({ ownerKey }) => ownerKey)
      .sort((left, right) => left.localeCompare(right)),
    prepackedAnnotationSceneGpuPrepared:
      diagnosticPrepackedResidents.length > 0 &&
      diagnosticPrepackedResidents.every(({ layer }) => layer?.isGpuPrepared === true),
    prepackedAnnotationSceneCameraUpdates: prepacked.prepackedAnnotationSceneCameraUpdates,
    prepackedAnnotationSceneVisiblePartitionCount:
      prepacked.prepackedAnnotationSceneVisiblePartitionCount,
    prepackedAnnotationSceneVisibleInstanceCount:
      prepacked.prepackedAnnotationSceneVisibleInstanceCount,
    prepackedAnnotationScenePresentationLayouts: [
      ...prepacked.prepackedAnnotationSceneResidents.values(),
    ]
      .filter(({ layer }) => layer?.isPresenting)
      .map(({ ownerKey, metadata, layer }) => ({
        ownerKey,
        trackType: metadata.trackType,
        ...(layer?.getPresentationLayoutDebug?.() ?? {
          screenAnchorYCssPx: 0,
          viewportWidthCssPx: 0,
          viewportHeightCssPx: 0,
        }),
      }))
      .sort((left, right) => left.trackType.localeCompare(right.trackType)),
    prepackedAnnotationSceneStartupBuilds: prepacked.prepackedAnnotationSceneStartupBuilds,
    prepackedAnnotationInteractionReady: diagnosticPrepackedInteractionReady,
    prepackedAnnotationInteractionSchema: diagnosticPrepackedInteractionReady
      ? PREPACKED_ANNOTATION_INTERACTION_INDEX_V2
      : null,
    prepackedAnnotationInteractionFeatureCount: diagnosticPrepackedResidents.reduce(
      (count, resident) => count + (resident.input?.interactionIndex?.featureCount ?? 0),
      0
    ),
    prepackedAnnotationInteractionPrimitiveCount: diagnosticPrepackedResidents.reduce(
      (count, resident) => count + (resident.input?.interactionIndex?.primitiveCount ?? 0),
      0
    ),
    prepackedAnnotationInteractionVisualCouplingValidated: diagnosticPrepackedInteractionReady,
    prepackedAnnotationInteractionCouplingValidationCount:
      prepacked.prepackedAnnotationInteractionCouplingValidationCount,
    prepackedAnnotationInteractionCouplingPrimitiveScanCardinality:
      prepacked.prepackedAnnotationInteractionCouplingPrimitiveScanCardinality,
    prepackedAnnotationTrustedV4AdmissionCount:
      prepacked.prepackedAnnotationTrustedV4AdmissionCount,
    prepackedAnnotationDirectFineIndexValidationCount:
      prepacked.prepackedAnnotationSceneLayer?.getAdmissionValidationDebug()
        .directFineIndexValidationCount ?? 0,
    prepackedAnnotationDirectFineIndexRecordScanCardinality:
      prepacked.prepackedAnnotationSceneLayer?.getAdmissionValidationDebug()
        .directFineIndexRecordScanCardinality ?? 0,
    prepackedAnnotationTrustedV4LayerAdmission:
      diagnosticPrepackedResidents.length > 0 &&
      diagnosticPrepackedResidents.every(
        ({ layer }) => layer?.getAdmissionValidationDebug?.()?.trustedV4Admission === true
      ),
    prepackedAnnotationTrustedDirectBankLayerAdmission:
      diagnosticPrepackedResidents.length > 0 &&
      diagnosticPrepackedResidents.every(({ layer }) => {
        const admission = layer?.getAdmissionValidationDebug?.();
        return Boolean(admission?.trustedV4Admission || admission?.trustedDetailPacketAdmission);
      }),
    prepackedAnnotationTrustedLayerAdmissionRoutes: [
      ...new Set(
        diagnosticPrepackedResidents.flatMap(({ layer }) => {
          const admission = layer?.getAdmissionValidationDebug?.();
          return [
            ...(admission?.trustedV4Admission ? (['v4-artifact'] as const) : []),
            ...(admission?.trustedDetailPacketAdmission
              ? (['viewport-detail-packet'] as const)
              : []),
          ];
        })
      ),
    ],
    prepackedAnnotationInteractionQueries: hits.prepackedAnnotationInteractionQueries,
    prepackedAnnotationInteractionLastVisitedNodes:
      hits.prepackedAnnotationInteractionLastVisitedNodes,
    prepackedAnnotationInteractionMaxVisitedNodes:
      hits.prepackedAnnotationInteractionMaxVisitedNodes,
    prepackedAnnotationInteractionLastPrimitiveCandidates:
      hits.prepackedAnnotationInteractionLastPrimitiveCandidates,
    prepackedAnnotationInteractionP99Ms: hits.prepackedAnnotationInteractionP99Ms(),
    prepackedAnnotationInteractionMaxMs: hits.prepackedAnnotationInteractionMaxMs,
    layout: annotationDebugLayoutSnapshot(
      layout._layout,
      layout.maxAnnotationLane,
      layout.maxCdsLane
    ),
    drawAudit: retained.lastDrawAudit,
  };
}
