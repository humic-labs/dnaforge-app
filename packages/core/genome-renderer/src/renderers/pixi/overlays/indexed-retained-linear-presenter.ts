import type { UnifiedLayout } from '../shared/track-layout';
import { Container, Graphics, Renderer, Text } from 'pixi.js';
import type { Feature, RenderState } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import type {
  RetainedOverlayCameraState,
  RetainedOverlayFallbackReason,
  RetainedOverlayRenderMode,
} from './overlay-track';
import type { RetainedOverviewAnnotationStyle } from './annotation-lod-policy';
import { OVERVIEW_DENSITY_ATLAS_SAMPLE_SCREEN_PX } from './annotation-lod-policy';
import type { StadiumRetainedCameraHost } from './indexed-annotation-retained-stadium-camera';
import { updateRetainedStadiumCamera } from './indexed-annotation-retained-stadium-camera';
import {
  reserveAnnotationPillBounds,
  type RetainedDrawHost,
} from './indexed-annotation-retained-draw';
import { pillLabelTextStyle, targetPillLabelTextResolution } from '../shared/label-pill';
import type {
  BeginDrawAuditHost,
  PresentationAuditHost,
} from './indexed-annotation-presentation-audit';
import type { TilePyramidCompositeHost } from './indexed-tile-pyramid-controller';
import type { PrebuiltTexturePolicyHost } from './indexed-prepacked-prebuilt-texture-policy';
import {
  AnnotationOverviewCacheManager,
  type AnnotationOverviewCacheContext,
} from './annotation-overview-cache';
import type { LabelOccupancyRecord } from '../shared/label-occupancy';
import type { CurvedLabelRenderer } from '../shared/curved-label';
import type {
  AnnotationDrawAuditDecision,
  AnnotationDrawAuditSnapshot,
} from './annotation-draw-audit';
import type { OverviewAggregationCache, OverviewBin } from './annotation-overview-cache';
import type { AnnotationPrebuiltRasterEligibility } from './annotation-lod-ownership';
import type { PrebuiltAnnotationRasterContractMatch } from '../overview/prebuilt-annotation-raster-contract';
import type { AnnotationPolicyGpuRuntimeV1 } from '../overview/annotation-policy-gpu-instances-v1';
import type {
  GenomeWideTextureCompositeArgs,
  PrebuiltGenomeWideTextureMeta,
} from '../overview/genome-wide-texture-cache-layer';
import type { GenomeWideTextureCacheLayer } from '../overview/genome-wide-texture-cache-layer';
import type { RetainedOverviewAnnotationLayer } from '../overview/retained-overview-layer';
import type { RetainedLinearFeatureLayer } from '../overview/retained-linear-feature-layer';
import type { RetainedLinearTranscriptLayer } from '../overview/retained-linear-transcript-layer';
import type { FeaturePrimitiveSink } from '../overview/feature-primitive-sink';
import {
  emptyAnnotationBodyPresenterEligibility,
  type AnnotationBodyFrameOwnerKind,
} from './annotation-body-presentation-authority';
import type { AnnotationRenderKeyParts } from './indexed-annotation-layout';
import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';
import type { PrepackedAnnotationSceneStatus } from '../overview/prepacked-annotation-scene';
import {
  auditAnnotationDraw as auditAnnotationDrawFn,
  beginDrawAudit as beginDrawAuditFn,
  beginDrawAuditIfDiagnosticsEnabled as beginDrawAuditIfDiagnosticsEnabledFn,
  buildPresentationDebugSnapshot as buildPresentationDebugSnapshotFn,
  renderSetLayerTypesForAudit as renderSetLayerTypesForAuditFn,
} from './indexed-annotation-presentation-audit';
import { renderRetainedTranscriptDecorations as renderRetainedTranscriptDecorationsFn } from './indexed-annotation-retained-draw';
import {
  getColor as annotationFeatureGetColor,
  isOutlineOnlyFeature as annotationFeatureIsOutlineOnly,
  isSplicedFeature as annotationFeatureIsSpliced,
  isTranscript as annotationFeatureIsTranscript,
  normalizeAnnotationLayerTypes,
} from './annotation-feature-semantics';
import type { AnnotationFrameRenderMode } from './annotation-render-mode';
import {
  buildAndExtractGenomeWideTexturePng as buildAndExtractGenomeWideTexturePngFn,
  forceMeshOverview as forceMeshOverviewFn,
  prebuiltRasterEligibility as prebuiltRasterEligibilityFn,
  prebuiltRasterTexelsPerDevicePx as prebuiltRasterTexelsPerDevicePxFn,
} from './indexed-prebuilt-raster-eligibility';
import {
  buildGenomeWideCompositeArgs as buildGenomeWideCompositeArgsFn,
  buildRetainedData as buildRetainedDataFn,
  clearPrebuiltGenomeWideTexture as clearPrebuiltGenomeWideTextureFn,
  destroyAnnotationOverlay as destroyAnnotationOverlayFn,
  ensureGenomeWideTextureCacheLayer as ensureGenomeWideTextureCacheLayerFn,
  ensureRetainedLinearFeatureLayer as ensureRetainedLinearFeatureLayerFn,
  ensureRetainedLinearTranscriptLayer as ensureRetainedLinearTranscriptLayerFn,
  ensureRetainedOverviewLayer as ensureRetainedOverviewLayerFn,
  isPrebuiltGenomeWideTextureLoaded as isPrebuiltGenomeWideTextureLoadedFn,
  loadPrebuiltGenomeWideTexture as loadPrebuiltGenomeWideTextureFn,
  overviewCacheContext as overviewCacheContextFn,
  setRenderer as setRendererFn,
} from './indexed-annotation-lifecycle';
import {
  hashRetainedLinearTranscriptFeatureKey as hashRetainedLinearTranscriptFeatureKeyFn,
  retainedLinearSourceFeaturesForViewport as retainedLinearSourceFeaturesForViewportFn,
  type RetainedLinearSourceWindow,
} from './indexed-annotation-retained-source-window';
import { syncRetainedLinearOverviewLayers as syncRetainedLinearOverviewLayersFn } from './indexed-retained-linear-sync';
import { updateRetainedLinearCameraInner as updateRetainedLinearCameraInnerFn } from './indexed-retained-linear-camera';
import { presentEmptyRetainedLinearViewport as presentEmptyRetainedLinearViewportFn } from './indexed-retained-empty-viewport';
import { resetRetainedOverviewDebug as resetRetainedOverviewDebugFn } from './indexed-retained-overview-reset';
import { runInvariantGuardAfterRetainedSync as runInvariantGuardAfterRetainedSyncFn } from './indexed-annotation-invariant-guard';
import {
  hideCompiledBroadPresenters as hideCompiledBroadPresentersFn,
  resetAllPresentersToHidden as resetAllPresentersToHiddenFn,
} from './indexed-annotation-clear-draw-state';
import {
  clearImmediateStateForCompiledAnnotationOwner as clearImmediateStateForCompiledAnnotationOwnerFn,
  finalizeCompiledAnnotationBodyPresent as finalizeCompiledAnnotationBodyPresentFn,
  hideAllPresentationSurfaces as hideAllPresentationSurfacesFn,
  renderHiddenPresentation as renderHiddenPresentationFn,
  renderImmediateShapesForLodTransition as renderImmediateShapesForLodTransitionFn,
  resetImmediateDrawStats as resetImmediateDrawStatsFn,
  resetRenderStats as resetRenderStatsFn,
  retainedOverviewFallback as retainedOverviewFallbackFn,
  sealCompiledBroadPresentedFrame as sealCompiledBroadPresentedFrameFn,
  setPresentationVisible as setPresentationVisibleFn,
  tryPresentPrebuiltRasterBody as tryPresentPrebuiltRasterBodyFn,
} from './indexed-annotation-present-bookkeeping';

