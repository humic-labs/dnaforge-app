import type { Graphics, Text } from 'pixi.js';
import { cdsConnectorCenterOffset } from '@waypoint/sequence-utils/rendering';
import type {
  AnnotationFlatPresentationSnapshot,
  Feature,
  Genome,
  RenderState,
} from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import { FeatureWindowIndex } from '../shared/feature-window-index';
import type { UnifiedLayout } from '../shared/track-layout';
import type { TrackContract } from '../shared/lane-contracts';
import { laneRoundedPillPolygon, normalizeBp, screenWidthToBp } from '../shared/lane-path';
import {
  cdsLabelStripOutlineCommand as annotationCdsLabelStripOutlineCommand,
  lanePillOutlineCommand as annotationLanePillOutlineCommand,
  type OutlineCommand,
} from './annotation-feature-geometry';
import { normalizeAnnotationLayerTypes } from './annotation-feature-semantics';
import { shouldRenderFeatureTextAtLod } from './feature-text-lod';
import type {
  AnnotationDrawAuditDecision,
  AnnotationDrawAuditSnapshot,
} from './annotation-draw-audit';
import { recordDrawAuditDecision as recordDrawAuditDecisionFn } from './indexed-annotation-presentation-audit';
import { strokeLanePill as strokeLanePillFn } from './indexed-annotation-draft-outlines';
import type {
  AnnotationPolicyGpuRuntimeV1,
  AnnotationPolicyGpuTrackLaneMaximaV1,
} from '../overview/annotation-policy-gpu-instances-v1';
import type { PrebuiltAnnotationRasterContractMatch } from '../overview/prebuilt-annotation-raster-contract';
import {
  applyAnnotationGenome as applyAnnotationGenomeFn,
  loadAnnotationGenome as loadAnnotationGenomeFn,
  type GenomeIngressHost,
} from './indexed-annotation-genome-ingress';
import {
  applyPrepackedAnnotationLaneEnvelope as applyPrepackedAnnotationLaneEnvelopeFn,
  commitAnnotationLaneEnvelope as commitAnnotationLaneEnvelopeFn,
  reconcileAnnotationLaneEnvelopeAuthority as reconcileAnnotationLaneEnvelopeAuthorityFn,
  type LaneEnvelopeHost,
} from './indexed-annotation-lane-envelope';
import {
  featuresInRange as featuresInRangeFn,
  hasFeaturesInRange as hasFeaturesInRangeFn,
} from './indexed-annotation-features-in-range';
import {
  cdsDetailProgress as cdsDetailProgressFn,
  cdsExonLabelAlpha as cdsExonLabelAlphaFn,
  featureEnvelope as featureEnvelopeFn,
  featureOffset as featureOffsetFn,
  overviewLabelAlpha as overviewLabelAlphaFn,
  prepackedAnnotationCenterScreenY as prepackedAnnotationCenterScreenYFn,
  prepackedAnnotationTrackBaseOffsetPx as prepackedAnnotationTrackBaseOffsetPxFn,
  renderKeyChangeReasons as renderKeyChangeReasonsFn,
  renderKeyFromParts as renderKeyFromPartsFn,
  renderKeyParts as renderKeyPartsFn,
  retainedLinearTranscriptFeatureKey as retainedLinearTranscriptFeatureKeyFn,
  retainedLinearTranscriptLayoutKey as retainedLinearTranscriptLayoutKeyFn,
  scaledBarHeight as scaledBarHeightFn,
  scaledCdsLineHeight as scaledCdsLineHeightFn,
  setOverlayLayout as setOverlayLayoutFn,
  type AnnotationRenderKeyParts,
  type OverlayLayoutHost,
} from './indexed-annotation-layout';
import {
  clearDrawState as clearDrawStateFn,
  type ClearDrawStateHost,
} from './indexed-annotation-clear-draw-state';
import type { FlatPresentationSnapshotHost } from './indexed-annotation-flat-snapshot';
import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';

const NO_PREBUILT_RASTER_CONTRACT_MATCH: PrebuiltAnnotationRasterContractMatch = Object.freeze({
  contractMatch: false,
  sourceMatch: false,
  placementMatch: false,
  artifactLayerTypes: Object.freeze([]),
  artifactSourceFingerprint: null,
  artifactPlacementFingerprint: null,
});

type ResettableLayer = {
  resetData(): void;
};

type CompactInteractionResident = {
  metadata: {
    genomeIdentity: string;
    genomeLengthBp: number;
  };
};

type LaneEnvelopeResident = {
  policyTrackLaneMaxima?: AnnotationPolicyGpuTrackLaneMaximaV1 | null;
  metadata: { genomeIdentity: string; genomeLengthBp: number };
};

