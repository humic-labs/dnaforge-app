import { Graphics } from 'pixi.js';
import type { Feature, RenderState } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import type { OutlineCommand } from './annotation-feature-geometry';
import { isTranscript } from './annotation-feature-semantics';
import {
  invalidateCameraDependentInteractionOutline,
  setFeatureOutline,
  strokeOutlineCommand,
} from './indexed-annotation-draft-outlines';
import {
  ensureInteractionOutline as ensureInteractionOutlineFn,
  renderInteractionOutlines as renderInteractionOutlinesFn,
  type EnsureInteractionOutlineHost,
  type InteractionOutlineCompactResident,
  type InteractionOutlineHost,
  type InteractionOutlinePrepackedResident,
} from './indexed-annotation-interaction-outlines';
import {
  strokeCompiledBroadInteractionFeature as strokeCompiledBroadInteractionFeatureFn,
  type CompiledBroadStrokeHost,
} from './indexed-annotation-compiled-broad-stroke';
import type { AnnotationPolicyGpuRuntimeV1 } from '../overview/annotation-policy-gpu-instances-v1';
import { renderAnnotationChangeDecorations } from './indexed-annotation-change-decorations';

import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';

function idleOutlineSources() {
  return {
    prepacked: {
      prepackedAnnotationRuntimePolicy: null,
      prepackedAnnotationSceneResidents: new Map<string, InteractionOutlinePrepackedResident>(),
      strokePrepackedInteractionFeature: () => 0,
      prepackedResidentTrackOffsetPx: () => 0,
      prepackedRendererIdForCanonicalIdentity: () => null,
    },
    layout: {
      maxAnnotationLane: 0,
      genomeLength: 0,
      featureById: new Map<number, Feature>(),
      annotationLayerTypesForPresentation: () => [],
      prepackedAnnotationCenterScreenY: () => null,
      featureOffset: () => 0,
      scaledBarHeight: () => 0,
    },
    hits: {
      prepackedAnnotationLastHitOwnerKey: null,
    },
    compiledBroad: {
      compiledBroadAnnotationInteractionResidents: new Map<
        string,
        InteractionOutlineCompactResident
      >(),
      compiledBroadSurfaceInteractionResidentForTrack: () => null,
      compiledBroadSurfaceOwnerForTrack: () => null,
      compiledBroadAnnotationInteractionResidentForTrack: () => null,
      compiledBroadSurfaceLaneStart: () => 0,
    },
    immediateDraw: {
      outlineCache: new Map<number, OutlineCommand[]>(),
      cdsDetailProgress: () => 0,
      standardFeatureDrawPoints: () => [],
      transcriptGlyphOutlineCommands: () => [],
    },
    retained: {
      retainedOverviewMode: 'inactive',
      retainedLinearTranscriptFeatureSet: null,
    },
    searchFocus: {
      renderAnnotationSearchFocus() {},
    },
  };
}