const NO_PREBUILT_RASTER_CONTRACT_MATCH: PrebuiltAnnotationRasterContractMatch = Object.freeze({
  contractMatch: false,
  sourceMatch: false,
  placementMatch: false,
  artifactLayerTypes: Object.freeze([]),
  artifactSourceFingerprint: null,
  artifactPlacementFingerprint: null,
});

type DrawAuditOverviewCache = {
  binBp: number;
  bins: OverviewBin[];
  passthroughFeatures: Feature[];
  diagnostics: {
    inputFeatureCount: number;
    skippedMinVisibleFeatureCount: number;
    aggregateWideFeatureCount: number;
    aggregatedFeatureCount: number;
    binContributionCount: number;
  };
};

type RetainedMapSources = {
  container: Container;
  searchFocus: Pick<
    OverlayPresenterCollaborators['searchFocus'],
    | 'annotationSearchFocusGraphics'
    | 'annotationSearchFocusResolvedTrackId'
    | 'annotationSearchFocusResolvedCanonicalIdentity'
    | 'annotationSearchFocusPresentationLane'
  >;
  outlines: Pick<
    OverlayPresenterCollaborators['outlines'],
    'interactionGraphics' | 'renderInteractionOutlines'
  >;
  tilePyramid: RetainedLinearPresenter['tilePyramid'] & { resetTilePyramid?(): void };
  sidecarRaster: PresentationAuditHost['sidecarRaster'] & { hide(): void; destroy(): void };
  layout: Pick<
    OverlayPresenterCollaborators['layout'],
    | 'features'
    | 'genomeLength'
    | 'currentAnnotationSourceFingerprint'
    | 'currentAnnotationPlacementFingerprint'
    | '_layout'
    | 'maxAnnotationLane'
    | 'maxCdsLane'
    | 'renderKeyParts'
    | 'renderKeyFromParts'
    | 'renderKeyChangeReasons'
    | 'clearCompiledBroadSurfaceRequirement'
    | 'featureOffset'
    | 'scaledBarHeight'
    | 'cdsDetailProgress'
    | 'retainedLinearTranscriptFeatureKey'
    | 'retainedLinearTranscriptLayoutKey'
    | 'annotationLayerTypesForPresentation'
    | 'clearDrawState'
    | 'recordDrawAuditDecision'
    | 'featuresInRange'
    | 'hasFeaturesInRange'
  > & {
    currentGenomeIdentity: string | null;
    featureWindowIndex: RetainedDrawHost['featureWindowIndex'];
    featureEnvelope(feature: Feature): { centerOffset: number } | null;
  };
  hits: {
    hitCache: RetainedDrawHost['hitCache'];
  };
  immediateDraw: Pick<
    OverlayPresenterCollaborators['immediateDraw'],
    | 'drawRetainedTranscriptIntronConnectors'
    | 'renderImmediateFeature'
    | 'renderResidentFeatureLabels'
  > & {
    outlineCache: RetainedDrawHost['outlineCache'];
  };
  retained: Pick<OverlayPresenterCollaborators['retained'], 'auditAnnotationDraw'>;
  compiledBroad: Pick<
    OverlayPresenterCollaborators['compiledBroad'],
    | 'compiledBroadSurfaceOwnedLastFrame'
    | 'compiledBroadAnnotationInteractionResidentGeneration'
    | 'compiledBroadSurfaceLastCameraRequest'
    | 'compiledBroadSurfaceRequirement'
    | 'compiledBroadSurfacePresentingLayerTypes'
    | 'compiledBroadSurfaceOwnerForTrack'
  > & {
    compiledBroadSurfacePresenter: { hide(): void } | null;
    compiledBroadSurfaceCandidatePresenter: { hide(): void } | null;
    compiledBroadSurfaceTrackOwners: Map<string, { presenter: { hide(): void } }>;
    compiledBroadSurfaceTrackCandidateOwners: Map<string, { presenter: { hide(): void } }>;
    compiledBroadAnnotationInteractionResidents: Map<string, unknown>;
    compiledBroadSurfacePlanStatus: string;
    compiledBroadSurfaceLastPresentationCamera: PresentationAuditHost['compiledBroadSurfaceLastPresentationCamera'];
    compiledBroadSurfaceProvenanceIsCurrent(manifest: unknown, provenance: unknown): boolean;
  };
  prepacked: Pick<
    OverlayPresenterCollaborators['prepacked'],
    | 'prepackedAnnotationPolicyGeneration'
    | 'prepackedAnnotationRuntimePolicy'
    | 'prepackedAnnotationSceneOwnerKey'
    | 'updatePrepackedAnnotationPolicy'
    | 'prepackedAnnotationSceneVisiblePartitionCount'
    | 'prepackedAnnotationSceneVisibleInstanceCount'
    | 'prepackedAnnotationSceneLastCompleteOwnerKeys'
    | 'prepackedAnnotationScenePresentingResidents'
    | 'prepackedAnnotationSceneLayerDestroys'
    | 'dispose'
    | 'applyAnnotationPresentationPolicy'
    | 'releaseRetiredGpuResourcesAfterPresent'
  > & {
    prepackedAnnotationSceneResidents: Map<
      string,
      {
        layer: { hide(): void };
        policyTrackLaneMaxima?: Record<'canonical' | 'expanded', number> | null;
      }
    >;
    prepackedAnnotationSceneReplacementCandidates: Map<
      string,
      {
        layer: {
          hide(): void;
          areFineViewsPrewarmed?(startBp: number, endBp: number): boolean;
        };
        input?: { viewportDetail?: { coverageStartBp?: number; coverageEndBp?: number } | null };
        viewportDetailPresentationAdmitted?: boolean;
      }
    >;
    prepackedAnnotationSceneFinePendingReason: string | null;
    prepackedAnnotationSceneStatus: string;
    prepackedAnnotationSceneOwnerMetadata: { themeMode?: RenderState['themeMode'] } | null;
    retiredPrepackedAnnotationSceneLayers: Map<{ destroy(): void }, number>;
  };
  bodyFrame: Pick<
    OverlayPresenterCollaborators['bodyFrame'],
    | 'annotationBodyFrameOwner'
    | 'annotationBodyFrameEligibility'
    | 'presentExclusiveAnnotationBodyFrame'
    | 'noteAnnotationBodyFrameOwner'
  >;
  residentPages: Pick<
    OverlayPresenterCollaborators['residentPages'],
    | 'activeResidentPublicationOwnsAnnotationBodyFallback'
    | 'selectResidentAnnotationFeaturesForViewport'
  > | null;
};