function stubGraphics(): Graphics {
  return {
    visible: false,
    clear() {},
  } as unknown as Graphics;
}

type LayoutOwners = {
  retained: {
    lastRenderKeyParts: AnnotationRenderKeyParts | null;
    prebuiltRasterEligibleForLastFrame: boolean;
    prebuiltRasterContractForLastFrame: PrebuiltAnnotationRasterContractMatch;
    retainedLinearFullSetMeshResident: boolean;
    overviewCache: { invalidate(): void };
    retainedOverviewHitBins: unknown[];
    retainedOverviewPassthroughDrawn: boolean;
    lastRenderKey: string;
    retainedOverviewLayer: ResettableLayer | null;
    genomeWideTextureCacheLayer: ResettableLayer | null;
    retainedLinearFeatureLayer: ResettableLayer | null;
    retainedLinearTranscriptLayer: ResettableLayer | null;
    retainedLinearTranscriptKey: string;
    retainedLinearTranscriptFeatureSet: unknown;
    retainedLinearTranscriptMembershipNeedsRebind: boolean;
    retainedLinearSourceWindow: unknown;
    graphics: Graphics;
    retainedTranscriptDecorationGraphics: Graphics;
    labelIndex: number;
    curvedLabels: { reset(): void };
    labelPool: Text[];
    labelOccupancyCache: unknown[];
    overviewBinDrawCount: number;
    hashRetainedLinearTranscriptFeatureKey(featuresToRender: readonly Feature[]): string;
    resetRenderStats(): void;
    resetRetainedOverviewDebug(opts: { preserveTranscriptMesh?: boolean }): void;
    clearDecorationCache(): void;
  };
  prepacked: {
    prepackedAnnotationRuntimePolicy: AnnotationPolicyGpuRuntimeV1 | null;
    prepackedAnnotationSceneOwnerKey: string | null;
    prepackedAnnotationSceneResidents: Map<string, LaneEnvelopeResident> & {
      get(
        key: string
      ): { policyTrackLaneMaxima?: AnnotationPolicyGpuTrackLaneMaximaV1 | null } | undefined;
    };
    prepackedAnnotationSceneLayer: unknown;
    prepackedAnnotationSceneStatus: string;
    prepackedAnnotationSceneInput: {
      scene: unknown;
      gpuReadyScene?: { featureIndices: { readonly length: number } } | null;
    } | null;
    disposePrepackedAnnotationScene(reason: string): void;
  };
  compiledBroad: {
    compiledBroadSurfaceSourcePlacementAuthority: {
      genomeIdentity: string;
      genomeLengthBp: number;
      sourceFingerprint: string;
      placementFingerprint: string;
    } | null;
    compiledBroadSurfacePresenter: unknown;
    compiledBroadSurfaceCandidatePresenter: unknown;
    compiledBroadSurfaceTrackOwners: { readonly size: number };
    compiledBroadSurfaceTrackCandidateOwners: { readonly size: number };
    compiledBroadSurfaceRequirement: {
      genomeLengthBp?: number;
      broadCorridorFinestSpanBp?: number;
    } | null;
    compiledBroadSurfaceManifest: { genomeLengthBp?: number } | null;
    compiledBroadAnnotationInteractionResidents: Map<string, CompactInteractionResident>;
    compiledBroadAnnotationInteractionResidentGeneration: number;
    annotationTrackStackMaxLane(policy: AnnotationPolicyGpuRuntimeV1): number;
    clearCompiledBroadSurfaceRequirement(): void;
    requireCompiledBroadSurface?: OverlayPresenterCollaborators['compiledBroad']['requireCompiledBroadSurface'];
  };
  immediateDraw: {
    labelCache: { clear(): void };
    outlineCache: { clear(): void };
  };
  residentPages: {
    annotationResidentPageStreams: { clear(): void };
    activeAnnotationResidentPageStreamKey: string | null;
    annotationResidentPageStore: { sourceIdentity: string; genomeLengthBp: number } | null;
    residentAnnotationViewportSelectionCache: unknown;
    residentAnnotationViewportSelectionStatus: string;
    residentAnnotationViewportSelectedPageCount: number;
    residentAnnotationViewportSelectedFeatureCount: number;
    residentAnnotationViewportExpectedPageCount: number;
    residentAnnotationViewportMissingPageCount: number;
    residentAnnotationViewportCoverageComplete: boolean;
    residentAnnotationViewportProducerCoverageComplete: boolean;
  };
  searchFocus: {
    annotationSearchFocusGraphics: Graphics;
    annotationSearchFocusMaskDrawCount: number;
    annotationSearchFocusPrimitiveDrawCount: number;
    annotationSearchFocusResolvedTrackId: string | null;
    annotationSearchFocusResolvedCanonicalIdentity: string | null;
    annotationSearchFocusPresentationLane: number | null;
  };
  outlines: {
    interactionGraphics: Graphics;
    lastInteractionOutlineCommandCount: number;
  };
  hits: {
    hitCache: unknown[];
  };
  tilePyramid: { reset(opts: { retainRtt?: boolean }): void };
};

