import { buildAnnotationMutationPaint } from './annotation-mutation-paint';
import {
  renderAnnotationMutationSectors,
  retainedAnnotationSectorOutline,
} from './annotation-mutation-sectors';
import { Container, Graphics, Renderer } from 'pixi.js';
import type {
  OverlayPosition,
  OverlayHitResult,
  RetainedOverlayCameraState,
  RetainedOverlayDebugSnapshot,
  RetainedOverlayTrack,
} from './overlay-track';
import type { PathMapper } from '../shared/path-mapper';
import type { UnifiedLayout } from '../shared/track-layout';
import { CurvedLabelRenderer } from '../shared/curved-label';
import { ANNOTATION_LANE_TOTAL } from '../shared/lane-contracts';
import {
  createAnnotationBodyFrameAuthoritySnapshotV1,
  type AnnotationBodyFrameAuthoritySnapshotV1,
} from './annotation-body-presentation-authority';
import {
  type AnnotationFlatPresentationSnapshot,
  type AnnotationPresentationSnapshotApplyResult,
  type AnnotationResidentPagePublication,
  type AnnotationResidentPagePublicationApplyResult,
  type Feature,
  type Genome,
  type RenderState,
} from '../../../types';
import {
  getColor as annotationFeatureGetColor,
  isOutlineOnlyFeature as annotationFeatureIsOutlineOnly,
  isSplicedFeature as annotationFeatureIsSpliced,
  isTranscript as annotationFeatureIsTranscript,
} from './annotation-feature-semantics';
import { type OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';
import { AnnotationBodyFrameController } from './indexed-annotation-body-frame-controller';
import { AnnotationResidentPageController } from './indexed-annotation-resident-page-controller';
import { AnnotationSearchFocusController } from './indexed-annotation-search-focus-controller';
import { AnnotationHitTestController } from './indexed-annotation-hit-test-controller';
import { AnnotationImmediateDrawController } from './indexed-annotation-immediate-draw-controller';
import { AnnotationInteractionOutlineController } from './indexed-annotation-interaction-outline-controller';

import { type ForcedLinearTranscriptPresentationTestState } from '../overview/retained-linear-transcript-layer';
import { retainedOverviewAnnotationsEnabled } from '../overview/retained-overview-style';
import { type PrebuiltGenomeWideTextureMeta } from '../overview/genome-wide-texture-cache-layer';
import { type AnnotationSidecarRasterExternalSources } from '../overview/annotation-sidecar-raster-presenter';
import { IndexedSidecarRasterController } from './indexed-sidecar-raster-controller';
import { IndexedTilePyramidController } from './indexed-tile-pyramid-controller';

import { type CompiledBroadSurfaceRequirementV1 } from './indexed-compiled-broad-requirement';
import {
  type CompiledBroadSurfaceAdmissionProvenanceV1,
  type CompiledBroadSurfaceManifestV2,
} from '../overview/bounded-annotation-broad-surface';
import { type CompiledBroadSurfaceCellAdmissionResultV2 } from '../overview/compiled-broad-surface-pixi-presenter';
import { type CompiledBroadSurfaceDemandV2 } from './indexed-compiled-broad-demand';
import { type CompiledBroadSurfaceTrackOwnerV2 } from './indexed-compiled-broad-frame';
import {
  PrepackedAnnotationSceneController,
  type ResidentPrepackedAnnotationScene,
} from './indexed-prepacked-scene-controller';
import { CompiledBroadSurfaceController } from './indexed-compiled-broad-surface-controller';
import { RetainedLinearPresenter } from './indexed-retained-linear-presenter';

import {
  getColdGestureSnapshot as getColdGestureSnapshotFn,
  getDebugSnapshot as getDebugSnapshotFn,
  type AnnotationSnapshotSources,
} from './indexed-annotation-snapshots';
import { loadAnnotationGenome as loadAnnotationGenomeFn } from './indexed-annotation-genome-ingress';
import { AnnotationLayoutState } from './indexed-annotation-layout-state';
import { setAnnotationFlatPresentationSnapshot as setAnnotationFlatPresentationSnapshotFn } from './indexed-annotation-flat-snapshot';

import { type CompiledBroadSurfaceResidentLeaseReconcileResultV1 } from './indexed-compiled-broad-owner-lifecycle';
import { buildPresentationDebugSnapshot as buildPresentationDebugSnapshotFn } from './indexed-annotation-presentation-audit';
import { commitPrebuiltGenomeWideTexturePolicy as commitPrebuiltGenomeWideTexturePolicyFn } from './indexed-prepacked-prebuilt-texture-policy';

import { reconcileAnnotationLaneEnvelopeAuthority as reconcileAnnotationLaneEnvelopeAuthorityFn } from './indexed-annotation-lane-envelope';

import {
  commitAnnotationPresentationPolicy as commitAnnotationPresentationPolicyFn,
  getAnnotationSearchFocusPresentationSnapshot as getAnnotationSearchFocusPresentationSnapshotFn,
  getCompiledBroadAnnotationInteractionAuthoritySnapshot as getCompiledBroadAnnotationInteractionAuthoritySnapshotFn,
  getPrepackedAnnotationSceneOwnerSnapshot as getPrepackedAnnotationSceneOwnerSnapshotFn,
  overviewCacheContext as overviewCacheContextFn,
  releaseRetiredGpuResourcesAfterPresent as releaseRetiredGpuResourcesAfterPresentFn,
} from './indexed-annotation-lifecycle';
import {
  cdsDetailProgress as cdsDetailProgressFn,
  featureEnvelope as featureEnvelopeFn,
  featureOffset as featureOffsetFn,
  getFeatureRenderOffset as getFeatureRenderOffsetFn,
  scaledBarHeight as scaledBarHeightFn,
  setOverlayLayout as setOverlayLayoutFn,
} from './indexed-annotation-layout';

import {
  ANNOTATION_OVERLAY_POLICY_READINESS_SNAPSHOT_V1,
  type AnnotationOverlayColdGestureSnapshot,
  type AnnotationOverlayDebugSnapshot,
  type AnnotationOverlayPolicyReadinessSnapshotV1,
  type AnnotationPresentationPolicyCommitDispositionV1,
  type AnnotationSearchFocusPresentationSnapshot,
  type CompiledBroadAnnotationInteractionAuthoritySnapshotV1,
  type CompiledBroadSurfaceRuntimeDiagnosticsV2,
  type CompiledBroadSurfaceRuntimeReadinessDiagnosticsV2,
  type CompiledBroadSurfaceSourcePlacementAuthorityV1,
  type CompiledBroadAnnotationInteractionLoadInputV1,
} from './annotation-overlay-types';
import {
  type CompiledBroadSurfaceRgbaCellAdmissionInputV2,
  type CompiledBroadSurfaceRgbaCellAdmissionResultV2,
  type CompiledBroadSurfaceTextureCellAdmissionInputV2,
  type CompiledBroadSurfaceTransparentCellAdmissionInputV2,
} from './indexed-compiled-broad-admit';
import {
  resolvePrepackedAnnotationSearchFocusTarget as resolvePrepackedAnnotationSearchFocusTargetFn,
  type SearchFocusTargetResident,
} from './indexed-annotation-search-focus';
import {
  renderAnnotationOverlayFrame,
  renderRetainedTranscriptDecorations as renderRetainedTranscriptDecorationsFn,
} from './indexed-annotation-retained-draw';
import {
  admitPrepackedAnnotationViewportDetailRoster as admitPrepackedAnnotationViewportDetailRosterFn,
  buildAndLoadPrepackedAnnotationScene as buildAndLoadPrepackedAnnotationSceneFn,
  preparePrepackedAnnotationFineViews as preparePrepackedAnnotationFineViewsFn,
  type PrepackedAnnotationFinePreparationResult,
} from './indexed-prepacked-scene-lifecycle';
export {
  ANNOTATION_OVERLAY_COLD_GESTURE_SNAPSHOT_V1,
  ANNOTATION_OVERLAY_POLICY_READINESS_SNAPSHOT_V1,
  COMPILED_BROAD_ANNOTATION_INTERACTION_AUTHORITY_SNAPSHOT_V1,
  type AnnotationColdGestureOwnerId,
  type AnnotationOverlayColdGestureSnapshot,
  type AnnotationOverlayDebugSnapshot,
  type AnnotationOverlayPolicyReadinessSnapshotV1,
  type AnnotationPresentationPolicyCommitDispositionV1,
  type AnnotationSearchFocusPresentationSnapshot,
  type CompiledBroadAnnotationInteractionAuthoritySnapshotV1,
  type CompiledBroadSurfaceCellDemandAddressV2,
  type CompiledBroadSurfacePlanStatusV2,
  type CompiledBroadSurfaceRuntimeDiagnosticsV2,
  type CompiledBroadSurfaceRuntimeReadinessDiagnosticsV2,
  type CompiledBroadSurfaceSourcePlacementAuthorityV1,
  type CompiledBroadAnnotationInteractionLoadInputV1,
} from './annotation-overlay-types';

import {
  type PrepackedAnnotationSceneLoadInput,
  type PrepackedAnnotationSceneOwnerSnapshot,
  type PrepackedAnnotationSceneBuildOptions,
  type PrepackedAnnotationSceneStatus,
} from '../overview/prepacked-annotation-scene';
import { type AnnotationPolicyGpuRuntimeV1 } from '../overview/annotation-policy-gpu-instances-v1';
import { decodeAnnotationPolicyProjectionFeatureV1 } from '../overview/annotation-policy-projection-v1';

import {
  type AnnotationOverviewCacheContext,
  type OverviewAggregationCache,
} from './annotation-overview-cache';
import { type AnnotationPresentationDebugSnapshot } from './annotation-presentation-debug';

interface ResidentCompiledBroadAnnotationInteractionV1 extends CompiledBroadAnnotationInteractionLoadInputV1 {
  lastUsed: number;
}

const getColor = annotationFeatureGetColor;
const isOutlineOnlyFeature = annotationFeatureIsOutlineOnly;
const isSplicedFeature = annotationFeatureIsSpliced;
const isTranscript = annotationFeatureIsTranscript;

export type { PrepackedAnnotationFinePreparationResult };
export { COMPILED_BROAD_SURFACE_DEMAND_LEASE_V1 } from './indexed-compiled-broad-lease';
export {
  COMPILED_BROAD_SURFACE_DEMAND_V2,
  type CompiledBroadSurfaceDemandStatusV2,
  type CompiledBroadSurfaceDemandV2,
} from './indexed-compiled-broad-demand';
export {
  COMPILED_BROAD_SURFACE_REQUIREMENT_V1,
  type CompiledBroadSurfaceRequirementV1,
} from './indexed-compiled-broad-requirement';
export type {
  CompiledBroadSurfaceRgbaCellAdmissionInputV2,
  CompiledBroadSurfaceRgbaCellAdmissionResultV2,
  CompiledBroadSurfaceTextureCellAdmissionInputV2,
  CompiledBroadSurfaceTransparentCellAdmissionInputV2,
} from './indexed-compiled-broad-admit';
export type { CompiledBroadSurfaceResidentLeaseReconcileResultV1 } from './indexed-compiled-broad-owner-lifecycle';

export class IndexedAnnotationOverlay implements RetainedOverlayTrack {
  readonly id = 'annotations';
  readonly displayName = 'Annotations';
  readonly position: OverlayPosition = 'above';
  sortOrder = 100;
  hitTestOrder = 30;
  enabled = true;

  readonly layoutCacheKey = (): number => 0;

  readonly container = new Container();

  private readonly retainedLinear = new RetainedLinearPresenter();
  getRetainedLinearPresenterForTest(): RetainedLinearPresenter {
    return this.retainedLinear;
  }

  private readonly compiledBroad = new CompiledBroadSurfaceController();
  getCompiledBroadControllerForTest(): CompiledBroadSurfaceController {
    return this.compiledBroad;
  }

  private readonly immediateDraw = new AnnotationImmediateDrawController();
  private annotationColors: ReadonlyMap<number, number> | undefined;
  private readonly mutationSectorGraphics = new Graphics();
  private mutationPaint = buildAnnotationMutationPaint([], undefined, 0);
  private mutationPresentation: RenderState['sequencePresentation'];
  private mutationFeatures: readonly Feature[] | undefined;
  private mutationPresentationVisible = true;
  private mutationSectorReceipt: ReturnType<typeof renderAnnotationMutationSectors> = {
    sectorCount: 0,
    samples: [],
  };
  getImmediateDrawControllerForTest(): AnnotationImmediateDrawController {
    return this.immediateDraw;
  }
  private readonly searchFocus = new AnnotationSearchFocusController();
  getSearchFocusControllerForTest(): AnnotationSearchFocusController {
    return this.searchFocus;
  }
  private readonly hits = new AnnotationHitTestController();
  getHitTestControllerForTest(): AnnotationHitTestController {
    return this.hits;
  }

  get prepackedAnnotationLastHitOwnerKey(): string | null {
    return this.hits.prepackedAnnotationLastHitOwnerKey;
  }
  private readonly outlines = new AnnotationInteractionOutlineController();
  getInteractionOutlineControllerForTest(): AnnotationInteractionOutlineController {
    return this.outlines;
  }

  private readonly tilePyramid = new IndexedTilePyramidController();
  private readonly sidecarRaster = new IndexedSidecarRasterController();
  private readonly prepacked = new PrepackedAnnotationSceneController();
  getPrepackedControllerForTest(): PrepackedAnnotationSceneController {
    return this.prepacked;
  }

  get prepackedAnnotationSceneResidents() {
    return this.prepacked.prepackedAnnotationSceneResidents;
  }
  private readonly layoutState = new AnnotationLayoutState();
  getLayoutStateForTest(): AnnotationLayoutState {
    return this.layoutState;
  }
  private readonly bodyFrame = new AnnotationBodyFrameController();
  getBodyFrameControllerForTest(): AnnotationBodyFrameController {
    return this.bodyFrame;
  }
  private readonly residentPages = new AnnotationResidentPageController();
  getResidentPageControllerForTest(): AnnotationResidentPageController {
    return this.residentPages;
  }
  get maxAnnotationLane() {
    return this.layoutState.maxAnnotationLane;
  }
  set maxAnnotationLane(value) {
    this.layoutState.maxAnnotationLane = value;
  }
  get maxCdsLane() {
    return this.layoutState.maxCdsLane;
  }
  set maxCdsLane(value) {
    this.layoutState.maxCdsLane = value;
  }

  setLayout(
    layout: UnifiedLayout,
    effectiveEnvelope: {
      maxAnnotationLane: number;
      maxCdsLane: number;
    } = {
      maxAnnotationLane: this.maxAnnotationLane,
      maxCdsLane: this.maxCdsLane,
    }
  ): void {
    setOverlayLayoutFn(this.layoutState, layout, effectiveEnvelope);
  }

  private scaledBarHeight(): number {
    return scaledBarHeightFn();
  }

  getFeatureRenderOffset(feature: Feature): number | null {
    return getFeatureRenderOffsetFn(this.layoutState, feature);
  }

  private featureOffset(feature: Feature): number {
    return featureOffsetFn(this.layoutState, feature);
  }

  private featureEnvelope(feature: Feature) {
    return featureEnvelopeFn(this.layoutState, feature);
  }

  private cdsDetailProgress(): number {
    return cdsDetailProgressFn(this.layoutState);
  }

  constructor() {
    this.container.eventMode = 'none';
    this.container.addChild(this.retainedLinear.graphics);

    this.container.addChild(this.retainedLinear.retainedTranscriptDecorationGraphics);
    this.container.addChild(this.mutationSectorGraphics);
    this.retainedLinear.curvedLabels = new CurvedLabelRenderer(this.container);

    this.container.addChild(this.searchFocus.annotationSearchFocusGraphics);
    this.container.addChild(this.outlines.changeDecorationGraphics);
    this.container.addChild(this.outlines.interactionGraphics);
    this.bodyFrame.attach({
      layout: this.layoutState,
      prepacked: this.prepacked,
      compiledBroad: this.compiledBroad,
      retainedLinear: this.retainedLinear,
      tilePyramid: this.tilePyramid,
      annotationLayerTypesForPresentation: () => this.annotationLayerTypesForPresentation(),
      tilePyramidHost: () => this.retainedLinear,
    });
    this.attachPresenterCollaborators();
    this.residentPages.attach({
      layout: this.layoutState,
      prepacked: this.prepacked,
      compiledBroad: this.compiledBroad,
      annotationLayerTypesForPresentation: () => this.annotationLayerTypesForPresentation(),
    });
  }

  private attachPresenterCollaborators(): void {
    const collaborators: OverlayPresenterCollaborators = {
      container: this.container,
      layout: this.layoutState,
      retained: this.retainedLinear,
      compiledBroad: this.compiledBroad,
      prepacked: this.prepacked,
      searchFocus: this.searchFocus,
      hits: this.hits,
      outlines: this.outlines,
      immediateDraw: this.immediateDraw,
      bodyFrame: this.bodyFrame,
      residentPages: this.residentPages,
      tilePyramid: this.tilePyramid,
      sidecarRaster: this.sidecarRaster,
    };
    this.retainedLinear.attach(collaborators);
    this.compiledBroad.attach(collaborators);
    this.prepacked.attach(collaborators);
    this.layoutState.attach(collaborators);
    this.searchFocus.attach(collaborators);
    this.hits.attach(collaborators);
    this.outlines.attach(collaborators);
    this.immediateDraw.attach(collaborators);
  }

  requireCompiledBroadSurface(input: CompiledBroadSurfaceRequirementV1): boolean {
    return this.compiledBroad.requireCompiledBroadSurface(input);
  }

  admitCompiledBroadSurfaceSourcePlacementAuthority(
    authority: CompiledBroadSurfaceSourcePlacementAuthorityV1
  ): boolean {
    return this.compiledBroad.admitCompiledBroadSurfaceSourcePlacementAuthority(authority);
  }

  loadCompiledBroadAnnotationInteraction(
    input: CompiledBroadAnnotationInteractionLoadInputV1
  ): CompiledBroadAnnotationInteractionLoadInputV1 | null {
    return this.compiledBroad.loadCompiledBroadAnnotationInteraction(
      input
    ) as CompiledBroadAnnotationInteractionLoadInputV1 | null;
  }

  private compiledBroadSurfaceProvenanceFailure(
    manifest: CompiledBroadSurfaceManifestV2,
    provenance: CompiledBroadSurfaceAdmissionProvenanceV1 | null | undefined
  ): string | null {
    return this.compiledBroad.compiledBroadSurfaceProvenanceFailure(manifest, provenance);
  }

  private compiledBroadAnnotationInteractionResidentForTrack(
    trackId: string
  ): ResidentCompiledBroadAnnotationInteractionV1 | null {
    return this.compiledBroad.compiledBroadAnnotationInteractionResidentForTrack(
      trackId
    ) as ResidentCompiledBroadAnnotationInteractionV1 | null;
  }

  private compiledBroadSurfaceOwnerRosterForTheme(
    requestedLayerTypes: readonly string[],
    requestedThemeMode: 'light' | 'dark'
  ): Array<{
    trackId: string;
    currentOwner: CompiledBroadSurfaceTrackOwnerV2 | null;
    candidateOwner: CompiledBroadSurfaceTrackOwnerV2 | null;
    owner: CompiledBroadSurfaceTrackOwnerV2 | null;
  }> {
    return this.compiledBroad.compiledBroadSurfaceOwnerRosterForTheme(
      requestedLayerTypes,
      requestedThemeMode
    );
  }

  loadCompiledBroadSurfaceManifest(
    manifest: CompiledBroadSurfaceManifestV2,
    provenance: CompiledBroadSurfaceAdmissionProvenanceV1
  ): boolean {
    return this.compiledBroad.loadCompiledBroadSurfaceManifest(manifest, provenance);
  }

  admitCompiledBroadSurfaceCellTexture(
    input: CompiledBroadSurfaceTextureCellAdmissionInputV2
  ): CompiledBroadSurfaceCellAdmissionResultV2 {
    return this.compiledBroad.admitCompiledBroadSurfaceCellTexture(input);
  }

  admitCompiledBroadSurfaceTransparentCell(
    input: CompiledBroadSurfaceTransparentCellAdmissionInputV2
  ): CompiledBroadSurfaceRgbaCellAdmissionResultV2 {
    return this.compiledBroad.admitCompiledBroadSurfaceTransparentCell(input);
  }

  admitCompiledBroadSurfaceRgbaCell(
    input: CompiledBroadSurfaceRgbaCellAdmissionInputV2
  ): CompiledBroadSurfaceRgbaCellAdmissionResultV2 {
    return this.compiledBroad.admitCompiledBroadSurfaceRgbaCell(input);
  }

  getCompiledBroadSurfaceDemand(
    policy?: AnnotationPolicyGpuRuntimeV1,
    manifestFingerprint?: string
  ): CompiledBroadSurfaceDemandV2 {
    return this.compiledBroad.getCompiledBroadSurfaceDemand(policy, manifestFingerprint);
  }

  isCompiledBroadSurfaceDemandRefreshRequired(
    policy: AnnotationPolicyGpuRuntimeV1,
    manifestFingerprint: string
  ): boolean {
    return this.compiledBroad.isCompiledBroadSurfaceDemandRefreshRequired(
      policy,
      manifestFingerprint
    );
  }

  reconcileCompiledBroadSurfaceResidentLeases(
    demandLeaseIds: readonly string[]
  ): CompiledBroadSurfaceResidentLeaseReconcileResultV1 {
    return this.compiledBroad.reconcileCompiledBroadSurfaceResidentLeases(demandLeaseIds);
  }

  getCompiledBroadSurfaceDiagnostics(): CompiledBroadSurfaceRuntimeDiagnosticsV2 | null {
    return this.compiledBroad.getCompiledBroadSurfaceDiagnostics() as CompiledBroadSurfaceRuntimeDiagnosticsV2 | null;
  }

  getCompiledBroadSurfaceReadinessDiagnostics(): CompiledBroadSurfaceRuntimeReadinessDiagnosticsV2 | null {
    return this.compiledBroad.getCompiledBroadSurfaceReadinessDiagnostics() as CompiledBroadSurfaceRuntimeReadinessDiagnosticsV2 | null;
  }

  getAnnotationPolicyReadinessSnapshot(): AnnotationOverlayPolicyReadinessSnapshotV1 {
    const presentation = this.buildPresentationDebugSnapshot();
    return Object.freeze({
      contract: ANNOTATION_OVERLAY_POLICY_READINESS_SNAPSHOT_V1,
      annotationPresentationOwnerViolations: presentation.annotationPresentationOwnerViolations,
      annotationPresentationLayerTypes: presentation.annotationPresentationLayerTypes,
      annotationPresentationOwners: presentation.annotationPresentationOwners,
      prebuiltGenomeWideTextureLoaded:
        this.retainedLinear.genomeWideTextureCacheLayer?.hasPrebuilt() ?? false,
      prebuiltGenomeWideTextureContractMatch:
        this.retainedLinear.prebuiltRasterContractForLastFrame.contractMatch,
      prebuiltGenomeWideTextureSourceMatch:
        this.retainedLinear.prebuiltRasterContractForLastFrame.sourceMatch,
      prebuiltGenomeWideTexturePlacementMatch:
        this.retainedLinear.prebuiltRasterContractForLastFrame.placementMatch,
      prebuiltGenomeWideTexturePlacementFingerprint:
        this.retainedLinear.prebuiltRasterContractForLastFrame.artifactPlacementFingerprint,
      prebuiltGenomeWideTextureLayerTypes:
        this.retainedLinear.prebuiltRasterContractForLastFrame.artifactLayerTypes,
      prebuiltGenomeWideTextureVisible: presentation.prebuiltGenomeWideTextureVisible,
      prebuiltGenomeWideTextureEligible: presentation.prebuiltGenomeWideTextureEligible,
      compiledBroad: this.getCompiledBroadSurfaceReadinessDiagnostics(),
    });
  }

  clearCompiledBroadSurfaceManifest(manifestFingerprint?: string): void {
    this.compiledBroad.clearCompiledBroadSurfaceManifest(manifestFingerprint);
  }

  clearCompiledBroadSurfaceRequirement(): void {
    this.layoutState.clearCompiledBroadSurfaceRequirement();
  }

  installSidecarRasterSource(sources: AnnotationSidecarRasterExternalSources): void {
    this.sidecarRaster.install(sources, {
      parentContainer: this.container,
      readRenderer: () => this.retainedLinear.pixiRenderer,
    });
  }

  clearSidecarRasterSource(): void {
    this.sidecarRaster.clear();
  }

  setSidecarRasterVisibleTypes(types: readonly string[]): void {
    this.sidecarRaster.setVisibleTypes(types);
  }

  getSidecarRasterVisibleTypes(): readonly string[] {
    return this.sidecarRaster.getVisibleTypes();
  }

  setSidecarRasterLaneLimit(laneLimit: number): void {
    this.sidecarRaster.setLaneLimit(laneLimit);
  }

  getSidecarRasterLaneLimit(): number {
    return this.sidecarRaster.getLaneLimit();
  }

  getSidecarRasterAvailableTypes(): readonly string[] {
    return this.sidecarRaster.getAvailableTypes();
  }

  setRenderer(renderer: Renderer | null): void {
    this.retainedLinear.setRenderer(renderer);
  }

  loadPrepackedAnnotationScene(input: PrepackedAnnotationSceneLoadInput): boolean {
    return this.prepacked.load(input);
  }

  preparePrepackedAnnotationScene(input: PrepackedAnnotationSceneLoadInput): boolean {
    return this.prepacked.prepare(input);
  }

  preparePrepackedAnnotationFineViews(
    viewportStartBp: number,
    viewportEndBp: number,
    _themeMode: 'light' | 'dark',
    deadlineMs = Number.POSITIVE_INFINITY
  ): PrepackedAnnotationFinePreparationResult {
    return preparePrepackedAnnotationFineViewsFn(
      this.prepacked,
      viewportStartBp,
      viewportEndBp,
      _themeMode,
      deadlineMs
    );
  }

  admitPrepackedAnnotationViewportDetailRoster(
    viewportStartBp: number,
    viewportEndBp: number,
    _themeMode: 'light' | 'dark'
  ): boolean {
    return admitPrepackedAnnotationViewportDetailRosterFn(
      this.prepacked,
      viewportStartBp,
      viewportEndBp,
      _themeMode
    );
  }

  activatePrepackedAnnotationScene(ownerKey: string): boolean {
    return this.prepacked.activate(ownerKey);
  }

  clearPrepackedAnnotationScene(): void {
    this.prepacked.clear();
  }

  buildAndLoadPrepackedAnnotationScene(
    options: PrepackedAnnotationSceneBuildOptions
  ): PrepackedAnnotationSceneLoadInput | null {
    return buildAndLoadPrepackedAnnotationSceneFn(this.prepacked, options);
  }

  getPrepackedAnnotationFeatureIndex(
    partitionKey: string,
    localInstanceIndex: number
  ): number | null {
    return (
      this.prepacked.prepackedAnnotationSceneLayer?.featureIndexFor(
        partitionKey,
        localInstanceIndex
      ) ?? null
    );
  }

  updatePrepackedAnnotationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean {
    return this.updateAnnotationPresentationPolicy(policy);
  }

  updateAnnotationPresentationPolicy(policy: AnnotationPolicyGpuRuntimeV1): boolean {
    return this.commitAnnotationPresentationPolicy(policy).status === 'committed';
  }

  commitAnnotationPresentationPolicy(
    policy: AnnotationPolicyGpuRuntimeV1
  ): AnnotationPresentationPolicyCommitDispositionV1 {
    return commitAnnotationPresentationPolicyFn(this.prepacked, policy);
  }

  private reconcileAnnotationLaneEnvelopeAuthority(): void {
    reconcileAnnotationLaneEnvelopeAuthorityFn(this.layoutState);
  }

  reconcileAnnotationLaneEnvelopeForFrame(): void {
    this.reconcileAnnotationLaneEnvelopeAuthority();
  }

  getPrepackedAnnotationSceneOwnerSnapshot(): PrepackedAnnotationSceneOwnerSnapshot {
    return getPrepackedAnnotationSceneOwnerSnapshotFn(this.prepacked);
  }

  getAnnotationBodyPresentationAuthoritySnapshot(): AnnotationBodyFrameAuthoritySnapshotV1 {
    return createAnnotationBodyFrameAuthoritySnapshotV1({
      commitEpoch: this.bodyFrame.annotationBodyPresentationCommitEpoch,
      eligibility: this.bodyFrame.annotationBodyFrameEligibility,
      generation: this.bodyFrame.annotationBodyPresentationGeneration,
      frameOwner: this.bodyFrame.annotationBodyFrameOwner,
    });
  }

  private destroyPrepackedAnnotationSceneResident(
    ownerKey: string,
    status: PrepackedAnnotationSceneStatus,
    recordOwnerChange = true
  ): void {
    this.prepacked.destroyPrepackedAnnotationSceneResident(ownerKey, status, recordOwnerChange);
  }

  releaseRetiredGpuResourcesAfterPresent(force = false): void {
    releaseRetiredGpuResourcesAfterPresentFn(this.prepacked, force);
  }

  async buildAndExtractGenomeWideTexturePng(): Promise<{
    dataUrl: string;
    widthPx: number;
    heightPx: number;
    resolution: number;
    spineOffsetPx: number;
    genomeLength: number;
    maxAnnotationLane: number;
    maxCdsLane: number;
    layerTypes: string[];
  } | null> {
    return this.retainedLinear.buildAndExtractGenomeWideTexturePng();
  }

  loadPrebuiltGenomeWideTexture(image: ImageBitmap, meta: PrebuiltGenomeWideTextureMeta): void {
    this.retainedLinear.loadPrebuiltGenomeWideTexture(image, meta);
  }

  commitPrebuiltGenomeWideTexturePolicy(
    image: ImageBitmap,
    meta: PrebuiltGenomeWideTextureMeta,
    policy: AnnotationPolicyGpuRuntimeV1
  ): boolean {
    return commitPrebuiltGenomeWideTexturePolicyFn(this.retainedLinear, image, meta, policy);
  }

  clearPrebuiltGenomeWideTexture(): void {
    this.retainedLinear.clearPrebuiltGenomeWideTexture();
  }

  isPrebuiltGenomeWideTextureLoaded(): boolean {
    return this.retainedLinear.isPrebuiltGenomeWideTextureLoaded();
  }

  getCompiledBroadAnnotationInteractionAuthoritySnapshot(): CompiledBroadAnnotationInteractionAuthoritySnapshotV1 {
    return getCompiledBroadAnnotationInteractionAuthoritySnapshotFn(this.compiledBroad);
  }

  setPresentationVisible(visible: boolean): void {
    this.mutationPresentationVisible = visible;
    if (!visible) this.mutationSectorGraphics.visible = false;
    this.retainedLinear.setPresentationVisible(visible);
  }

  buildRetainedData(_genome: Genome): void {
    this.retainedLinear.buildRetainedData();
  }

  private syncRetainedLinearOverviewLayers(
    path: PathMapper,
    state: RenderState,
    overviewCache: OverviewAggregationCache,
    featuresToRender: readonly Feature[]
  ): Set<Feature> | null {
    return this.retainedLinear.syncRetainedLinearOverviewLayers(
      path,
      state,
      overviewCache,
      featuresToRender
    );
  }

  private renderRetainedTranscriptDecorations(
    batchedTranscriptSet: ReadonlySet<Feature> | null,
    path: PathMapper,
    state: RenderState,
    sourceFeatures: readonly Feature[] = this.layoutState.features
  ): void {
    renderRetainedTranscriptDecorationsFn(
      this.retainedLinear,
      batchedTranscriptSet,
      path,
      state,
      sourceFeatures
    );
  }

  private clearDecorationCache(): void {
    this.retainedLinear.clearDecorationCache();
  }

  releaseForcedDoubleDrawForTest(): ForcedLinearTranscriptPresentationTestState {
    return (
      this.retainedLinear.retainedLinearTranscriptLayer?.releaseForcedPresentationForTest() ?? {
        presenting: false,
        retainedBlockCount: 0,
        sentinelResident: false,
      }
    );
  }

  private compiledBroadSurfaceOwnerForTrack(
    trackId: string
  ): CompiledBroadSurfaceTrackOwnerV2 | null {
    return this.compiledBroad.compiledBroadSurfaceOwnerForTrack(trackId);
  }

  private compiledBroadSurfaceCandidateOwnerForTrack(
    trackId: string
  ): CompiledBroadSurfaceTrackOwnerV2 | null {
    return this.compiledBroad.compiledBroadSurfaceCandidateOwnerForTrack(trackId);
  }

  private compiledBroadSurfaceLaneStart(
    trackId: string,
    requestedLayerTypes: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    return this.compiledBroad.compiledBroadSurfaceLaneStart(trackId, requestedLayerTypes, policy);
  }

  private annotationTrackRealizedLaneCapacity(
    trackId: string,
    policy: AnnotationPolicyGpuRuntimeV1,
    preserveLegacyFixedCapacity = this.annotationLayerTypesForPresentation().length <= 1
  ): number {
    return this.compiledBroad.annotationTrackRealizedLaneCapacity(
      trackId,
      policy,
      preserveLegacyFixedCapacity
    );
  }

  private annotationTrackStackMaxLane(policy: AnnotationPolicyGpuRuntimeV1): number {
    return this.compiledBroad.annotationTrackStackMaxLane(policy);
  }

  private sealCompiledBroadPresentedFrame(
    camera: RetainedOverlayCameraState,
    options: { clearImmediate: boolean }
  ): true {
    return this.retainedLinear.sealCompiledBroadPresentedFrame(camera, options);
  }

  private finalizeCompiledBroadSurfaceFrame(camera: RetainedOverlayCameraState): true {
    return this.sealCompiledBroadPresentedFrame(camera, { clearImmediate: true });
  }

  updateRetainedCamera(camera: RetainedOverlayCameraState): boolean {
    this.syncAnnotationColors(camera.state);
    const presented = this.retainedLinear.updateRetainedCamera(camera);
    if (presented) this.renderMutationSectors(camera.path, camera.state);
    return presented;
  }

  updateRetainedInteraction(_state: RenderState): void {
    if (this.retainedLinear.retainedOverviewMode === 'retained') {
      this.retainedLinear.retainedOverviewInteractionUpdates += 1;
    }
  }

  getRetainedDebugSnapshot(): RetainedOverlayDebugSnapshot {
    return {
      id: 'annotations.overview-bodies',
      style: this.retainedLinear.retainedOverviewStyle,
      supported: this.layoutState.features.length > 0,
      enabled: retainedOverviewAnnotationsEnabled(),
      mode: this.retainedLinear.retainedOverviewMode,
      dataBuilds: this.retainedLinear.retainedOverviewDataBuilds,
      cameraUpdates: this.retainedLinear.retainedOverviewCameraUpdates,
      interactionUpdates: this.retainedLinear.retainedOverviewInteractionUpdates,
      fallbackRenders: this.retainedLinear.retainedOverviewFallbackRenders,
      lastFallbackReason: this.retainedLinear.retainedOverviewFallbackReason,
      retainedInstanceCount: this.retainedLinear.retainedOverviewInstanceCount,
      visibleInstanceCount: this.retainedLinear.retainedOverviewVisibleInstanceCount,
    };
  }

  computeHeight(_genome: Genome, _state: RenderState, _pixelsPerBp: number): number {
    if (this.layoutState.features.length === 0) return 0;

    return Math.max(0, this.maxAnnotationLane + 1) * ANNOTATION_LANE_TOTAL;
  }

  loadGenome(genome: Genome): void {
    this.outlines.clearChangeDecorations();
    loadAnnotationGenomeFn(this.layoutState, genome);
  }

  setAnnotationPresentationSnapshot(
    snapshot: AnnotationFlatPresentationSnapshot
  ): AnnotationPresentationSnapshotApplyResult {
    return this.setAnnotationFlatPresentationSnapshot(snapshot);
  }

  setAnnotationFlatPresentationSnapshot(
    snapshot: AnnotationFlatPresentationSnapshot
  ): AnnotationPresentationSnapshotApplyResult {
    return setAnnotationFlatPresentationSnapshotFn(this.layoutState, snapshot);
  }

  ingestAnnotationResidentPages(
    publication: AnnotationResidentPagePublication
  ): AnnotationResidentPagePublicationApplyResult {
    return this.residentPages.ingestAnnotationResidentPages(publication);
  }

  getAnnotationPresentationFeatures(): ReadonlyArray<Feature> {
    return this.layoutState.features;
  }

  selectResidentAnnotationFeaturesForViewport(
    viewStartBp: number,
    viewEndBp: number,
    annotationSearchFocus: RenderState['annotationSearchFocus'] = null
  ): Readonly<{
    status: 'unavailable' | 'ready' | 'incomplete';
    key: string | null;
    features: ReadonlyArray<Feature>;
  }> {
    return this.residentPages.selectResidentAnnotationFeaturesForViewport(
      viewStartBp,
      viewEndBp,
      annotationSearchFocus
    );
  }

  private overviewCacheContext(): AnnotationOverviewCacheContext {
    const layout = this.layoutState;
    return overviewCacheContextFn(
      {
        features: layout.features,
        genomeLength: layout.genomeLength,
        _layout: layout._layout,
        maxAnnotationLane: layout.maxAnnotationLane,
        maxCdsLane: layout.maxCdsLane,
        featureOffset: (feature) => this.featureOffset(feature),
        scaledBarHeight: () => this.scaledBarHeight(),
      },
      getColor,
      isOutlineOnlyFeature,
      isSplicedFeature,
      isTranscript
    );
  }

  render(path: PathMapper, state: RenderState, _yOffset: number, _height: number): void {
    this.syncAnnotationColors(state);
    renderAnnotationOverlayFrame(this.retainedLinear, path, state);
    this.renderMutationSectors(path, state);
  }

  private syncAnnotationColors(state: RenderState): void {
    const presentation = state.sequencePresentation;
    const colors = presentation?.annotationColors;
    if (
      colors === this.annotationColors &&
      presentation === this.mutationPresentation &&
      this.layoutState.features === this.mutationFeatures
    )
      return;
    this.annotationColors = colors;
    this.mutationPresentation = presentation;
    this.mutationFeatures = this.layoutState.features;
    this.mutationPaint = buildAnnotationMutationPaint(
      this.layoutState.features,
      presentation,
      this.layoutState.genomeLength
    );
    this.retainedLinear.lastRenderKey = '';
    this.clearDecorationCache();
  }

  private renderMutationSectors(path: PathMapper, state: RenderState): void {
    if (!this.mutationPresentationVisible) {
      this.mutationSectorGraphics.visible = false;
      return;
    }
    const halfHeight = this.scaledBarHeight() / 2;
    const detail = this.cdsDetailProgress();
    this.mutationSectorReceipt = renderAnnotationMutationSectors(
      {
        featureById: this.layoutState.featureById,
        featureOffset: (feature) => this.featureOffset(feature),
        halfHeight,
        outlineFor: (feature) => {
          if (
            !path.isArcMode &&
            this.retainedLinear.retainedLinearTranscriptFeatureSet?.has(feature)
          ) {
            return retainedAnnotationSectorOutline(
              feature,
              path,
              state,
              this.featureOffset(feature),
              halfHeight,
              detail
            );
          }
          this.ensureInteractionOutline(path, feature.id);
          return this.immediateDraw.outlineCache.get(feature.id) ?? [];
        },
      },
      this.mutationSectorGraphics,
      path,
      this.mutationPaint,
      detail
    );
  }

  private ensureInteractionOutline(path: PathMapper, featureId: number): void {
    this.outlines.ensureInteractionOutline(path, featureId);
  }

  private renderInteractionOutlines(path: PathMapper, state: RenderState): void {
    this.outlines.render(path, state);
  }

  renderCompoundCdsInteractionOutlines(
    path: PathMapper,
    state: RenderState,
    codonContours: ReadonlyMap<number, readonly number[][]>
  ): void {
    if (codonContours.size) this.outlines.render(path, state, codonContours);
  }

  private resolvePrepackedAnnotationSearchFocusTarget(
    focus: NonNullable<RenderState['annotationSearchFocus']>
  ): Readonly<{
    resident: ResidentPrepackedAnnotationScene;
    featureIndex: number;
    presentationTrackIds: readonly string[];
  }> | null {
    return resolvePrepackedAnnotationSearchFocusTargetFn(
      {
        compiledBroadSurfacePresentingLayerTypes: () =>
          this.compiledBroad.compiledBroadSurfacePresentingLayerTypes(),
        prepackedAnnotationScenePresentingResidents: () =>
          this.prepacked.prepackedAnnotationScenePresentingResidents(),
        compiledBroadSurfaceInteractionResidentForTrack: (trackId) =>
          this.compiledBroad.compiledBroadSurfaceInteractionResidentForTrack(
            trackId
          ) as SearchFocusTargetResident | null,
      },
      focus
    ) as Readonly<{
      resident: ResidentPrepackedAnnotationScene;
      featureIndex: number;
      presentationTrackIds: readonly string[];
    }> | null;
  }

  private prepackedAnnotationPolicyFeatureIsDurablyVisible(
    resident: ResidentPrepackedAnnotationScene,
    featureIndex: number
  ): boolean {
    const runtimePolicy = this.prepacked.prepackedAnnotationRuntimePolicy;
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

  annotationSearchFocusDurableVisibility(
    focus: RenderState['annotationSearchFocus']
  ): 'visible' | 'filtered' | 'unavailable' {
    if (!focus) return 'unavailable';
    const target = this.resolvePrepackedAnnotationSearchFocusTarget(focus);
    if (!target) return 'unavailable';
    return this.prepackedAnnotationPolicyFeatureIsDurablyVisible(
      target.resident,
      target.featureIndex
    )
      ? 'visible'
      : 'filtered';
  }

  private buildPresentationDebugSnapshot(): AnnotationPresentationDebugSnapshot {
    return buildPresentationDebugSnapshotFn(this.retainedLinear);
  }

  private annotationSnapshotSources(): AnnotationSnapshotSources {
    return {
      retained: this.retainedLinear,
      prepacked: this.prepacked,
      compiled: this.compiledBroad,
      layout: this.layoutState,
      searchFocus: this.searchFocus,
      hits: this.hits,
      outlines: this.outlines,
      residentPages: this.residentPages,
      tilePyramid: this.tilePyramid,
      leftover: {
        currentGenomeIdentity: this.layoutState.currentGenomeIdentity,
        currentAnnotationSourceFingerprint: this.layoutState.currentAnnotationSourceFingerprint,
        currentAnnotationPlacementFingerprint:
          this.layoutState.currentAnnotationPlacementFingerprint,
        annotationRequestedLayerTypes: this.layoutState.annotationRequestedLayerTypes,
        annotationLayerTypesForPresentation: () => this.annotationLayerTypesForPresentation(),
        graphics: this.retainedLinear.graphics,
        labelIndex: this.retainedLinear.labelIndex,
        labelPool: this.retainedLinear.labelPool,
        curvedLabels: this.retainedLinear.curvedLabels,
        retainedTranscriptDecorationBuilds: this.retainedLinear.retainedTranscriptDecorationBuilds,
        featureEnvelope: (feature) => this.featureEnvelope(feature),
        prepackedAnnotationScenePresentingResidents: () =>
          this.prepackedAnnotationScenePresentingResidents(),
        getPrepackedAnnotationSceneOwnerSnapshot: () =>
          this.getPrepackedAnnotationSceneOwnerSnapshot(),
      },
    };
  }

  getColdGestureSnapshot(): AnnotationOverlayColdGestureSnapshot {
    return getColdGestureSnapshotFn(this.annotationSnapshotSources());
  }

  getAnnotationSearchFocusPresentationSnapshot(): AnnotationSearchFocusPresentationSnapshot {
    return getAnnotationSearchFocusPresentationSnapshotFn(this.searchFocus);
  }

  getDebugSnapshot(): AnnotationOverlayDebugSnapshot & {
    readonly annotationMutationSectors: ReturnType<typeof renderAnnotationMutationSectors>;
  } {
    return {
      ...getDebugSnapshotFn(this.annotationSnapshotSources()),
      annotationMutationSectors: this.mutationSectorReceipt,
    };
  }

  private annotationLayerTypesForPresentation(): string[] {
    return this.layoutState.annotationLayerTypesForPresentation();
  }

  private prepackedAnnotationScenePresentingResidents(): ResidentPrepackedAnnotationScene[] {
    return this.prepacked.prepackedAnnotationScenePresentingResidents();
  }

  hitTest(
    screenX: number,
    screenY: number,
    path: PathMapper,
    _state: RenderState
  ): OverlayHitResult | null {
    return this.hits.hitTest(screenX, screenY, path);
  }

  getChangeDecorationSnapshot(): { commandCount: number; featureIds: readonly number[] } {
    return {
      commandCount: this.outlines.lastChangeDecorationCommandCount,
      featureIds: this.outlines.lastChangeDecorationFeatureIds,
    };
  }

  destroy(): void {
    this.mutationSectorGraphics.destroy();
    this.outlines.changeDecorationGraphics.destroy();
    this.retainedLinear.destroy();
  }
}

export { IndexedAnnotationOverlay as AnnotationOverlay };
