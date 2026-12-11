import type { UnifiedLayout } from '../shared/track-layout';
import type { TrackContract } from '../shared/lane-contracts';
import type {
  AnnotationPolicyGpuRuntimeV1,
  AnnotationPolicyGpuTrackLaneMaximaV1,
} from '../overview/annotation-policy-gpu-instances-v1';
import type {
  PrepackedAnnotationSceneLoadInput,
  PrepackedAnnotationSceneMetadata,
  PrepackedAnnotationSceneStatus,
} from '../overview/prepacked-annotation-scene';
import type { PartitionedInstancedTranscriptLayer } from '../overview/partitioned-instanced-transcript-layer';
import type { CompiledBroadSurfaceRequirementV1 } from './indexed-compiled-broad-requirement';
import type {
  CompiledBroadSurfaceAdmissionProvenanceV1,
  CompiledBroadSurfaceManifestV2,
} from '../overview/bounded-annotation-broad-surface';
import type { CompiledBroadSurfaceTrackOwnerV2 } from './indexed-compiled-broad-frame';
import type { RetainedOverlayCameraState } from './overlay-track';
import type { AnnotationBodyReplacementReadiness } from './annotation-body-presentation-authority';
import type { AnnotationPrebuiltRasterEligibility } from './annotation-lod-ownership';
import type { RetainedOverviewAnnotationStyle } from './annotation-lod-policy';
import {
  activatePrepackedAnnotationScene as runActivatePrepackedAnnotationScene,
  applyAnnotationPresentationPolicy as runApplyAnnotationPresentationPolicy,
  createPrepackedPolicyHost,
  disposePrepackedAnnotationScene as runDisposePrepackedAnnotationScene,
  disposePrepackedAnnotationSceneLayer as runDisposePrepackedAnnotationSceneLayer,
  evictPrepackedAnnotationSceneResidentsToLimit as runEvictPrepackedAnnotationSceneResidentsToLimit,
  type PrepackedPolicyHost,
  type PrepackedPolicyLastPresentation,
  type PrepackedPolicyOverlayBindings,
  type PrepackedPolicyPresentationCamera,
  type PrepackedPolicyCameraRequest,
  type PrepackedPolicyThemeOwnerRoster,
} from './indexed-prepacked-policy';
import {
  createPrepackedMaterializeHost,
  materializePrepackedAnnotationScene as runPrepackedAnnotationMaterialize,
  type PrepackedMaterializeCompiledInteraction,
  type PrepackedMaterializeHost,
  type PrepackedMaterializeOverlayBindings,
} from './indexed-prepacked-materialize';
import {
  createPrepackedPresentFrameHost,
  presentPrepackedAnnotationScene,
  type PrepackedPresentFinePendingReason,
  type PrepackedPresentFrameHost,
  type PrepackedPresentFrameOverlayBindings,
} from './indexed-prepacked-present-frame';
import {
  commitPrepackedAnnotationSceneReplacement,
  destroyPrepackedAnnotationSceneResident,
  primeInactivePrepackedAnnotationSceneResident,
  type PrepackedSceneTeardownHost,
} from './indexed-prepacked-scene-teardown';
import type { PrepackedSceneLifecycleHost } from './indexed-prepacked-scene-lifecycle';
import type { Feature, RenderState } from '../../../types';
import type { Graphics } from 'pixi.js';
import type { PathMapper } from '../shared/path-mapper';
import { decodeAnnotationPolicyProjectionFeatureV1 } from '../overview/annotation-policy-projection-v1';
import {
  prepackedAnnotationPrimitiveScreenGeometry as prepackedAnnotationPrimitiveScreenGeometryFn,
  strokePrepackedInteractionFeature as strokePrepackedInteractionFeatureFn,
  type PrepackedInteractionGeometryHost,
} from './indexed-prepacked-interaction-geometry';
import {
  prepackedPolicyTrackLaneForPrimitive as prepackedPolicyTrackLaneForPrimitiveFn,
  prepackedRendererIdForCanonicalIdentity as prepackedRendererIdForCanonicalIdentityFn,
  prepackedResidentTrackOffsetPx as prepackedResidentTrackOffsetPxFn,
} from './indexed-prepacked-policy-lane';
import {
  commitAnnotationPresentationPolicy as commitAnnotationPresentationPolicyFn,
  releaseRetiredGpuResourcesAfterPresent as releaseRetiredGpuResourcesAfterPresentFn,
} from './indexed-annotation-lifecycle';

import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';