export type AnnotationLayoutGlue =
  LayoutOwners['retained'] &
  LayoutOwners['prepacked'] &
  LayoutOwners['compiledBroad'] &
  LayoutOwners['immediateDraw'] &
  LayoutOwners['residentPages'] &
  LayoutOwners['searchFocus'] &
  LayoutOwners['outlines'] &
  LayoutOwners['hits'] & {
    resetTilePyramid(opts: { retainRtt?: boolean }): void;
  };

export function idleAnnotationLayoutGlue(): AnnotationLayoutGlue {
  return {
    lastRenderKeyParts: null,
    hashRetainedLinearTranscriptFeatureKey() {
      return 'hash';
    },
    prepackedAnnotationRuntimePolicy: null,
    prepackedAnnotationSceneOwnerKey: null,
    prepackedAnnotationSceneResidents: new Map<string, LaneEnvelopeResident>(),
    annotationTrackStackMaxLane() {
      return -1;
    },
    prebuiltRasterEligibleForLastFrame: false,
    prebuiltRasterContractForLastFrame: NO_PREBUILT_RASTER_CONTRACT_MATCH,
    compiledBroadSurfaceSourcePlacementAuthority: null,
    compiledBroadSurfacePresenter: null,
    compiledBroadSurfaceCandidatePresenter: null,
    compiledBroadSurfaceTrackOwners: new Map(),
    compiledBroadSurfaceTrackCandidateOwners: new Map(),
    compiledBroadSurfaceRequirement: null,
    compiledBroadSurfaceManifest: null,
    compiledBroadAnnotationInteractionResidents: new Map<string, CompactInteractionResident>(),
    compiledBroadAnnotationInteractionResidentGeneration: 0,
    prepackedAnnotationSceneLayer: null,
    prepackedAnnotationSceneStatus: 'not-loaded',
    prepackedAnnotationSceneInput: null,
    retainedLinearFullSetMeshResident: false,
    labelCache: { clear() {} },
    overviewCache: { invalidate() {} },
    retainedOverviewHitBins: [],
    retainedOverviewPassthroughDrawn: false,
    lastRenderKey: '',
    retainedOverviewLayer: null,
    genomeWideTextureCacheLayer: null,
    retainedLinearFeatureLayer: null,
    retainedLinearTranscriptLayer: null,
    retainedLinearTranscriptKey: '',
    retainedLinearTranscriptFeatureSet: null,
    retainedLinearTranscriptMembershipNeedsRebind: false,
    retainedLinearSourceWindow: null,
    annotationResidentPageStreams: { clear() {} },
    activeAnnotationResidentPageStreamKey: null,
    annotationResidentPageStore: null,
    residentAnnotationViewportSelectionCache: null,
    residentAnnotationViewportSelectionStatus: 'unavailable',
    residentAnnotationViewportSelectedPageCount: 0,
    residentAnnotationViewportSelectedFeatureCount: 0,
    residentAnnotationViewportExpectedPageCount: 0,
    residentAnnotationViewportMissingPageCount: 0,
    residentAnnotationViewportCoverageComplete: false,
    residentAnnotationViewportProducerCoverageComplete: false,
    graphics: stubGraphics(),
    retainedTranscriptDecorationGraphics: stubGraphics(),
    annotationSearchFocusGraphics: stubGraphics(),
    interactionGraphics: stubGraphics(),
    labelIndex: 0,
    curvedLabels: { reset() {} },
    labelPool: [],
    hitCache: [],
    outlineCache: { clear() {} },
    labelOccupancyCache: [],
    overviewBinDrawCount: 0,
    lastInteractionOutlineCommandCount: 0,
    annotationSearchFocusMaskDrawCount: 0,
    annotationSearchFocusPrimitiveDrawCount: 0,
    annotationSearchFocusResolvedTrackId: null,
    annotationSearchFocusResolvedCanonicalIdentity: null,
    annotationSearchFocusPresentationLane: null,
    clearCompiledBroadSurfaceRequirement() {},
    disposePrepackedAnnotationScene() {},
    resetRenderStats() {},
    resetTilePyramid() {},
    resetRetainedOverviewDebug() {},
    clearDecorationCache() {},
  };
}