const EMPTY_COMPILED_OWNERS = new Map<string, { presenter: { hide(): void } }>();
const EMPTY_PREPACKED_RESIDENTS = new Map<string, { layer: { hide(): void } }>();
const EMPTY_RETIRED_LAYERS = new Map<{ destroy(): void }, number>();
const EMPTY_INTERACTION_RESIDENTS = new Map<string, unknown>();

function detachedMapSources(): RetainedMapSources {
  const children: unknown[] = [];
  return {
    container: {
      children,
      addChildAt() {},
      removeChild() {},
      destroy() {},
    } as unknown as Container,
    searchFocus: {
      annotationSearchFocusGraphics: { destroy() {}, clear() {} } as unknown as Graphics,
      annotationSearchFocusResolvedTrackId: null,
      annotationSearchFocusResolvedCanonicalIdentity: null,
      annotationSearchFocusPresentationLane: null,
    },
    outlines: {
      interactionGraphics: { destroy() {}, clear() {} } as unknown as Graphics,
      renderInteractionOutlines() {},
    },
    tilePyramid: { hide() {}, destroy() {}, vector: null, rtt: null },
    sidecarRaster: { hide() {}, destroy() {}, isPresenting: false, visibleTrackTypes: [] },
    layout: {
      features: [],
      genomeLength: 0,
      currentGenomeIdentity: '',
      currentAnnotationSourceFingerprint: null,
      currentAnnotationPlacementFingerprint: null,
      _layout: null,
      maxAnnotationLane: 0,
      maxCdsLane: -1,
      featureWindowIndex: {
        candidatesForPath() {
          return [];
        },
      },
      renderKeyParts() {
        return {};
      },
      renderKeyFromParts() {
        return '';
      },
      renderKeyChangeReasons() {
        return [];
      },
      clearCompiledBroadSurfaceRequirement() {},
      featureOffset() {
        return 0;
      },
      featureEnvelope() {
        return { centerOffset: 0 };
      },
      scaledBarHeight() {
        return 8;
      },
      cdsDetailProgress() {
        return 0;
      },
      retainedLinearTranscriptFeatureKey() {
        return '';
      },
      retainedLinearTranscriptLayoutKey() {
        return '';
      },
      annotationLayerTypesForPresentation() {
        return [];
      },
      clearDrawState() {},
      recordDrawAuditDecision() {},
      featuresInRange() {
        return [];
      },
      hasFeaturesInRange() {
        return false;
      },
    },
    hits: {
      hitCache: { length: 0 },
    },
    immediateDraw: {
      outlineCache: { clear() {} },
      drawRetainedTranscriptIntronConnectors() {},
      renderImmediateFeature() {
        return 'skipped-viewport';
      },
      renderResidentFeatureLabels() {},
    },
    retained: {
      auditAnnotationDraw() {},
    },
    compiledBroad: {
      compiledBroadSurfaceOwnedLastFrame: false,
      compiledBroadSurfacePresenter: null,
      compiledBroadSurfaceCandidatePresenter: null,
      compiledBroadSurfaceTrackOwners: EMPTY_COMPILED_OWNERS,
      compiledBroadSurfaceTrackCandidateOwners: EMPTY_COMPILED_OWNERS,
      compiledBroadAnnotationInteractionResidentGeneration: 0,
      compiledBroadAnnotationInteractionResidents: EMPTY_INTERACTION_RESIDENTS,
      compiledBroadSurfacePlanStatus: 'not-loaded',
      compiledBroadSurfaceLastPresentationCamera: null,
      compiledBroadSurfaceLastCameraRequest: null,
      compiledBroadSurfaceRequirement: null,
      compiledBroadSurfacePresentingLayerTypes() {
        return [];
      },
      compiledBroadSurfaceOwnerForTrack() {
        return null;
      },
      compiledBroadSurfaceProvenanceIsCurrent() {
        return false;
      },
    },
    prepacked: {
      prepackedAnnotationSceneResidents: EMPTY_PREPACKED_RESIDENTS,
      prepackedAnnotationSceneReplacementCandidates: EMPTY_PREPACKED_RESIDENTS,
      prepackedAnnotationPolicyGeneration: 0,
      prepackedAnnotationRuntimePolicy: null,
      prepackedAnnotationSceneOwnerKey: null,
      updatePrepackedAnnotationPolicy() {
        return false;
      },
      prepackedAnnotationSceneVisiblePartitionCount: 0,
      prepackedAnnotationSceneVisibleInstanceCount: 0,
      prepackedAnnotationSceneFinePendingReason: null,
      prepackedAnnotationSceneStatus: 'not-loaded',
      prepackedAnnotationSceneLastCompleteOwnerKeys: Object.freeze([]),
      prepackedAnnotationSceneOwnerMetadata: null,
      prepackedAnnotationScenePresentingResidents() {
        return [];
      },
      retiredPrepackedAnnotationSceneLayers: EMPTY_RETIRED_LAYERS,
      prepackedAnnotationSceneLayerDestroys: 0,
      dispose() {},
      applyAnnotationPresentationPolicy() {
        return false;
      },
      releaseRetiredGpuResourcesAfterPresent() {},
    },
    bodyFrame: {
      annotationBodyFrameOwner: 'none',
      annotationBodyFrameEligibility: emptyAnnotationBodyPresenterEligibility(),
      presentExclusiveAnnotationBodyFrame() {
        return false;
      },
      noteAnnotationBodyFrameOwner() {},
    },
    residentPages: null,
  };
}