export class AnnotationInteractionOutlineController
  implements InteractionOutlineHost, EnsureInteractionOutlineHost, CompiledBroadStrokeHost
{
  lastInteractionOutlineCommandCount = 0;
  readonly interactionGraphics = new Graphics();
  readonly changeDecorationGraphics = new Graphics();
  lastChangeDecorationCommandCount = 0;
  lastChangeDecorationFeatureIds: number[] = [];

  private sources: OverlayPresenterCollaborators | ReturnType<typeof idleOutlineSources> =
    idleOutlineSources();

  attach(collaborators: OverlayPresenterCollaborators): void {
    this.sources = collaborators;
  }

  get prepackedAnnotationRuntimePolicy() {
    return this.sources.prepacked.prepackedAnnotationRuntimePolicy;
  }
  get maxAnnotationLane() {
    return this.sources.layout.maxAnnotationLane;
  }
  get prepackedAnnotationLastHitOwnerKey() {
    return this.sources.hits.prepackedAnnotationLastHitOwnerKey;
  }
  get prepackedAnnotationSceneResidents(): InteractionOutlineHost['prepackedAnnotationSceneResidents'] {
    return this.sources.prepacked.prepackedAnnotationSceneResidents;
  }
  get compiledBroadAnnotationInteractionResidents(): InteractionOutlineHost['compiledBroadAnnotationInteractionResidents'] {
    return this.sources.compiledBroad
      .compiledBroadAnnotationInteractionResidents as InteractionOutlineHost['compiledBroadAnnotationInteractionResidents'];
  }
  get outlineCache() {
    return this.sources.immediateDraw.outlineCache;
  }
  get genomeLength() {
    return this.sources.layout.genomeLength;
  }
  get featureById() {
    return this.sources.layout.featureById;
  }
  get retainedOverviewMode(): string {
    return this.sources.retained.retainedOverviewMode;
  }
  get retainedLinearTranscriptFeatureSet(): ReadonlySet<Feature> | null {
    return this.sources.retained.retainedLinearTranscriptFeatureSet;
  }

  renderAnnotationSearchFocus(path: PathMapper, state: RenderState): void {
    this.sources.searchFocus.renderAnnotationSearchFocus(path, state);
  }
  annotationLayerTypesForPresentation(): string[] {
    return this.sources.layout.annotationLayerTypesForPresentation();
  }
  compiledBroadSurfaceInteractionResidentForTrack(
    trackType: string
  ): InteractionOutlinePrepackedResident | null {
    return this.sources.compiledBroad.compiledBroadSurfaceInteractionResidentForTrack(
      trackType
    ) as InteractionOutlinePrepackedResident | null;
  }
  compiledBroadSurfaceOwnerForTrack(
    trackType: string
  ): ReturnType<InteractionOutlineHost['compiledBroadSurfaceOwnerForTrack']> {
    return this.sources.compiledBroad.compiledBroadSurfaceOwnerForTrack(trackType);
  }
  compiledBroadAnnotationInteractionResidentForTrack(
    trackType: string
  ): InteractionOutlineCompactResident | null {
    return this.sources.compiledBroad.compiledBroadAnnotationInteractionResidentForTrack(
      trackType
    ) as InteractionOutlineCompactResident | null;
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
  strokePrepackedInteractionFeature(
    graphics: Graphics,
    path: PathMapper,
    state: RenderState,
    resident: InteractionOutlinePrepackedResident,
    rendererId: number,
    forceSelected: boolean,
    laneOffsetPx: number
  ): number {
    return this.sources.prepacked.strokePrepackedInteractionFeature(
      graphics,
      path,
      state,
      resident as Parameters<
        OverlayPresenterCollaborators['prepacked']['strokePrepackedInteractionFeature']
      >[3],
      rendererId,
      forceSelected,
      laneOffsetPx
    );
  }
  prepackedResidentTrackOffsetPx(
    resident: InteractionOutlinePrepackedResident,
    requestedLayerTypes: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    return this.sources.prepacked.prepackedResidentTrackOffsetPx(
      resident,
      requestedLayerTypes,
      policy
    );
  }
  prepackedRendererIdForCanonicalIdentity(
    canonicalIdentity: string
  ): { ownerKey: string; rendererId: number } | null {
    return this.sources.prepacked.prepackedRendererIdForCanonicalIdentity(canonicalIdentity);
  }
  prepackedAnnotationCenterScreenY(path: PathMapper, offsetPx: number): number | null {
    return this.sources.layout.prepackedAnnotationCenterScreenY(path, offsetPx);
  }
  featureOffset(feature: Feature): number {
    return this.sources.layout.featureOffset(feature);
  }
  scaledBarHeight(): number {
    return this.sources.layout.scaledBarHeight();
  }
  cdsDetailProgress(): number {
    return this.sources.immediateDraw.cdsDetailProgress();
  }
  standardFeatureDrawPoints(
    feature: Feature,
    endBp: number,
    pixelWidth: number,
    path: PathMapper,
    hitPts: number[]
  ): number[] {
    return this.sources.immediateDraw.standardFeatureDrawPoints(
      feature,
      endBp,
      pixelWidth,
      path,
      hitPts
    );
  }
  transcriptGlyphOutlineCommands(feature: Feature, path: PathMapper): OutlineCommand[] {
    return this.sources.immediateDraw.transcriptGlyphOutlineCommands(feature, path);
  }

  setFeatureOutline(featureId: number, commands: OutlineCommand[]): void {
    setFeatureOutline(this.outlineCache, featureId, commands);
  }

  strokeOutlineCommand(graphics: Graphics, command: OutlineCommand): void {
    strokeOutlineCommand(graphics, command);
  }

  strokeCompiledBroadInteractionFeature(
    graphics: Graphics,
    path: PathMapper,
    state: RenderState,
    resident: InteractionOutlineCompactResident,
    rendererId: number,
    forceSelected = false,
    trackOffsetPx = 0
  ): number {
    return strokeCompiledBroadInteractionFeatureFn(
      this,
      graphics,
      path,
      state,
      resident,
      rendererId,
      forceSelected,
      trackOffsetPx
    );
  }

  ensureInteractionOutline(path: PathMapper, featureId: number, state?: RenderState): void {
    ensureInteractionOutlineFn(this, path, featureId, state);
  }

  invalidateCameraDependentInteractionOutline(featureId: number): void {
    invalidateCameraDependentInteractionOutline(this, featureId, isTranscript);
  }

  clearChangeDecorations(): void {
    if (!this.lastChangeDecorationCommandCount) return;
    this.changeDecorationGraphics.clear();
    this.changeDecorationGraphics.visible = false;
    this.lastChangeDecorationCommandCount = 0;
    this.lastChangeDecorationFeatureIds = [];
  }

  render(
    path: PathMapper,
    state: RenderState,
    codonContours?: ReadonlyMap<number, readonly number[][]>
  ): void {
    const graphics = this.changeDecorationGraphics;
    if (
      !codonContours &&
      (state.annotationChangeDecorations?.size || this.lastChangeDecorationCommandCount)
    ) {
      graphics.clear();
      const result = renderAnnotationChangeDecorations(this, graphics, path, state);
      this.lastChangeDecorationCommandCount = result.commandCount;
      this.lastChangeDecorationFeatureIds = result.featureIds;
      graphics.visible = result.commandCount > 0;
    }
    renderInteractionOutlinesFn(this, path, state, codonContours);
  }

  renderInteractionOutlines(path: PathMapper, state: RenderState): void {
    this.render(path, state);
  }
}

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlayOutlinesCollaborator extends AnnotationInteractionOutlineController {}
}