export type ResidentPrepackedAnnotationScene = {
  ownerKey: string;
  input: PrepackedAnnotationSceneLoadInput;
  sourceInput: PrepackedAnnotationSceneLoadInput;
  metadata: PrepackedAnnotationSceneMetadata;
  layer: PartitionedInstancedTranscriptLayer;
  policyTrackLaneMaxima: AnnotationPolicyGpuTrackLaneMaximaV1 | null;
  policyGeneration: number;
  viewportDetailPresentationAdmitted: boolean;
  lastUsed: number;
  visiblePartitionCount: number;
  visibleInstanceCount: number;
};

type PrepackedDrawingSources = {
  retained: {
    pixiRenderer: { type?: number } | null;
    lastDrawAudit: unknown;
    renderCallCount: number;
    lastRenderMode: string;
    lastRenderKey: string;
    lastRenderKeyParts: unknown;
    lastGeometryRebuildReasons: unknown;
    retainedOverviewMode: string;
    retainedOverviewStyle: RetainedOverviewAnnotationStyle | null;
    retainedOverviewCameraUpdates: number;
    retainedOverviewFallbackReason: unknown;
    retainedOverviewInstanceCount: number;
    retainedOverviewVisibleInstanceCount: number;
    lastRetainedTranscriptDecorationsDrawn: boolean;
    resetAllPresentersToHidden(): void;
    clearImmediateStateForCompiledAnnotationOwner(): void;
    beginDrawAuditIfDiagnosticsEnabled(
      path: RetainedOverlayCameraState['path'],
      state: RetainedOverlayCameraState['state'],
      features: readonly unknown[],
      useOverviewAggregation: boolean,
      forcedStyle: unknown
    ): unknown;
  };
  layout: {
    currentGenomeIdentity: string;
    genomeLength: number;
    features: Feature[];
    _layout: UnifiedLayout | null;
    _contract: TrackContract | null;
    maxAnnotationLane: number;
    maxCdsLane: number;
    maxLane: number;
    annotationLayerTypesForPresentation(): readonly string[];
    scaledBarHeight(): number;
    cdsDetailProgress(): number;
    prepackedAnnotationTrackBaseOffsetPx(): number | null;
    prepackedAnnotationCenterScreenY(path: PathMapper, offsetPx: number): number | null;
    reconcileAnnotationLaneEnvelopeAuthority(): void;
  };
  compiledBroad: {
    compiledBroadAnnotationInteractionResidents:
      | typeof EMPTY_INTERACTION_RESIDENTS
      | OverlayPresenterCollaborators['compiledBroad']['compiledBroadAnnotationInteractionResidents'];
    compiledBroadSurfaceLastPresentationCamera: PrepackedPolicyPresentationCamera | null;
    compiledBroadSurfaceLastCameraRequest: PrepackedPolicyCameraRequest | null;
    compiledBroadSurfaceRequirement: CompiledBroadSurfaceRequirementV1 | null;
    compiledBroadSurfaceManifest: unknown;
    compiledBroadSurfaceCandidateManifest: unknown;
    compiledBroadSurfaceTrackOwners: {
      readonly size: number;
      values(): Iterable<{ presenter: { hide(): void } }>;
    };
    compiledBroadSurfaceTrackCandidateOwners: {
      readonly size: number;
      values(): Iterable<{ presenter: { hide(): void } }>;
    };
    compiledBroadSurfacePlanDerivationCount: number;
    compiledBroadSurfacePresenter: { hide(): void } | null;
    compiledBroadSurfaceCandidatePresenter: { hide(): void } | null;
    compiledBroadSurfaceOwnerRosterForTheme(
      requestedLayerTypes: readonly string[],
      requestedThemeMode: 'light' | 'dark'
    ): PrepackedPolicyThemeOwnerRoster;
    compiledBroadSurfaceProvenanceIsCurrent(
      manifest: CompiledBroadSurfaceManifestV2,
      provenance: CompiledBroadSurfaceAdmissionProvenanceV1
    ): boolean;
    compiledBroadSurfaceCandidateRegistrationMatches(
      owner: CompiledBroadSurfaceTrackOwnerV2
    ): boolean;
    compiledBroadSurfaceLaneStart(
      trackType: string,
      requestedLayerTypes: readonly string[],
      policy: AnnotationPolicyGpuRuntimeV1
    ): number;
    compiledBroadSurfaceOwnerForTrack(trackType: string): CompiledBroadSurfaceTrackOwnerV2 | null;
    compiledBroadSurfaceCandidateOwnerForTrack(
      trackType: string
    ): CompiledBroadSurfaceTrackOwnerV2 | null;
    annotationTrackStackMaxLane(policy: AnnotationPolicyGpuRuntimeV1): number;
    finalizeCompiledBroadSurfaceCandidateOwner(owner: CompiledBroadSurfaceTrackOwnerV2): void;
  };
  container: {
    children: { readonly length: number };
    addChildAt(child: unknown, index: number): void;
    removeChild(child: unknown): void;
  };
  bodyFrame: {
    annotationBodyPresentationGeneration: unknown;
    noteAnnotationBodyPresentationCommit(input: {
      orderedVisibleTrackIds: readonly string[];
    }): void;
  };
  residentPages: {
    residentAnnotationViewportSelectionCache: unknown;
  };
  outlines: {
    renderInteractionOutlines(
      path: RetainedOverlayCameraState['path'],
      state: RetainedOverlayCameraState['state']
    ): void;
  };
};