export class RetainedLinearPresenter
  implements
    StadiumRetainedCameraHost,
    RetainedDrawHost,
    BeginDrawAuditHost,
    TilePyramidCompositeHost,
    PrebuiltTexturePolicyHost,
    PresentationAuditHost
{
  presentationVisible = true;
  pixiRenderer: Renderer | null = null;
  retainedOverviewLayer: RetainedOverviewAnnotationLayer | null = null;
  retainedLinearFeatureLayer: RetainedLinearFeatureLayer | null = null;
  retainedLinearTranscriptLayer: RetainedLinearTranscriptLayer | null = null;
  genomeWideTextureCacheLayer: GenomeWideTextureCacheLayer | null = null;
  retainedLinearTranscriptKey = '';
  readonly retainedLinearTranscriptFeatureKeyCache = new WeakMap<readonly Feature[], string>();
  retainedLinearTranscriptFeatureSet: Set<Feature> | null = null;
  retainedLinearTranscriptMembershipNeedsRebind = false;
  retainedLinearFullSetMeshResident = false;
  retainedLinearSourceWindow: RetainedLinearSourceWindow | null = null;
  retainedLinearDataBuilds = 0;
  retainedLinearBinCount = 0;
  retainedLinearTranscriptBuilds = 0;
  retainedLinearTranscriptBlockCount = 0;
  retainedLinearTranscriptPrevKeyParts: string[] | null = null;
  retainedLinearTranscriptLastBuildCause = '';
  retainedLinearTranscriptStaleHolds = 0;
  retainedLinearTranscriptVisibleFeatureCount = 0;
  retainedOverviewHitBins: OverviewBin[] = [];
  retainedOverviewMode: RetainedOverlayRenderMode = 'inactive';
  retainedOverviewDataBuilds = 0;
  retainedOverviewCameraUpdates = 0;
  retainedOverviewInteractionUpdates = 0;
  retainedOverviewFallbackRenders = 0;
  retainedOverviewFallbackReason: RetainedOverlayFallbackReason | null = null;
  retainedOverviewStyle: RetainedOverviewAnnotationStyle = 'retained';
  retainedOverviewInstanceCount = 0;
  retainedOverviewVisibleInstanceCount = 0;
  retainedOverviewPassthroughDrawn = false;
  immediateDrawStateClearedForRetained = false;
  retainedDrawStateClean = false;
  lastRetainedTranscriptDecorationsDrawn = false;
  prebuiltRasterEligibleForLastFrame = false;
  prebuiltRasterContractForLastFrame: PrebuiltAnnotationRasterContractMatch =
    NO_PREBUILT_RASTER_CONTRACT_MATCH;
  lastGenomeWideContext: { path: PathMapper; state: RenderState } | null = null;
  renderCallCount = 0;
  geometryRebuildCount = 0;
  geometryCacheHitCount = 0;
  lastRenderMode: AnnotationFrameRenderMode = 'none';
  lastRenderKey = '';
  lastRenderKeyParts: AnnotationRenderKeyParts | null = null;
  lastGeometryRebuildReasons: string[] = [];
  lastDrawAudit: AnnotationDrawAuditSnapshot | null = null;
  lastFrameDoubleDraw = false;
  lastDrawnFeatureCount = 0;
  lastImmediateTranscriptDrawnCount = 0;
  readonly lastImmediateDrawnLayerTypes = new Set<string>();
  lastOverviewAggregationEnabled = false;
  lastOverviewAggregationCacheHit = false;
  lastOverviewPassthroughFeatureCount = 0;
  lastOverviewDensityAtlasBinBp = 0;
  lastOverviewDensityAtlasSampleScreenPx = OVERVIEW_DENSITY_ATLAS_SAMPLE_SCREEN_PX;
  lastOverviewDensityAtlasLevelCount = 0;
  lastOverviewDensityAtlasEstimatedBinCount = 0;
  lastOverviewDensityAtlasWasCoarsened = false;
  lastOverviewDensityAtlasBudgetExceeded = false;
  lastOverviewLodCompressionBlend = 0;
  lastOverviewLodFullShapeBlend = 1;
  lastOverviewCacheMs = 0;
  lastOverviewImmediateBlendMs = 0;
  overviewBinDrawCount = 0;
  readonly graphics = new Graphics();
  readonly retainedTranscriptDecorationGraphics = new Graphics();
  curvedLabels: Pick<CurvedLabelRenderer, 'destroy' | 'reset'> = {
    destroy() {},
    reset() {},
  };
  labelPool: Text[] = [];
  labelIndex = 0;
  readonly overviewCache = new AnnotationOverviewCacheManager();
  drawAuditFrameId = 0;
  decorationCacheKey = '';
  decorationCacheAnchorViewStartBp = 0;
  decorationCacheAnchorPpb = 0;
  decorationCacheBuiltLoBp = 0;
  decorationCacheBuiltHiBp = 0;
  retainedTranscriptDecorationBuilds = 0;
  labelOccupancyCache: LabelOccupancyRecord[] = [];

  private sources: RetainedMapSources = detachedMapSources();
  attach(collaborators: OverlayPresenterCollaborators): void {
    this.sources = collaborators;
  }

  get container() {
    return this.sources.container;
  }
  get annotationSearchFocusGraphics() {
    return this.sources.searchFocus.annotationSearchFocusGraphics;
  }
  get interactionGraphics() {
    return this.sources.outlines.interactionGraphics;
  }
  get tilePyramid(): {
    hide(): void;
    destroy(): void;
    vector: PresentationAuditHost['tilePyramidVectorCompositor'];
    rtt: PresentationAuditHost['rttGlyphTilePyramidCompositor'];
  } {
    return this.sources.tilePyramid;
  }
  get sidecarRaster() {
    return this.sources.sidecarRaster;
  }
  get features() {
    return this.sources.layout.features;
  }
  get genomeLength() {
    return this.sources.layout.genomeLength;
  }
  set genomeLength(value) {
    this.sources.layout.genomeLength = value;
  }
  get currentGenomeIdentity() {
    return this.sources.layout.currentGenomeIdentity;
  }
  get currentAnnotationSourceFingerprint() {
    return this.sources.layout.currentAnnotationSourceFingerprint;
  }
  get currentAnnotationPlacementFingerprint() {
    return this.sources.layout.currentAnnotationPlacementFingerprint;
  }
  get _layout(): UnifiedLayout | null {
    return this.sources.layout._layout;
  }
  get maxAnnotationLane() {
    return this.sources.layout.maxAnnotationLane;
  }
  get maxCdsLane() {
    return this.sources.layout.maxCdsLane;
  }
  get compiledBroadSurfaceOwnedLastFrame() {
    return this.sources.compiledBroad.compiledBroadSurfaceOwnedLastFrame;
  }
  set compiledBroadSurfaceOwnedLastFrame(value) {
    this.sources.compiledBroad.compiledBroadSurfaceOwnedLastFrame = value;
  }
  get compiledBroadSurfacePresenter() {
    return this.sources.compiledBroad.compiledBroadSurfacePresenter;
  }
  get compiledBroadSurfaceCandidatePresenter() {
    return this.sources.compiledBroad.compiledBroadSurfaceCandidatePresenter;
  }
  get compiledBroadSurfaceTrackOwners() {
    return this.sources.compiledBroad.compiledBroadSurfaceTrackOwners;
  }
  get compiledBroadSurfaceTrackCandidateOwners() {
    return this.sources.compiledBroad.compiledBroadSurfaceTrackCandidateOwners;
  }
  get compiledBroadAnnotationInteractionResidentGeneration() {
    return this.sources.compiledBroad.compiledBroadAnnotationInteractionResidentGeneration;
  }
  get compiledBroadAnnotationInteractionResidents() {
    return this.sources.compiledBroad.compiledBroadAnnotationInteractionResidents;
  }
  get prepackedAnnotationSceneResidents() {
    return this.sources.prepacked.prepackedAnnotationSceneResidents;
  }
  get prepackedAnnotationSceneReplacementCandidates() {
    return this.sources.prepacked.prepackedAnnotationSceneReplacementCandidates;
  }
  get prepackedAnnotationPolicyGeneration() {
    return this.sources.prepacked.prepackedAnnotationPolicyGeneration;
  }
  get prepackedAnnotationRuntimePolicy() {
    return this.sources.prepacked.prepackedAnnotationRuntimePolicy;
  }
  get prepackedAnnotationSceneOwnerKey() {
    return this.sources.prepacked.prepackedAnnotationSceneOwnerKey;
  }
  updatePrepackedAnnotationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean {
    return this.sources.prepacked.updatePrepackedAnnotationPolicy(policy);
  }
  get prepackedAnnotationSceneVisiblePartitionCount() {
    return this.sources.prepacked.prepackedAnnotationSceneVisiblePartitionCount;
  }
  get prepackedAnnotationSceneVisibleInstanceCount() {
    return this.sources.prepacked.prepackedAnnotationSceneVisibleInstanceCount;
  }
  get prepackedAnnotationSceneFinePendingReason() {
    return this.sources.prepacked.prepackedAnnotationSceneFinePendingReason;
  }
  get prepackedAnnotationSceneStatus() {
    return this.sources.prepacked.prepackedAnnotationSceneStatus;
  }
  get prepackedAnnotationSceneLastCompleteOwnerKeys() {
    return this.sources.prepacked.prepackedAnnotationSceneLastCompleteOwnerKeys;
  }
  get prepackedAnnotationSceneOwnerMetadata() {
    return this.sources.prepacked.prepackedAnnotationSceneOwnerMetadata;
  }
  get compiledBroadSurfacePlanStatus() {
    return this.sources.compiledBroad.compiledBroadSurfacePlanStatus;
  }
  get compiledBroadSurfaceLastPresentationCamera() {
    return this.sources.compiledBroad.compiledBroadSurfaceLastPresentationCamera;
  }
  get compiledBroadSurfaceLastCameraRequest() {
    return this.sources.compiledBroad.compiledBroadSurfaceLastCameraRequest;
  }
  get compiledBroadSurfaceRequirement() {
    return this.sources.compiledBroad.compiledBroadSurfaceRequirement;
  }
  get tilePyramidVectorCompositor() {
    return this.tilePyramid.vector;
  }
  get rttGlyphTilePyramidCompositor() {
    return this.tilePyramid.rtt;
  }
  compiledBroadSurfacePresentingLayerTypes(): string[] {
    return this.sources.compiledBroad.compiledBroadSurfacePresentingLayerTypes();
  }
  prepackedAnnotationScenePresentingResidents(): Array<{ metadata: { trackType: string } }> {
    return this.sources.prepacked.prepackedAnnotationScenePresentingResidents();
  }
  compiledBroadSurfaceOwnerForTrack(
    trackType: string
  ): ReturnType<PresentationAuditHost['compiledBroadSurfaceOwnerForTrack']> {
    return this.sources.compiledBroad.compiledBroadSurfaceOwnerForTrack(trackType);
  }
  compiledBroadSurfaceProvenanceIsCurrent(manifest: unknown, provenance: unknown): boolean {
    return this.sources.compiledBroad.compiledBroadSurfaceProvenanceIsCurrent(manifest, provenance);
  }
  auditAnnotationDraw(state: RenderState): void {
    auditAnnotationDrawFn(this as never, state);
  }
  buildPresentationDebugSnapshot(): ReturnType<
    PresentationAuditHost['buildPresentationDebugSnapshot']
  > {
    return buildPresentationDebugSnapshotFn(this as never);
  }
  get retiredPrepackedAnnotationSceneLayers() {
    return this.sources.prepacked.retiredPrepackedAnnotationSceneLayers;
  }
  get prepackedAnnotationSceneLayerDestroys() {
    return this.sources.prepacked.prepackedAnnotationSceneLayerDestroys;
  }
  set prepackedAnnotationSceneLayerDestroys(value) {
    this.sources.prepacked.prepackedAnnotationSceneLayerDestroys = value;
  }
  get annotationBodyFrameOwner() {
    return this.sources.bodyFrame.annotationBodyFrameOwner;
  }
  set annotationBodyFrameOwner(value) {
    this.sources.bodyFrame.annotationBodyFrameOwner = value;
  }
  get annotationBodyFrameEligibility() {
    return this.sources.bodyFrame.annotationBodyFrameEligibility;
  }
  set annotationBodyFrameEligibility(value) {
    this.sources.bodyFrame.annotationBodyFrameEligibility = value;
  }
  get annotationSearchFocusResolvedTrackId() {
    return this.sources.searchFocus.annotationSearchFocusResolvedTrackId;
  }
  set annotationSearchFocusResolvedTrackId(value) {
    this.sources.searchFocus.annotationSearchFocusResolvedTrackId = value;
  }
  get annotationSearchFocusResolvedCanonicalIdentity() {
    return this.sources.searchFocus.annotationSearchFocusResolvedCanonicalIdentity;
  }
  set annotationSearchFocusResolvedCanonicalIdentity(value) {
    this.sources.searchFocus.annotationSearchFocusResolvedCanonicalIdentity = value;
  }
  get annotationSearchFocusPresentationLane() {
    return this.sources.searchFocus.annotationSearchFocusPresentationLane;
  }
  set annotationSearchFocusPresentationLane(value) {
    this.sources.searchFocus.annotationSearchFocusPresentationLane = value;
  }
  get featureWindowIndex() {
    return this.sources.layout.featureWindowIndex;
  }
  get hitCache() {
    return this.sources.hits.hitCache;
  }
  get outlineCache() {
    return this.sources.immediateDraw.outlineCache;
  }

  disposePrepackedAnnotationScene(status: string, recordOwnerChange?: boolean): void {
    this.sources.prepacked.dispose(status as PrepackedAnnotationSceneStatus, recordOwnerChange);
  }
  resetTilePyramid(): void {
    this.sources.tilePyramid.resetTilePyramid?.();
  }
  applyAnnotationPresentationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean | 'deferred' {
    return this.sources.prepacked.applyAnnotationPresentationPolicy(policy);
  }
  clearCompiledBroadSurfaceRequirement(): void {
    this.sources.layout.clearCompiledBroadSurfaceRequirement();
  }
  releaseRetiredGpuResourcesAfterPresent(force?: boolean): void {
    this.sources.prepacked.releaseRetiredGpuResourcesAfterPresent(force);
  }
  featureOffset(feature: Feature): number {
    return this.sources.layout.featureOffset(feature);
  }
  featureEnvelope(feature: Feature): { centerOffset: number } | null {
    return this.sources.layout.featureEnvelope(feature);
  }
  scaledBarHeight(): number {
    return this.sources.layout.scaledBarHeight();
  }
  cdsDetailProgress(): number {
    return this.sources.layout.cdsDetailProgress();
  }
  retainedLinearTranscriptFeatureKey(features: readonly Feature[]): string {
    return this.sources.layout.retainedLinearTranscriptFeatureKey(features);
  }
  retainedLinearTranscriptLayoutKey(state: RenderState): string {
    return this.sources.layout.retainedLinearTranscriptLayoutKey(state);
  }
  annotationLayerTypesForPresentation(): string[] {
    return this.sources.layout.annotationLayerTypesForPresentation();
  }
  clearDrawState(): void {
    this.sources.layout.clearDrawState();
  }
  clearDecorationCache(): void {
    this.retainedTranscriptDecorationGraphics.clear();
    this.retainedTranscriptDecorationGraphics.position.x = 0;
    this.decorationCacheKey = '';
  }

  acquireLabel(): Text {
    let t: Text;
    if (this.labelIndex < this.labelPool.length) {
      t = this.labelPool[this.labelIndex];
      t.visible = true;
    } else {
      t = new Text({
        text: '',
        style: pillLabelTextStyle(0xffffff),
        resolution: targetPillLabelTextResolution(),
      });
      this.sources.container.addChild(t);
      this.labelPool.push(t);
    }
    this.labelIndex++;
    return t;
  }

  reservePillBounds(
    state: RenderState,
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    record: { kind: string; featureId?: number; text?: string },
    force = false
  ): boolean {
    return reserveAnnotationPillBounds(
      this,
      state,
      path,
      startBp,
      widthPx,
      offset,
      halfHeight,
      record,
      force
    );
  }
  beginDrawAudit(
    path: PathMapper,
    state: RenderState,
    featuresToRender: readonly Feature[],
    useOverviewAggregation: boolean,
    overviewCache: DrawAuditOverviewCache | null
  ): AnnotationDrawAuditSnapshot {
    return beginDrawAuditFn(
      this as never,
      path,
      state,
      featuresToRender,
      useOverviewAggregation,
      overviewCache
    );
  }
  beginDrawAuditIfDiagnosticsEnabled(
    path: PathMapper,
    state: RenderState,
    featuresToRender: readonly Feature[],
    useOverviewAggregation: boolean,
    overviewCache: DrawAuditOverviewCache | null
  ): AnnotationDrawAuditSnapshot | null {
    return beginDrawAuditIfDiagnosticsEnabledFn(
      this as never,
      path,
      state,
      featuresToRender,
      useOverviewAggregation,
      overviewCache
    );
  }
  renderInteractionOutlines(path: PathMapper, state: RenderState): void {
    this.sources.outlines.renderInteractionOutlines(path, state);
  }
  renderImmediateFeature(
    sink: FeaturePrimitiveSink,
    feature: Feature,
    path: PathMapper,
    state: RenderState,
    useOverviewAggregation: boolean,
    forceTinyFeatureShapes = false,
    alphaScale = 1
  ): AnnotationDrawAuditDecision {
    return this.sources.immediateDraw.renderImmediateFeature(
      sink,
      feature,
      path,
      state,
      useOverviewAggregation,
      forceTinyFeatureShapes,
      alphaScale
    );
  }
  renderRetainedTranscriptDecorations(
    batchedTranscriptSet: Set<Feature> | null,
    path: PathMapper,
    state: RenderState,
    retainedFeatures?: readonly Feature[]
  ): void {
    renderRetainedTranscriptDecorationsFn(
      this as never,
      batchedTranscriptSet,
      path,
      state,
      retainedFeatures ?? this.sources.layout.features
    );
  }
  renderResidentAnnotationLabels(
    features: readonly Feature[],
    path: PathMapper,
    state: RenderState
  ): void {
    this.labelIndex = 0;
    this.curvedLabels.reset();
    this.labelOccupancyCache = [];
    this.sources.immediateDraw.renderResidentFeatureLabels(features, path, state);
    for (let index = this.labelIndex; index < this.labelPool.length; index += 1) {
      this.labelPool[index].visible = false;
    }
  }
  recordDrawAuditDecision(
    audit: AnnotationDrawAuditSnapshot,
    feature: Feature,
    decision: AnnotationDrawAuditDecision,
    path: PathMapper
  ): void {
    this.sources.layout.recordDrawAuditDecision(audit, feature, decision, path);
  }
  presentExclusiveAnnotationBodyFrame(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle,
    prebuiltRasterEligibility: AnnotationPrebuiltRasterEligibility,
    priorFrameHadCompleteBroadOwnership: boolean
  ): boolean {
    return this.sources.bodyFrame.presentExclusiveAnnotationBodyFrame(
      camera,
      style,
      prebuiltRasterEligibility,
      priorFrameHadCompleteBroadOwnership
    );
  }
  activeResidentPublicationOwnsAnnotationBodyFallback(): boolean {
    const pages = this.sources.residentPages;
    return pages ? pages.activeResidentPublicationOwnsAnnotationBodyFallback() : false;
  }
  selectResidentAnnotationFeaturesForViewport(
    viewStartBp: number,
    viewEndBp: number,
    annotationSearchFocus: RenderState['annotationSearchFocus'] = null
  ): { status: string; features: Feature[] } | null {
    const pages = this.sources.residentPages;
    if (!pages) return null;
    const selected = pages.selectResidentAnnotationFeaturesForViewport(
      viewStartBp,
      viewEndBp,
      annotationSearchFocus
    );
    return { status: selected.status, features: selected.features as Feature[] };
  }
  featuresInRange(viewStartBp: number, viewEndBp: number): Feature[] {
    return this.sources.layout.featuresInRange(viewStartBp, viewEndBp);
  }
  hasFeaturesInRange(viewStartBp: number, viewEndBp: number): boolean {
    return this.sources.layout.hasFeaturesInRange(viewStartBp, viewEndBp);
  }
  noteAnnotationBodyFrameOwner(owner: AnnotationBodyFrameOwnerKind): void {
    this.sources.bodyFrame.noteAnnotationBodyFrameOwner(owner);
  }
  renderKeyParts(state: RenderState): Record<string, string> {
    return this.sources.layout.renderKeyParts(state);
  }
  renderKeyFromParts(parts: Record<string, string>): string {
    return this.sources.layout.renderKeyFromParts(parts);
  }
  renderKeyChangeReasons(next: Record<string, string>): string[] {
    return this.sources.layout.renderKeyChangeReasons(next);
  }
  drawRetainedTranscriptIntronConnectors(
    g: Graphics,
    feature: Feature,
    path: PathMapper,
    state: RenderState,
    alpha: number,
    clipRange?: { lo: number; hi: number }
  ): void {
    this.sources.immediateDraw.drawRetainedTranscriptIntronConnectors(
      g,
      feature,
      path,
      state,
      alpha,
      clipRange
    );
  }
  renderSetLayerTypesForAudit(featuresToRender: readonly Feature[]): string[] {
    return renderSetLayerTypesForAuditFn(
      { annotationLayerTypesForPresentation: () => this.annotationLayerTypesForPresentation() },
      featuresToRender,
      normalizeAnnotationLayerTypes
    );
  }

  ensureRetainedOverviewLayer(): RetainedOverviewAnnotationLayer {
    return ensureRetainedOverviewLayerFn(this);
  }
  ensureRetainedLinearFeatureLayer(): RetainedLinearFeatureLayer {
    return ensureRetainedLinearFeatureLayerFn(this);
  }
  ensureRetainedLinearTranscriptLayer(): RetainedLinearTranscriptLayer {
    return ensureRetainedLinearTranscriptLayerFn(this);
  }
  ensureGenomeWideTextureCacheLayer(): GenomeWideTextureCacheLayer {
    return ensureGenomeWideTextureCacheLayerFn(this);
  }
  setRenderer(renderer: Renderer | null): void {
    setRendererFn(this, renderer);
  }
  buildRetainedData(): void {
    buildRetainedDataFn(this, NO_PREBUILT_RASTER_CONTRACT_MATCH);
  }
  buildGenomeWideCompositeArgs(
    path: PathMapper,
    state: RenderState
  ): GenomeWideTextureCompositeArgs | null {
    return buildGenomeWideCompositeArgsFn(this, path, state);
  }
  loadPrebuiltGenomeWideTexture(image: ImageBitmap, meta: PrebuiltGenomeWideTextureMeta): void {
    loadPrebuiltGenomeWideTextureFn(this, image, meta, NO_PREBUILT_RASTER_CONTRACT_MATCH);
  }
  clearPrebuiltGenomeWideTexture(): void {
    clearPrebuiltGenomeWideTextureFn(this, NO_PREBUILT_RASTER_CONTRACT_MATCH);
  }
  isPrebuiltGenomeWideTextureLoaded(): boolean {
    return isPrebuiltGenomeWideTextureLoadedFn(this);
  }
  forceMeshOverview(): boolean {
    return forceMeshOverviewFn();
  }
  prebuiltRasterTexelsPerDevicePx(camera: RetainedOverlayCameraState): number {
    return prebuiltRasterTexelsPerDevicePxFn(this, camera);
  }
  prebuiltRasterEligibility(
    camera: RetainedOverlayCameraState
  ): AnnotationPrebuiltRasterEligibility {
    return prebuiltRasterEligibilityFn(this, camera);
  }
  buildAndExtractGenomeWideTexturePng(): ReturnType<typeof buildAndExtractGenomeWideTexturePngFn> {
    return buildAndExtractGenomeWideTexturePngFn(this);
  }
  setPresentationVisible(visible: boolean): void {
    setPresentationVisibleFn(this, visible);
  }
  resetRenderStats(): void {
    resetRenderStatsFn(this);
  }
  resetImmediateDrawStats(): void {
    resetImmediateDrawStatsFn(this);
  }
  resetRetainedOverviewDebug(opts: { preserveTranscriptMesh?: boolean } = {}): void {
    resetRetainedOverviewDebugFn(this, opts);
  }
  retainedOverviewFallback(reason: RetainedOverlayFallbackReason): false {
    return retainedOverviewFallbackFn(this, reason);
  }
  clearImmediateStateForCompiledAnnotationOwner(): void {
    clearImmediateStateForCompiledAnnotationOwnerFn(this);
  }
  resetAllPresentersToHidden(preserveCommittedCompiledBroadSurface = false): void {
    resetAllPresentersToHiddenFn(this, {
      preserveCommittedCompiledBroadSurface,
    });
  }
  hideCompiledBroadPresenters(): void {
    hideCompiledBroadPresentersFn(this);
  }
  hideAllPresentationSurfaces(): void {
    hideAllPresentationSurfacesFn(this);
  }
  renderHiddenPresentation(camera: RetainedOverlayCameraState): boolean {
    return renderHiddenPresentationFn(this, camera);
  }
  renderImmediateShapesForLodTransition(
    path: PathMapper,
    state: RenderState,
    passthroughFeatures: Feature[],
    fullShapeBlend: number
  ): void {
    renderImmediateShapesForLodTransitionFn(this, path, state, passthroughFeatures, fullShapeBlend);
  }
  syncRetainedLinearOverviewLayers(
    path: PathMapper,
    state: RenderState,
    overviewCache: OverviewAggregationCache,
    featuresToRender: readonly Feature[]
  ): Set<Feature> | null {
    return syncRetainedLinearOverviewLayersFn(this, path, state, overviewCache, featuresToRender);
  }
  runInvariantGuardAfterRetainedSync(
    transcripts: Feature[],
    blockCount: number,
    transcriptKey: string,
    path: PathMapper
  ): void {
    runInvariantGuardAfterRetainedSyncFn(this, transcripts, blockCount, transcriptKey, path);
  }
  presentEmptyRetainedLinearViewport(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle,
    overviewVisibleBp: number,
    prebuiltLayer: GenomeWideTextureCacheLayer | null | undefined
  ): boolean {
    return presentEmptyRetainedLinearViewportFn(
      this,
      camera,
      style,
      overviewVisibleBp,
      prebuiltLayer
    );
  }
  updateRetainedLinearCameraInner(camera: RetainedOverlayCameraState): boolean {
    return updateRetainedLinearCameraInnerFn(this, camera);
  }
  updateRetainedLinearCamera(camera: RetainedOverlayCameraState): boolean {
    const handled = this.updateRetainedLinearCameraInner(camera);
    if (
      (globalThis as unknown as { __DNAFORGE_FORCE_DOUBLE_DRAW?: boolean })
        .__DNAFORGE_FORCE_DOUBLE_DRAW === true
    ) {
      this.ensureRetainedLinearTranscriptLayer().forcePresentForTest();
    }
    this.sources.retained.auditAnnotationDraw(camera.state);
    return handled;
  }
  updateRetainedCamera(camera: RetainedOverlayCameraState): boolean {
    return updateRetainedStadiumCamera(this, camera);
  }
  overviewCacheContext(): AnnotationOverviewCacheContext {
    return overviewCacheContextFn(
      {
        features: this.sources.layout.features,
        genomeLength: this.sources.layout.genomeLength,
        _layout: this.sources.layout._layout,
        maxAnnotationLane: this.sources.layout.maxAnnotationLane,
        maxCdsLane: this.sources.layout.maxCdsLane,
        featureOffset: (feature) => this.sources.layout.featureOffset(feature),
        scaledBarHeight: () => this.sources.layout.scaledBarHeight(),
      },
      annotationFeatureGetColor,
      annotationFeatureIsOutlineOnly,
      annotationFeatureIsSpliced,
      annotationFeatureIsTranscript
    );
  }
  sealCompiledBroadPresentedFrame(
    camera: RetainedOverlayCameraState,
    options: { clearImmediate: boolean }
  ): true {
    return sealCompiledBroadPresentedFrameFn(this, camera, options);
  }
  finalizeCompiledAnnotationBodyPresent(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle
  ): void {
    finalizeCompiledAnnotationBodyPresentFn(this, camera, style);
  }
  tryPresentPrebuiltRasterBody(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle,
    prebuiltRasterEligibility: AnnotationPrebuiltRasterEligibility
  ): boolean {
    return tryPresentPrebuiltRasterBodyFn(this, camera, style, prebuiltRasterEligibility);
  }
  hashRetainedLinearTranscriptFeatureKey(featuresToRender: readonly Feature[]): string {
    return hashRetainedLinearTranscriptFeatureKeyFn(this, featuresToRender);
  }
  retainedLinearSourceFeaturesForViewport(path: PathMapper): Feature[] {
    return retainedLinearSourceFeaturesForViewportFn(this, path);
  }
  finalizeRetainedImmediateLinearFrame(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle
  ): boolean {
    this.retainedOverviewMode = 'retained';
    this.retainedOverviewStyle = style;
    this.retainedOverviewCameraUpdates += 1;
    this.retainedOverviewFallbackReason = null;
    this.retainedOverviewInstanceCount = this.retainedLinearTranscriptBlockCount;
    this.retainedOverviewVisibleInstanceCount =
      this.retainedLinearTranscriptBlockCount + this.lastDrawnFeatureCount;
    this.retainedOverviewHitBins = [];
    this.retainedOverviewPassthroughDrawn =
      this.retainedLinearTranscriptBlockCount > 0 || this.lastDrawnFeatureCount > 0;
    this.renderInteractionOutlines(camera.path, camera.state);
    this.noteAnnotationBodyFrameOwner('retained-immediate');
    return true;
  }
  destroy(): void {
    destroyAnnotationOverlayFn(this);
  }
}

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlayRetainedCollaborator extends RetainedLinearPresenter {}
}
