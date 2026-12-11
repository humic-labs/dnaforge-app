import { Graphics } from 'pixi.js';
import type { Feature, RenderState } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import type { UnifiedLayout } from '../shared/track-layout';
import type { TrackContract } from '../shared/lane-contracts';
import type { OutlineCommand } from './annotation-feature-geometry';
import type { AnnotationPolicyGpuRuntimeV1 } from '../overview/annotation-policy-gpu-instances-v1';
import type { CompiledBroadSurfaceTrackOwnerV2 } from './indexed-compiled-broad-frame';
import type { PrepackedAnnotationSceneLoadInput } from '../overview/prepacked-annotation-scene';
import {
  renderAnnotationSearchFocus as renderAnnotationSearchFocusFn,
  resolvePrepackedAnnotationSearchFocusTarget as resolvePrepackedAnnotationSearchFocusTargetFn,
  type SearchFocusHost,
} from './indexed-annotation-search-focus';

import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';

export class AnnotationSearchFocusController implements SearchFocusHost {
  annotationSearchFocusMaskDrawCount = 0;
  annotationSearchFocusPrimitiveDrawCount = 0;
  annotationSearchFocusResolvedTrackId: string | null = null;
  annotationSearchFocusResolvedCanonicalIdentity: string | null = null;
  annotationSearchFocusPresentationLane: number | null = null;
  readonly annotationSearchFocusGraphics = new Graphics();

  private collaborators: OverlayPresenterCollaborators | null = null;
  attach(collaborators: OverlayPresenterCollaborators): void {
    this.collaborators = collaborators;
  }

  get genomeLength() {
    return this.collaborators ? this.collaborators.layout.genomeLength : 0;
  }
  get layout() {
    return this.collaborators ? this.collaborators.layout._layout : null;
  }
  get contract() {
    return this.collaborators ? this.collaborators.layout._contract : null;
  }
  get maxAnnotationLane() {
    return this.collaborators ? this.collaborators.layout.maxAnnotationLane : 0;
  }
  get maxCdsLane() {
    return this.collaborators ? this.collaborators.layout.maxCdsLane : -1;
  }
  get prepackedAnnotationRuntimePolicy() {
    return this.collaborators
      ? this.collaborators.prepacked.prepackedAnnotationRuntimePolicy
      : null;
  }
  resolvePrepackedAnnotationSearchFocusTarget(
    focus: NonNullable<RenderState['annotationSearchFocus']>
  ): ReturnType<SearchFocusHost['resolvePrepackedAnnotationSearchFocusTarget']> {
    const collaborators = this.collaborators;
    if (!collaborators) return null;
    return resolvePrepackedAnnotationSearchFocusTargetFn(
      {
        compiledBroadSurfacePresentingLayerTypes: () =>
          collaborators.compiledBroad.compiledBroadSurfacePresentingLayerTypes(),
        prepackedAnnotationScenePresentingResidents: () =>
          collaborators.prepacked.prepackedAnnotationScenePresentingResidents(),
        compiledBroadSurfaceInteractionResidentForTrack: (trackId) =>
          collaborators.compiledBroad.compiledBroadSurfaceInteractionResidentForTrack(
            trackId
          ) as never,
      },
      focus
    ) as ReturnType<SearchFocusHost['resolvePrepackedAnnotationSearchFocusTarget']>;
  }
  compiledBroadSurfaceOwnerForTrack(trackId: string): CompiledBroadSurfaceTrackOwnerV2 | null {
    if (!this.collaborators) return null;
    return this.collaborators.compiledBroad.compiledBroadSurfaceOwnerForTrack(
      trackId
    ) as ReturnType<SearchFocusHost['compiledBroadSurfaceOwnerForTrack']>;
  }
  compiledBroadSurfaceLaneStart(
    trackId: string,
    presentationTrackIds: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    if (!this.collaborators) return 0;
    return this.collaborators.compiledBroad.compiledBroadSurfaceLaneStart(
      trackId,
      presentationTrackIds,
      policy
    );
  }
  annotationTrackRealizedLaneCapacity(
    trackId: string,
    policy: AnnotationPolicyGpuRuntimeV1,
    singleTrack: boolean
  ): number {
    if (!this.collaborators) return 0;
    return this.collaborators.compiledBroad.annotationTrackRealizedLaneCapacity(
      trackId,
      policy,
      singleTrack
    );
  }
  prepackedAnnotationPolicyFeatureIsDurablyVisible(
    resident: { input: PrepackedAnnotationSceneLoadInput },
    featureIndex: number
  ): boolean {
    if (!this.collaborators) return true;
    return this.collaborators.prepacked.prepackedAnnotationPolicyFeatureIsDurablyVisible(
      resident as never,
      featureIndex
    );
  }
  prepackedAnnotationCenterScreenY(path: PathMapper, offsetPx: number): number | null {
    if (!this.collaborators) return null;
    return this.collaborators.layout.prepackedAnnotationCenterScreenY(path, offsetPx);
  }
  scaledBarHeight(): number {
    if (!this.collaborators) return 0;
    return this.collaborators.layout.scaledBarHeight();
  }
  prepackedResidentTrackOffsetPx(
    resident: { input: PrepackedAnnotationSceneLoadInput },
    presentationTrackIds: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number {
    if (!this.collaborators) return 0;
    return this.collaborators.prepacked.prepackedResidentTrackOffsetPx(
      resident as never,
      presentationTrackIds,
      policy
    );
  }
  cdsDetailProgress(): number {
    if (!this.collaborators) return 0;
    return this.collaborators.layout.cdsDetailProgress();
  }
  prepackedAnnotationPrimitiveScreenGeometry(
    path: PathMapper,
    state: RenderState,
    input: PrepackedAnnotationSceneLoadInput,
    primitiveIndex: number,
    trackOffsetPx: number,
    temporaryAdditionalLane: number | null
  ): { points: number[]; actualWidthPx: number } | null {
    if (!this.collaborators) return null;
    return this.collaborators.prepacked.prepackedAnnotationPrimitiveScreenGeometry(
      path,
      state,
      input,
      primitiveIndex,
      trackOffsetPx,
      temporaryAdditionalLane
    );
  }
  featureOffset(feature: Feature): number {
    if (!this.collaborators) return 0;
    return this.collaborators.layout.featureOffset(feature);
  }
  transcriptGlyphOutlineCommands(feature: Feature, path: PathMapper): OutlineCommand[] {
    if (!this.collaborators) return [];
    return this.collaborators.immediateDraw.transcriptGlyphOutlineCommands(feature, path);
  }
  strokeOutlineCommands(
    graphics: Graphics,
    path: PathMapper,
    commands: OutlineCommand[],
    color: number,
    alpha: number
  ): void {
    if (this.collaborators)
      this.collaborators.immediateDraw.strokeOutlineCommands(
        graphics,
        path,
        commands,
        color,
        alpha
      );
  }
  standardFeatureDrawPoints(
    feature: Feature,
    endBp: number,
    pixelWidth: number,
    path: PathMapper,
    hitPts: number[]
  ): number[] {
    if (!this.collaborators) return [];
    return this.collaborators.immediateDraw.standardFeatureDrawPoints(
      feature,
      endBp,
      pixelWidth,
      path,
      hitPts
    );
  }

  renderAnnotationSearchFocus(path: PathMapper, state: RenderState): void {
    renderAnnotationSearchFocusFn(this, path, state);
  }
}

export type { UnifiedLayout, TrackContract };

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlaySearchFocusCollaborator extends AnnotationSearchFocusController {}
}