const EMPTY_INTERACTION_RESIDENTS = new Map<string, PrepackedMaterializeCompiledInteraction>();

function detachedPrepackedDrawingSources(): PrepackedDrawingSources {
  const children: unknown[] = [];
  const compiledOwners = new Map<string, { presenter: { hide(): void } }>();
  const compiledCandidates = new Map<string, { presenter: { hide(): void } }>();
  return {
    retained: {
      pixiRenderer: null,
      lastDrawAudit: null,
      renderCallCount: 0,
      lastRenderMode: 'none',
      lastRenderKey: '',
      lastRenderKeyParts: null,
      lastGeometryRebuildReasons: [],
      retainedOverviewMode: 'inactive',
      retainedOverviewStyle: 'retained',
      retainedOverviewCameraUpdates: 0,
      retainedOverviewFallbackReason: null,
      retainedOverviewInstanceCount: 0,
      retainedOverviewVisibleInstanceCount: 0,
      lastRetainedTranscriptDecorationsDrawn: false,
      resetAllPresentersToHidden() {},
      clearImmediateStateForCompiledAnnotationOwner() {},
      beginDrawAuditIfDiagnosticsEnabled: () => null,
    },
    layout: {
      currentGenomeIdentity: '',
      genomeLength: 0,
      features: [],
      _layout: null,
      _contract: null,
      maxAnnotationLane: 0,
      maxCdsLane: -1,
      maxLane: 0,
      annotationLayerTypesForPresentation: () => ['mRNA'],
      scaledBarHeight: () => 8,
      cdsDetailProgress: () => 0,
      prepackedAnnotationTrackBaseOffsetPx: () => 0,
      prepackedAnnotationCenterScreenY: () => null,
      reconcileAnnotationLaneEnvelopeAuthority() {},
    },
    compiledBroad: {
      compiledBroadAnnotationInteractionResidents: EMPTY_INTERACTION_RESIDENTS,
      compiledBroadSurfaceLastPresentationCamera: null,
      compiledBroadSurfaceLastCameraRequest: null,
      compiledBroadSurfaceRequirement: null,
      compiledBroadSurfaceManifest: null,
      compiledBroadSurfaceCandidateManifest: null,
      compiledBroadSurfaceTrackOwners: compiledOwners,
      compiledBroadSurfaceTrackCandidateOwners: compiledCandidates,
      compiledBroadSurfacePlanDerivationCount: 0,
      compiledBroadSurfacePresenter: null,
      compiledBroadSurfaceCandidatePresenter: null,
      compiledBroadSurfaceOwnerRosterForTheme: () => [],
      compiledBroadSurfaceProvenanceIsCurrent: () => false,
      compiledBroadSurfaceCandidateRegistrationMatches: () => false,
      compiledBroadSurfaceLaneStart: () => 0,
      compiledBroadSurfaceOwnerForTrack: () => null,
      compiledBroadSurfaceCandidateOwnerForTrack: () => null,
      annotationTrackStackMaxLane: () => 0,
      finalizeCompiledBroadSurfaceCandidateOwner() {},
    },
    container: {
      children,
      addChildAt() {},
      removeChild() {},
    },
    bodyFrame: {
      annotationBodyPresentationGeneration: null,
      noteAnnotationBodyPresentationCommit() {},
    },
    residentPages: {
      residentAnnotationViewportSelectionCache: null,
    },
    outlines: {
      renderInteractionOutlines() {},
    },
  };
}