export class AnnotationLayoutState
  implements
    OverlayLayoutHost,
    LaneEnvelopeHost,
    ClearDrawStateHost,
    GenomeIngressHost,
    FlatPresentationSnapshotHost
{
  _layout: UnifiedLayout | null = null;
  _contract: TrackContract | null = null;
  maxAnnotationLane = 0;
  maxCdsLane = -1;
  maxLane = 0;
  sourceMaxAnnotationLane = 0;
  sourceMaxCdsLane = -1;
  features: Feature[] = [];
  featuresSortedByStart: Feature[] = [];
  longFeatures: Feature[] = [];
  circularWrappedFeatures: Feature[] = [];
  maxFeatureLenBp = 0;
  genomeLength = 0;
  genomeCircular = false;
  currentGenomeIdentity = '';
  currentAnnotationSourceFingerprint: string | null = null;
  currentAnnotationPlacementFingerprint: string | null = null;
  currentGenomeAnnotationSourcePlacementProvenance: {
    sourceFingerprint: string;
    placementFingerprint: string;
  } | null = null;
  annotationRequestedLayerTypes: string[] = [];
  annotationExactCoverage: Array<{ startBp: number; endBp: number }> | null = null;
  featureById = new Map<number, Feature>();
  featureWindowIndex = new FeatureWindowIndex({
    genomeLength: 0,
    circular: false,
    features: [],
  });
  readonly annotationPresentationStreams = new Map<
    string,
    { generation: number; snapshot: AnnotationFlatPresentationSnapshot }
  >();
  activeAnnotationPresentationStreamKey: string | null = null;

  private owners: LayoutOwners;

  constructor() {
    const idle = idleAnnotationLayoutGlue();
    this.owners = {
      retained: idle,
      prepacked: idle,
      compiledBroad: idle,
      immediateDraw: idle,
      residentPages: idle,
      searchFocus: idle,
      outlines: idle,
      hits: idle,
      tilePyramid: { reset: idle.resetTilePyramid },
    };
  }

  attach(collaborators: OverlayPresenterCollaborators): void {
    this.owners = collaborators;
  }

  get lastRenderKeyParts() {
    return this.owners.retained.lastRenderKeyParts;
  }
  set lastRenderKeyParts(value) {
    this.owners.retained.lastRenderKeyParts = value;
  }
  hashRetainedLinearTranscriptFeatureKey(featuresToRender: readonly Feature[]): string {
    return this.owners.retained.hashRetainedLinearTranscriptFeatureKey(featuresToRender);
  }

  get prepackedAnnotationRuntimePolicy() {
    return this.owners.prepacked.prepackedAnnotationRuntimePolicy;
  }
  set prepackedAnnotationRuntimePolicy(value) {
    this.owners.prepacked.prepackedAnnotationRuntimePolicy = value;
  }
  get prepackedAnnotationSceneOwnerKey() {
    return this.owners.prepacked.prepackedAnnotationSceneOwnerKey;
  }
  set prepackedAnnotationSceneOwnerKey(value) {
    this.owners.prepacked.prepackedAnnotationSceneOwnerKey = value;
  }
  get prepackedAnnotationSceneResidents() {
    return this.owners.prepacked.prepackedAnnotationSceneResidents;
  }
  annotationTrackStackMaxLane(policy: AnnotationPolicyGpuRuntimeV1): number {
    return this.owners.compiledBroad.annotationTrackStackMaxLane(policy);
  }
  applyPrepackedAnnotationLaneEnvelope(
    policy: AnnotationPolicyGpuRuntimeV1,
    maxima: AnnotationPolicyGpuTrackLaneMaximaV1
  ): void {
    applyPrepackedAnnotationLaneEnvelopeFn(this, policy, maxima);
  }
  commitAnnotationLaneEnvelope(maxAnnotationLane: number, maxCdsLane: number): void {
    commitAnnotationLaneEnvelopeFn(this, maxAnnotationLane, maxCdsLane);
  }
  reconcileAnnotationLaneEnvelopeAuthority(): void {
    reconcileAnnotationLaneEnvelopeAuthorityFn(this);
  }

  wrappedFeatureOverlapsRange(feature: Feature, viewStartBp: number, viewEndBp: number): boolean {
    return (
      (feature.start < viewEndBp && this.genomeLength > viewStartBp) ||
      (viewEndBp > 0 && feature.end > viewStartBp)
    );
  }
  featuresInRange(viewStartBp: number, viewEndBp: number): Feature[] {
    return featuresInRangeFn(this, viewStartBp, viewEndBp);
  }
  hasFeaturesInRange(viewStartBp: number, viewEndBp: number): boolean {
    return hasFeaturesInRangeFn(this, viewStartBp, viewEndBp);
  }

  get prebuiltRasterEligibleForLastFrame() {
    return this.owners.retained.prebuiltRasterEligibleForLastFrame;
  }
  set prebuiltRasterEligibleForLastFrame(value) {
    this.owners.retained.prebuiltRasterEligibleForLastFrame = value;
  }
  get prebuiltRasterContractForLastFrame() {
    return this.owners.retained.prebuiltRasterContractForLastFrame;
  }
  set prebuiltRasterContractForLastFrame(value) {
    this.owners.retained.prebuiltRasterContractForLastFrame = value;
  }
  get compiledBroadSurfaceSourcePlacementAuthority() {
    return this.owners.compiledBroad.compiledBroadSurfaceSourcePlacementAuthority;
  }
  set compiledBroadSurfaceSourcePlacementAuthority(value) {
    this.owners.compiledBroad.compiledBroadSurfaceSourcePlacementAuthority = value;
  }
  get compiledBroadSurfacePresenter() {
    return this.owners.compiledBroad.compiledBroadSurfacePresenter;
  }
  set compiledBroadSurfacePresenter(value) {
    this.owners.compiledBroad.compiledBroadSurfacePresenter = value;
  }
  get compiledBroadSurfaceCandidatePresenter() {
    return this.owners.compiledBroad.compiledBroadSurfaceCandidatePresenter;
  }
  set compiledBroadSurfaceCandidatePresenter(value) {
    this.owners.compiledBroad.compiledBroadSurfaceCandidatePresenter = value;
  }
  get compiledBroadSurfaceTrackOwners() {
    return this.owners.compiledBroad.compiledBroadSurfaceTrackOwners;
  }
  get compiledBroadSurfaceTrackCandidateOwners() {
    return this.owners.compiledBroad.compiledBroadSurfaceTrackCandidateOwners;
  }
  get compiledBroadSurfaceRequirement() {
    return this.owners.compiledBroad.compiledBroadSurfaceRequirement;
  }
  set compiledBroadSurfaceRequirement(value) {
    const owner = this.owners.compiledBroad;
    if (!owner.requireCompiledBroadSurface) {
      owner.compiledBroadSurfaceRequirement = value;
    } else if (!value) {
      owner.clearCompiledBroadSurfaceRequirement();
    } else {
      owner.requireCompiledBroadSurface({
        genomeLengthBp: value.genomeLengthBp ?? 0,
        broadCorridorFinestSpanBp: value.broadCorridorFinestSpanBp ?? 0,
      });
    }
  }
  get compiledBroadSurfaceManifest() {
    return this.owners.compiledBroad.compiledBroadSurfaceManifest;
  }
  set compiledBroadSurfaceManifest(value) {
    this.owners.compiledBroad.compiledBroadSurfaceManifest = value;
  }
  get compiledBroadAnnotationInteractionResidents() {
    return this.owners.compiledBroad.compiledBroadAnnotationInteractionResidents;
  }
  get compiledBroadAnnotationInteractionResidentGeneration() {
    return this.owners.compiledBroad.compiledBroadAnnotationInteractionResidentGeneration;
  }
  set compiledBroadAnnotationInteractionResidentGeneration(value) {
    this.owners.compiledBroad.compiledBroadAnnotationInteractionResidentGeneration = value;
  }
  get prepackedAnnotationSceneLayer() {
    return this.owners.prepacked.prepackedAnnotationSceneLayer;
  }
  set prepackedAnnotationSceneLayer(value) {
    this.owners.prepacked.prepackedAnnotationSceneLayer = value;
  }
  get prepackedAnnotationSceneStatus() {
    return this.owners.prepacked.prepackedAnnotationSceneStatus;
  }
  set prepackedAnnotationSceneStatus(value) {
    this.owners.prepacked.prepackedAnnotationSceneStatus = value;
  }
  get prepackedAnnotationSceneInput() {
    return this.owners.prepacked.prepackedAnnotationSceneInput;
  }
  set prepackedAnnotationSceneInput(value) {
    this.owners.prepacked.prepackedAnnotationSceneInput = value;
  }
  get retainedLinearFullSetMeshResident() {
    return this.owners.retained.retainedLinearFullSetMeshResident;
  }
  set retainedLinearFullSetMeshResident(value) {
    this.owners.retained.retainedLinearFullSetMeshResident = value;
  }
  get labelCache() {
    return this.owners.immediateDraw.labelCache;
  }
  get overviewCache() {
    return this.owners.retained.overviewCache;
  }
  get retainedOverviewHitBins() {
    return this.owners.retained.retainedOverviewHitBins;
  }
  set retainedOverviewHitBins(value) {
    this.owners.retained.retainedOverviewHitBins = value;
  }
  get retainedOverviewPassthroughDrawn() {
    return this.owners.retained.retainedOverviewPassthroughDrawn;
  }
  set retainedOverviewPassthroughDrawn(value) {
    this.owners.retained.retainedOverviewPassthroughDrawn = value;
  }
  get lastRenderKey() {
    return this.owners.retained.lastRenderKey;
  }
  set lastRenderKey(value) {
    this.owners.retained.lastRenderKey = value;
  }
  get retainedOverviewLayer() {
    return this.owners.retained.retainedOverviewLayer;
  }
  set retainedOverviewLayer(value) {
    this.owners.retained.retainedOverviewLayer = value;
  }
  get genomeWideTextureCacheLayer() {
    return this.owners.retained.genomeWideTextureCacheLayer;
  }
  set genomeWideTextureCacheLayer(value) {
    this.owners.retained.genomeWideTextureCacheLayer = value;
  }
  get retainedLinearFeatureLayer() {
    return this.owners.retained.retainedLinearFeatureLayer;
  }
  set retainedLinearFeatureLayer(value) {
    this.owners.retained.retainedLinearFeatureLayer = value;
  }
  get retainedLinearTranscriptLayer() {
    return this.owners.retained.retainedLinearTranscriptLayer;
  }
  set retainedLinearTranscriptLayer(value) {
    this.owners.retained.retainedLinearTranscriptLayer = value;
  }
  get retainedLinearTranscriptKey() {
    return this.owners.retained.retainedLinearTranscriptKey;
  }
  set retainedLinearTranscriptKey(value) {
    this.owners.retained.retainedLinearTranscriptKey = value;
  }
  get retainedLinearTranscriptFeatureSet() {
    return this.owners.retained.retainedLinearTranscriptFeatureSet;
  }
  set retainedLinearTranscriptFeatureSet(value) {
    this.owners.retained.retainedLinearTranscriptFeatureSet = value;
  }
  get retainedLinearTranscriptMembershipNeedsRebind() {
    return this.owners.retained.retainedLinearTranscriptMembershipNeedsRebind;
  }
  set retainedLinearTranscriptMembershipNeedsRebind(value) {
    this.owners.retained.retainedLinearTranscriptMembershipNeedsRebind = value;
  }
  get retainedLinearSourceWindow() {
    return this.owners.retained.retainedLinearSourceWindow;
  }
  set retainedLinearSourceWindow(value) {
    this.owners.retained.retainedLinearSourceWindow = value;
  }
  get annotationResidentPageStreams() {
    return this.owners.residentPages.annotationResidentPageStreams;
  }
  get activeAnnotationResidentPageStreamKey() {
    return this.owners.residentPages.activeAnnotationResidentPageStreamKey;
  }
  set activeAnnotationResidentPageStreamKey(value) {
    this.owners.residentPages.activeAnnotationResidentPageStreamKey = value;
  }
  get annotationResidentPageStore() {
    return this.owners.residentPages.annotationResidentPageStore;
  }
  set annotationResidentPageStore(value) {
    this.owners.residentPages.annotationResidentPageStore = value;
  }
  get residentAnnotationViewportSelectionCache() {
    return this.owners.residentPages.residentAnnotationViewportSelectionCache;
  }
  set residentAnnotationViewportSelectionCache(value) {
    this.owners.residentPages.residentAnnotationViewportSelectionCache = value;
  }
  get residentAnnotationViewportSelectionStatus() {
    return this.owners.residentPages.residentAnnotationViewportSelectionStatus;
  }
  set residentAnnotationViewportSelectionStatus(value) {
    this.owners.residentPages.residentAnnotationViewportSelectionStatus = value;
  }
  get residentAnnotationViewportSelectedPageCount() {
    return this.owners.residentPages.residentAnnotationViewportSelectedPageCount;
  }
  set residentAnnotationViewportSelectedPageCount(value) {
    this.owners.residentPages.residentAnnotationViewportSelectedPageCount = value;
  }
  get residentAnnotationViewportSelectedFeatureCount() {
    return this.owners.residentPages.residentAnnotationViewportSelectedFeatureCount;
  }
  set residentAnnotationViewportSelectedFeatureCount(value) {
    this.owners.residentPages.residentAnnotationViewportSelectedFeatureCount = value;
  }
  get residentAnnotationViewportExpectedPageCount() {
    return this.owners.residentPages.residentAnnotationViewportExpectedPageCount;
  }
  set residentAnnotationViewportExpectedPageCount(value) {
    this.owners.residentPages.residentAnnotationViewportExpectedPageCount = value;
  }
  get residentAnnotationViewportMissingPageCount() {
    return this.owners.residentPages.residentAnnotationViewportMissingPageCount;
  }
  set residentAnnotationViewportMissingPageCount(value) {
    this.owners.residentPages.residentAnnotationViewportMissingPageCount = value;
  }
  get residentAnnotationViewportCoverageComplete() {
    return this.owners.residentPages.residentAnnotationViewportCoverageComplete;
  }
  set residentAnnotationViewportCoverageComplete(value) {
    this.owners.residentPages.residentAnnotationViewportCoverageComplete = value;
  }
  get residentAnnotationViewportProducerCoverageComplete() {
    return this.owners.residentPages.residentAnnotationViewportProducerCoverageComplete;
  }
  set residentAnnotationViewportProducerCoverageComplete(value) {
    this.owners.residentPages.residentAnnotationViewportProducerCoverageComplete = value;
  }

  get graphics() {
    return this.owners.retained.graphics;
  }
  get retainedTranscriptDecorationGraphics() {
    return this.owners.retained.retainedTranscriptDecorationGraphics;
  }
  get annotationSearchFocusGraphics() {
    return this.owners.searchFocus.annotationSearchFocusGraphics;
  }
  get interactionGraphics() {
    return this.owners.outlines.interactionGraphics;
  }
  get labelIndex() {
    return this.owners.retained.labelIndex;
  }
  set labelIndex(value) {
    this.owners.retained.labelIndex = value;
  }
  get curvedLabels() {
    return this.owners.retained.curvedLabels;
  }
  get labelPool() {
    return this.owners.retained.labelPool;
  }
  get hitCache() {
    return this.owners.hits.hitCache;
  }
  get outlineCache() {
    return this.owners.immediateDraw.outlineCache;
  }
  get labelOccupancyCache() {
    return this.owners.retained.labelOccupancyCache;
  }
  set labelOccupancyCache(value) {
    this.owners.retained.labelOccupancyCache = value;
  }
  get overviewBinDrawCount() {
    return this.owners.retained.overviewBinDrawCount;
  }
  set overviewBinDrawCount(value) {
    this.owners.retained.overviewBinDrawCount = value;
  }
  get lastInteractionOutlineCommandCount() {
    return this.owners.outlines.lastInteractionOutlineCommandCount;
  }
  set lastInteractionOutlineCommandCount(value) {
    this.owners.outlines.lastInteractionOutlineCommandCount = value;
  }
  get annotationSearchFocusMaskDrawCount() {
    return this.owners.searchFocus.annotationSearchFocusMaskDrawCount;
  }
  set annotationSearchFocusMaskDrawCount(value) {
    this.owners.searchFocus.annotationSearchFocusMaskDrawCount = value;
  }
  get annotationSearchFocusPrimitiveDrawCount() {
    return this.owners.searchFocus.annotationSearchFocusPrimitiveDrawCount;
  }
  set annotationSearchFocusPrimitiveDrawCount(value) {
    this.owners.searchFocus.annotationSearchFocusPrimitiveDrawCount = value;
  }
  get annotationSearchFocusResolvedTrackId() {
    return this.owners.searchFocus.annotationSearchFocusResolvedTrackId;
  }
  set annotationSearchFocusResolvedTrackId(value) {
    this.owners.searchFocus.annotationSearchFocusResolvedTrackId = value;
  }
  get annotationSearchFocusResolvedCanonicalIdentity() {
    return this.owners.searchFocus.annotationSearchFocusResolvedCanonicalIdentity;
  }
  set annotationSearchFocusResolvedCanonicalIdentity(value) {
    this.owners.searchFocus.annotationSearchFocusResolvedCanonicalIdentity = value;
  }
  get annotationSearchFocusPresentationLane() {
    return this.owners.searchFocus.annotationSearchFocusPresentationLane;
  }
  set annotationSearchFocusPresentationLane(value) {
    this.owners.searchFocus.annotationSearchFocusPresentationLane = value;
  }

  clearCompiledBroadSurfaceRequirement(): void {
    this.owners.compiledBroad.clearCompiledBroadSurfaceRequirement();
    this.currentAnnotationSourceFingerprint =
      this.currentGenomeAnnotationSourcePlacementProvenance?.sourceFingerprint ?? null;
    this.currentAnnotationPlacementFingerprint =
      this.currentGenomeAnnotationSourcePlacementProvenance?.placementFingerprint ?? null;
  }
  disposePrepackedAnnotationScene(reason: string): void {
    this.owners.prepacked.disposePrepackedAnnotationScene(reason);
  }
  resetRenderStats(): void {
    this.owners.retained.resetRenderStats();
  }
  resetTilePyramid(opts: { retainRtt?: boolean }): void {
    this.owners.tilePyramid.reset(opts);
  }
  resetRetainedOverviewDebug(opts: { preserveTranscriptMesh?: boolean }): void {
    this.owners.retained.resetRetainedOverviewDebug(opts);
  }
  clearDecorationCache(): void {
    this.owners.retained.clearDecorationCache();
  }
  clearDrawState(): void {
    clearDrawStateFn(this);
  }

  setLayout(
    layout: UnifiedLayout,
    effectiveEnvelope: {
      maxAnnotationLane: number;
      maxCdsLane: number;
    }
  ): void {
    setOverlayLayoutFn(this, layout, effectiveEnvelope);
  }
  loadGenome(genome: Genome): void {
    loadAnnotationGenomeFn(this, genome);
  }
  applyGenome(genome: Genome): void {
    applyAnnotationGenomeFn(this, genome);
  }
  applyAnnotationGenome(genome: Genome): void {
    this.applyGenome(genome);
  }

  annotationLayerTypesForPresentation(): string[] {
    if (this.annotationRequestedLayerTypes.length > 0) return this.annotationRequestedLayerTypes;
    return normalizeAnnotationLayerTypes(this.features.map((feature) => feature.type));
  }

  scaledBarHeight(): number {
    return scaledBarHeightFn();
  }

  scaledCdsLineHeight(): number {
    return scaledCdsLineHeightFn();
  }

  cdsDetailProgress(): number {
    return cdsDetailProgressFn(this);
  }

  cdsExonLabelAlpha(): number {
    return cdsExonLabelAlphaFn(this);
  }

  overviewLabelAlpha(): number {
    return overviewLabelAlphaFn(this);
  }

  featureOffset(feature: Feature): number {
    return featureOffsetFn(this, feature);
  }

  featureEnvelope(feature: Feature) {
    return featureEnvelopeFn(this, feature);
  }

  renderKeyParts(state: RenderState): AnnotationRenderKeyParts {
    return renderKeyPartsFn(this, state);
  }

  renderKeyFromParts(parts: AnnotationRenderKeyParts): string {
    return renderKeyFromPartsFn(parts);
  }

  renderKeyChangeReasons(next: AnnotationRenderKeyParts): string[] {
    return renderKeyChangeReasonsFn(this, next);
  }

  retainedLinearTranscriptFeatureKey(featuresToRender: readonly Feature[]): string {
    return retainedLinearTranscriptFeatureKeyFn(this, featuresToRender);
  }

  retainedLinearTranscriptLayoutKey(state: RenderState): string {
    return retainedLinearTranscriptLayoutKeyFn(this, state);
  }

  prepackedAnnotationTrackBaseOffsetPx(): number | null {
    return prepackedAnnotationTrackBaseOffsetPxFn(this);
  }

  prepackedAnnotationCenterScreenY(path: PathMapper, localOffsetCenter: number): number | null {
    return prepackedAnnotationCenterScreenYFn(this, path, localOffsetCenter);
  }

  shouldRenderFeatureText(path: PathMapper): boolean {
    return shouldRenderFeatureTextAtLod({
      sequenceVisible: path.sequenceVisible,
      genomeLength: this.genomeLength,
      pixelsPerBp: path.pixelsPerBp,
      isArcMode: path.isArcMode,
    });
  }

  pillStartForTextCenter(
    path: PathMapper,
    centerBp: number,
    textCenterOffsetPx: number,
    offset: number
  ): number {
    const offsetBp = screenWidthToBp(path, centerBp, textCenterOffsetPx, offset);
    const startBp = centerBp - offsetBp;
    return this.genomeCircular ? normalizeBp(startBp, this.genomeLength) : startBp;
  }

  lanePillOutlineCommand(
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number
  ): OutlineCommand[] {
    return annotationLanePillOutlineCommand(
      path,
      startBp,
      widthPx,
      offset,
      halfHeight,
      this.genomeLength
    );
  }

  cdsLabelStripOutlineCommand(
    path: PathMapper,
    pillStartBp: number,
    pillWidthPx: number,
    featureEndBp: number,
    offset: number,
    pillHalfHeight: number,
    connectorHalfHeight: number
  ): OutlineCommand[] {
    return annotationCdsLabelStripOutlineCommand(
      path,
      pillStartBp,
      pillWidthPx,
      featureEndBp,
      offset,
      pillHalfHeight,
      connectorHalfHeight,
      this.genomeLength,
      cdsConnectorCenterOffset(pillHalfHeight, connectorHalfHeight)
    );
  }

  strokeLanePill(
    g: Graphics,
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    color: number,
    alpha: number
  ): void {
    strokeLanePillFn(
      g,
      path,
      startBp,
      widthPx,
      offset,
      halfHeight,
      color,
      alpha,
      this.genomeLength,
      laneRoundedPillPolygon
    );
  }

  recordDrawAuditDecision(
    audit: AnnotationDrawAuditSnapshot,
    feature: Feature,
    decision: AnnotationDrawAuditDecision,
    path: PathMapper
  ): void {
    recordDrawAuditDecisionFn(this, audit, feature, decision, path);
  }
}

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlayLayoutCollaborator extends AnnotationLayoutState {}
}