type PrepackedSceneBindings = PrepackedPolicyOverlayBindings<ResidentPrepackedAnnotationScene> &
  PrepackedMaterializeOverlayBindings<ResidentPrepackedAnnotationScene> &
  PrepackedPresentFrameOverlayBindings<ResidentPrepackedAnnotationScene> &
  PrepackedSceneTeardownHost;

export class PrepackedAnnotationSceneController
  implements PrepackedSceneBindings, PrepackedSceneLifecycleHost
{
  prepackedAnnotationSceneLayer: PartitionedInstancedTranscriptLayer | null = null;
  prepackedAnnotationSceneInput: PrepackedAnnotationSceneLoadInput | null = null;
  prepackedAnnotationSceneOwnerKey: string | null = null;
  prepackedAnnotationSceneOwnerMetadata: PrepackedAnnotationSceneMetadata | null = null;
  prepackedAnnotationSceneOwnerGeneration = 0;
  prepackedAnnotationRuntimePolicy: AnnotationPolicyGpuRuntimeV1 | null = null;
  prepackedAnnotationPolicyGeneration = 0;
  prepackedAnnotationPolicyTransactionInFlight = false;
  prepackedAnnotationSceneStatus: PrepackedAnnotationSceneStatus = 'not-loaded';
  prepackedAnnotationSceneFinePendingReason: PrepackedPresentFinePendingReason | null = null;
  readonly prepackedAnnotationSceneResidents = new Map<string, ResidentPrepackedAnnotationScene>();
  readonly prepackedAnnotationSceneReplacementCandidates = new Map<
    string,
    ResidentPrepackedAnnotationScene
  >();
  readonly retiredPrepackedAnnotationSceneLayers = new Map<
    PartitionedInstancedTranscriptLayer,
    number
  >();
  prepackedAnnotationSceneResidentGeneration = 0;
  prepackedAnnotationSceneLastCompleteOwnerKeys: readonly string[] = Object.freeze([]);
  prepackedAnnotationSceneResidentClock = 0;
  prepackedAnnotationSceneLayerCreates = 0;
  prepackedAnnotationSceneLayerDestroys = 0;
  prepackedAnnotationSceneGpuPreparations = 0;
  prepackedAnnotationSceneCameraUpdates = 0;
  prepackedAnnotationSceneVisiblePartitionCount = 0;
  prepackedAnnotationSceneVisibleInstanceCount = 0;
  prepackedAnnotationSceneLastPresentation: PrepackedPolicyLastPresentation | null = null;
  prepackedAnnotationSceneStartupBuilds = 0;
  prepackedAnnotationInteractionVisualCouplingValidated = false;
  prepackedAnnotationInteractionCouplingValidationCount = 0;
  prepackedAnnotationInteractionCouplingPrimitiveScanCardinality = 0;
  prepackedAnnotationTrustedV4AdmissionCount = 0;
  readonly prepackedCanonicalRendererIdCache = new Map<
    string,
    Readonly<{ ownerKey: string; rendererId: number }> | null
  >();
  readonly prepackedResidentPolicyFeatureIndexCache = new Map<string, number | null>();

  private materializeHostCache: PrepackedMaterializeHost<ResidentPrepackedAnnotationScene> | null =
    null;
  private policyHostCache: PrepackedPolicyHost<ResidentPrepackedAnnotationScene> | null = null;
  private presentFrameHostCache: PrepackedPresentFrameHost<ResidentPrepackedAnnotationScene> | null =
    null;

  private sources: PrepackedDrawingSources = detachedPrepackedDrawingSources();
  attach(collaborators: OverlayPresenterCollaborators): void {
    this.sources = collaborators;
  }

  get size(): number {
    return this.prepackedAnnotationSceneResidents.size;
  }

  get residents(): Map<string, ResidentPrepackedAnnotationScene> {
    return this.prepackedAnnotationSceneResidents;
  }

  get(ownerKey: string): ResidentPrepackedAnnotationScene | undefined {
    return this.prepackedAnnotationSceneResidents.get(ownerKey);
  }

  get pixiRenderer() {
    return this.sources.retained.pixiRenderer;
  }
  get currentGenomeIdentity() {
    return this.sources.layout.currentGenomeIdentity;
  }
  get genomeLength() {
    return this.sources.layout.genomeLength;
  }
  get features() {
    return this.sources.layout.features;
  }
  get compiledBroadAnnotationInteractionResidents() {
    return this.sources.compiledBroad.compiledBroadAnnotationInteractionResidents as {
      get(ownerKey: string): PrepackedMaterializeCompiledInteraction | undefined;
    };
  }
  get container() {
    return this.sources.container;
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
  get _layout() {
    return this.sources.layout._layout;
  }
  get _contract() {
    return this.sources.layout._contract;
  }
  set _contract(value) {
    this.sources.layout._contract = value;
  }
  get annotationBodyPresentationGeneration() {
    return this.sources.bodyFrame.annotationBodyPresentationGeneration;
  }
  get compiledBroadSurfaceManifest() {
    return this.sources.compiledBroad.compiledBroadSurfaceManifest;
  }
  get compiledBroadSurfaceCandidateManifest() {
    return this.sources.compiledBroad.compiledBroadSurfaceCandidateManifest;
  }
  get compiledBroadSurfaceTrackOwners() {
    return this.sources.compiledBroad.compiledBroadSurfaceTrackOwners;
  }
  get compiledBroadSurfaceTrackCandidateOwners() {
    return this.sources.compiledBroad.compiledBroadSurfaceTrackCandidateOwners;
  }
  get compiledBroadSurfacePlanDerivationCount() {
    return this.sources.compiledBroad.compiledBroadSurfacePlanDerivationCount;
  }
  set compiledBroadSurfacePlanDerivationCount(value) {
    this.sources.compiledBroad.compiledBroadSurfacePlanDerivationCount = value;
  }
  get compiledBroadSurfacePresenter() {
    return this.sources.compiledBroad.compiledBroadSurfacePresenter;
  }
  get compiledBroadSurfaceCandidatePresenter() {
    return this.sources.compiledBroad.compiledBroadSurfaceCandidatePresenter;
  }
  get maxAnnotationLane() {
    return this.sources.layout.maxAnnotationLane;
  }
  set maxAnnotationLane(value) {
    this.sources.layout.maxAnnotationLane = value;
  }
  get maxCdsLane() {
    return this.sources.layout.maxCdsLane;
  }
  set maxCdsLane(value) {
    this.sources.layout.maxCdsLane = value;
  }
  get maxLane() {
    return this.sources.layout.maxLane;
  }
  set maxLane(value) {
    this.sources.layout.maxLane = value;
  }
  get residentAnnotationViewportSelectionCache() {
    return this.sources.residentPages.residentAnnotationViewportSelectionCache;
  }
  set residentAnnotationViewportSelectionCache(value) {
    this.sources.residentPages.residentAnnotationViewportSelectionCache = value;
  }
  get lastDrawAudit() {
    return this.sources.retained.lastDrawAudit;
  }
  set lastDrawAudit(value) {
    this.sources.retained.lastDrawAudit = value;
  }
  get renderCallCount() {
    return this.sources.retained.renderCallCount;
  }
  set renderCallCount(value) {
    this.sources.retained.renderCallCount = value;
  }
  get lastRenderMode() {
    return this.sources.retained.lastRenderMode;
  }
  set lastRenderMode(value) {
    this.sources.retained.lastRenderMode = value;
  }
  get lastRenderKey() {
    return this.sources.retained.lastRenderKey;
  }
  set lastRenderKey(value) {
    this.sources.retained.lastRenderKey = value;
  }
  get lastRenderKeyParts() {
    return this.sources.retained.lastRenderKeyParts;
  }
  set lastRenderKeyParts(value) {
    this.sources.retained.lastRenderKeyParts = value;
  }
  get lastGeometryRebuildReasons() {
    return this.sources.retained.lastGeometryRebuildReasons;
  }
  set lastGeometryRebuildReasons(value) {
    this.sources.retained.lastGeometryRebuildReasons = value;
  }
  get retainedOverviewMode() {
    return this.sources.retained.retainedOverviewMode;
  }
  set retainedOverviewMode(value) {
    this.sources.retained.retainedOverviewMode = value;
  }
  get retainedOverviewStyle() {
    return this.sources.retained.retainedOverviewStyle;
  }
  set retainedOverviewStyle(value) {
    this.sources.retained.retainedOverviewStyle = value;
  }
  get retainedOverviewCameraUpdates() {
    return this.sources.retained.retainedOverviewCameraUpdates;
  }
  set retainedOverviewCameraUpdates(value) {
    this.sources.retained.retainedOverviewCameraUpdates = value;
  }
  get retainedOverviewFallbackReason() {
    return this.sources.retained.retainedOverviewFallbackReason;
  }
  set retainedOverviewFallbackReason(value) {
    this.sources.retained.retainedOverviewFallbackReason = value;
  }
  get retainedOverviewInstanceCount() {
    return this.sources.retained.retainedOverviewInstanceCount;
  }
  set retainedOverviewInstanceCount(value) {
    this.sources.retained.retainedOverviewInstanceCount = value;
  }
  get retainedOverviewVisibleInstanceCount() {
    return this.sources.retained.retainedOverviewVisibleInstanceCount;
  }
  set retainedOverviewVisibleInstanceCount(value) {
    this.sources.retained.retainedOverviewVisibleInstanceCount = value;
  }
  get lastRetainedTranscriptDecorationsDrawn() {
    return this.sources.retained.lastRetainedTranscriptDecorationsDrawn;
  }
  set lastRetainedTranscriptDecorationsDrawn(value) {
    this.sources.retained.lastRetainedTranscriptDecorationsDrawn = value;
  }

  annotationLayerTypesForPresentation(): readonly string[] {
    return this.sources.layout.annotationLayerTypesForPresentation();
  }
  scaledBarHeight(): number {
    return this.sources.layout.scaledBarHeight();
  }
  cdsDetailProgress(): number {
    return this.sources.layout.cdsDetailProgress();
  }
  prepackedAnnotationTrackBaseOffsetPx(): number | null {
    return this.sources.layout.prepackedAnnotationTrackBaseOffsetPx();
  }
  compiledBroadSurfaceOwnerRosterForTheme(
    requestedLayerTypes: readonly string[],
    requestedThemeMode: 'light' | 'dark'
  ): PrepackedPolicyThemeOwnerRoster {
    return this.sources.compiledBroad.compiledBroadSurfaceOwnerRosterForTheme(
      requestedLayerTypes,
      requestedThemeMode
    );
  }
  compiledBroadSurfaceProvenanceIsCurrent(
    manifest: CompiledBroadSurfaceManifestV2,
    provenance: CompiledBroadSurfaceAdmissionProvenanceV1
  ): boolean {
    return this.sources.compiledBroad.compiledBroadSurfaceProvenanceIsCurrent(manifest, provenance);
  }
  compiledBroadSurfaceCandidateRegistrationMatches(
    owner: CompiledBroadSurfaceTrackOwnerV2
  ): boolean {
    return this.sources.compiledBroad.compiledBroadSurfaceCandidateRegistrationMatches(owner);
  }
  compiledBroadSurfaceLaneStart(
    trackType: string,
    requestedLayerTypes: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    return this.sources.compiledBroad.compiledBroadSurfaceLaneStart(
      trackType,
      requestedLayerTypes,
      policy
    );
  }
  compiledBroadSurfaceOwnerForTrack(trackType: string): CompiledBroadSurfaceTrackOwnerV2 | null {
    return this.sources.compiledBroad.compiledBroadSurfaceOwnerForTrack(trackType);
  }
  compiledBroadSurfaceCandidateOwnerForTrack(
    trackType: string
  ): CompiledBroadSurfaceTrackOwnerV2 | null {
    return this.sources.compiledBroad.compiledBroadSurfaceCandidateOwnerForTrack(trackType);
  }
  annotationTrackStackMaxLane(policy: AnnotationPolicyGpuRuntimeV1): number {
    return this.sources.compiledBroad.annotationTrackStackMaxLane(policy);
  }
  reconcileAnnotationLaneEnvelopeAuthority(): void {
    this.sources.layout.reconcileAnnotationLaneEnvelopeAuthority();
  }
  resetAllPresentersToHidden(): void {
    this.sources.retained.resetAllPresentersToHidden();
  }
  clearImmediateStateForCompiledAnnotationOwner(): void {
    this.sources.retained.clearImmediateStateForCompiledAnnotationOwner();
  }
  finalizeCompiledBroadSurfaceCandidateOwner(owner: CompiledBroadSurfaceTrackOwnerV2): void {
    this.sources.compiledBroad.finalizeCompiledBroadSurfaceCandidateOwner(owner);
  }
  noteAnnotationBodyPresentationCommit(input: { orderedVisibleTrackIds: readonly string[] }): void {
    this.sources.bodyFrame.noteAnnotationBodyPresentationCommit(input);
  }
  beginDrawAuditIfDiagnosticsEnabled(
    path: RetainedOverlayCameraState['path'],
    state: RetainedOverlayCameraState['state'],
    features: readonly unknown[],
    useOverviewAggregation: boolean,
    forcedStyle: unknown
  ): unknown {
    return this.sources.retained.beginDrawAuditIfDiagnosticsEnabled(
      path,
      state,
      features,
      useOverviewAggregation,
      forcedStyle
    );
  }
  renderInteractionOutlines(
    path: RetainedOverlayCameraState['path'],
    state: RetainedOverlayCameraState['state']
  ): void {
    this.sources.outlines.renderInteractionOutlines(path, state);
  }

  materializeHost(): PrepackedMaterializeHost<ResidentPrepackedAnnotationScene> {
    if (!this.materializeHostCache) {
      this.materializeHostCache = createPrepackedMaterializeHost(this);
    }
    return this.materializeHostCache;
  }

  policyHost(): PrepackedPolicyHost<ResidentPrepackedAnnotationScene> {
    if (!this.policyHostCache) {
      this.policyHostCache = createPrepackedPolicyHost(this);
    }
    return this.policyHostCache;
  }

  presentFrameHost(): PrepackedPresentFrameHost<ResidentPrepackedAnnotationScene> {
    if (!this.presentFrameHostCache) {
      this.presentFrameHostCache = createPrepackedPresentFrameHost(this);
    }
    return this.presentFrameHostCache;
  }

  installResident(resident: ResidentPrepackedAnnotationScene): void {
    this.prepackedAnnotationSceneResidents.set(resident.ownerKey, resident);
    this.prepackedAnnotationSceneResidentGeneration += 1;
  }

  materialize(
    input: PrepackedAnnotationSceneLoadInput,
    preserveActiveOwner: boolean,
    deferGpuPreparation: boolean
  ): boolean {
    return runPrepackedAnnotationMaterialize(
      this.materializeHost(),
      input,
      preserveActiveOwner,
      deferGpuPreparation
    );
  }

  load(input: PrepackedAnnotationSceneLoadInput): boolean {
    if (!this.materialize(input, false, false)) return false;
    return this.activate(input.ownerKey);
  }

  loadPrepackedAnnotationScene(input: PrepackedAnnotationSceneLoadInput): boolean {
    return this.load(input);
  }

  prepare(input: PrepackedAnnotationSceneLoadInput): boolean {
    return this.materialize(input, true, input.viewportDetail !== undefined);
  }

  activate(ownerKey: string): boolean {
    return runActivatePrepackedAnnotationScene(this.policyHost(), ownerKey);
  }

  applyPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean | 'deferred' {
    return runApplyAnnotationPresentationPolicy(this.policyHost(), policy);
  }

  applyAnnotationPresentationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean | 'deferred' {
    return this.applyPolicy(policy);
  }

  present(
    camera: RetainedOverlayCameraState,
    style: RetainedOverviewAnnotationStyle,
    prebuiltRasterEligibility: Pick<AnnotationPrebuiltRasterEligibility, 'eligible'>
  ): AnnotationBodyReplacementReadiness {
    return presentPrepackedAnnotationScene(
      this.presentFrameHost(),
      camera,
      style,
      prebuiltRasterEligibility
    );
  }

  clear(): void {
    this.dispose('not-loaded');
  }

  dispose(status: PrepackedAnnotationSceneStatus = 'not-loaded', recordOwnerChange = true): void {
    runDisposePrepackedAnnotationScene(this.policyHost(), status, recordOwnerChange);
  }

  disposePrepackedAnnotationScene(
    status: PrepackedAnnotationSceneStatus,
    recordOwnerChange = true
  ): void {
    this.dispose(status, recordOwnerChange);
  }

  disposePrepackedAnnotationSceneLayer(
    layer: PartitionedInstancedTranscriptLayer,
    wasLastComplete: boolean
  ): void {
    runDisposePrepackedAnnotationSceneLayer(this.policyHost(), layer, wasLastComplete);
  }

  evictPrepackedAnnotationSceneResidentsToLimit(): void {
    runEvictPrepackedAnnotationSceneResidentsToLimit(this.policyHost());
  }

  primeInactivePrepackedAnnotationSceneResident(resident: ResidentPrepackedAnnotationScene): void {
    primeInactivePrepackedAnnotationSceneResident(this, resident);
  }

  destroyPrepackedAnnotationSceneResident(
    ownerKey: string,
    status: PrepackedAnnotationSceneStatus,
    recordOwnerChange = true
  ): void {
    destroyPrepackedAnnotationSceneResident(this, ownerKey, status, recordOwnerChange);
  }

  commitPrepackedAnnotationSceneReplacement(resident: ResidentPrepackedAnnotationScene): void {
    commitPrepackedAnnotationSceneReplacement(this, resident);
  }

  private geometryHost(): PrepackedInteractionGeometryHost {
    return {
      prepackedPolicyTrackLaneForPrimitive: (primitiveIndex, input) =>
        this.prepackedPolicyTrackLaneForPrimitive(primitiveIndex, input),
      prepackedAnnotationCenterScreenY: (path, offsetPx) =>
        this.sources.layout.prepackedAnnotationCenterScreenY(path, offsetPx),
    };
  }

  prepackedAnnotationPolicyFeatureIsDurablyVisible(
    resident: ResidentPrepackedAnnotationScene,
    featureIndex: number
  ): boolean {
    const runtimePolicy = this.prepackedAnnotationRuntimePolicy;
    const projection = resident.input.policyProjection;
    if (!runtimePolicy || !projection || featureIndex >= projection.featureCount) return true;
    const feature = decodeAnnotationPolicyProjectionFeatureV1(projection, featureIndex);
    const localLane =
      runtimePolicy.isoformMode === 'canonical'
        ? feature.canonicalTrackLane
        : feature.expandedTrackLane;
    return (
      localLane !== null &&
      (runtimePolicy.laneLimit === null || localLane < runtimePolicy.laneLimit)
    );
  }

  prepackedAnnotationPrimitiveScreenGeometry(
    path: PathMapper,
    state: RenderState,
    input: PrepackedAnnotationSceneLoadInput,
    primitiveIndex: number,
    trackOffsetPx: number,
    temporaryAdditionalLane: number | null = null
  ): { points: number[]; actualWidthPx: number } | null {
    return prepackedAnnotationPrimitiveScreenGeometryFn(
      this.geometryHost(),
      path,
      state,
      input,
      primitiveIndex,
      trackOffsetPx,
      temporaryAdditionalLane
    );
  }

  strokePrepackedInteractionFeature(
    graphics: Graphics,
    path: PathMapper,
    state: RenderState,
    resident: ResidentPrepackedAnnotationScene,
    rendererId: number,
    forceSelected = false,
    trackOffsetPx = 0
  ): number {
    return strokePrepackedInteractionFeatureFn(
      this.geometryHost(),
      graphics,
      path,
      state,
      resident.input,
      rendererId,
      forceSelected,
      trackOffsetPx
    );
  }

  prepackedPolicyTrackLaneForPrimitive(
    primitiveIndex: number,
    input: {
      policyGpuInstanceData?: Float32Array | null;
      policyProjection?: PrepackedAnnotationSceneLoadInput['policyProjection'];
      gpuReadyScene?: {
        featureIndices?: ArrayLike<number>;
        packedInstanceData?: ArrayLike<number>;
      } | null;
    } | null = this.prepackedAnnotationSceneInput
  ): number | null | undefined {
    return prepackedPolicyTrackLaneForPrimitiveFn(this, primitiveIndex, input);
  }

  prepackedResidentTrackOffsetPx(
    resident: { metadata: { trackType: string } },
    requestedLayerTypes: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    return prepackedResidentTrackOffsetPxFn(this, resident, requestedLayerTypes, policy);
  }

  prepackedRendererIdForCanonicalIdentity(
    canonicalIdentity: string
  ): Readonly<{ ownerKey: string; rendererId: number }> | null {
    return prepackedRendererIdForCanonicalIdentityFn(this, canonicalIdentity);
  }

  prepackedAnnotationScenePresentingResidents(): ResidentPrepackedAnnotationScene[] {
    const ordered: ResidentPrepackedAnnotationScene[] = [];
    const emitted = new Set<string>();
    for (const ownerKey of this.prepackedAnnotationSceneLastCompleteOwnerKeys) {
      const resident = this.prepackedAnnotationSceneResidents.get(ownerKey);
      if (!resident?.layer.isPresenting) continue;
      ordered.push(resident);
      emitted.add(ownerKey);
    }
    for (const resident of this.prepackedAnnotationSceneResidents.values()) {
      if (!resident.layer.isPresenting || emitted.has(resident.ownerKey)) continue;
      ordered.push(resident);
    }
    return ordered;
  }

  releaseRetiredGpuResourcesAfterPresent(force = false): void {
    releaseRetiredGpuResourcesAfterPresentFn(this, force);
  }

  updatePrepackedAnnotationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean {
    return commitAnnotationPresentationPolicyFn(this, policy).status === 'committed';
  }
}

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlayPrepackedCollaborator extends PrepackedAnnotationSceneController {}
}
