import type { Feature } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import type { OverlayHitResult } from './overlay-track';
import type { HitRecord } from './hit-testing';
import {
  hitTestAnnotationOverlay,
  hitTestCompiledBroadAnnotationInteraction,
  hitTestPrepackedAnnotationResident,
  hitTestPrepackedAnnotationScene,
  hitTestRetainedLinearTranscripts,
  hitTestRetainedOverview,
  prepackedAnnotationInteractionP99Ms,
  recordPrepackedAnnotationInteraction,
  type AnnotationHitDispatchHost,
  type AnnotationHitTestHost,
  type CompiledBroadHitResident,
  type PrepackedHitResident,
  type RetainedOverviewHitBin,
  type RetainedTranscriptHitHost,
} from './indexed-annotation-hit-test';

import type { OverlayPresenterCollaborators } from './indexed-annotation-overlay-collaborators';

export class AnnotationHitTestController
  implements AnnotationHitTestHost, AnnotationHitDispatchHost, RetainedTranscriptHitHost
{
  hitCache: HitRecord[] = [];
  prepackedAnnotationLastHitOwnerKey: string | null = null;
  prepackedAnnotationInteractionQueries = 0;
  prepackedAnnotationInteractionLastVisitedNodes = 0;
  prepackedAnnotationInteractionMaxVisitedNodes = 0;
  prepackedAnnotationInteractionLastPrimitiveCandidates = 0;
  prepackedAnnotationInteractionMaxMs = 0;
  readonly prepackedAnnotationInteractionDurations = new Float32Array(256);
  prepackedAnnotationInteractionDurationCursor = 0;
  prepackedAnnotationInteractionDurationCount = 0;

  private collaborators: OverlayPresenterCollaborators | null = null;
  private readonly idleResidents = new Map<string, PrepackedHitResident>();
  private readonly idleHitBins: readonly RetainedOverviewHitBin[] = [];
  attach(collaborators: OverlayPresenterCollaborators): void {
    this.collaborators = collaborators;
  }

  get genomeLength() {
    return this.collaborators ? this.collaborators.layout.genomeLength : 0;
  }
  get maxAnnotationLane() {
    return this.collaborators ? this.collaborators.layout.maxAnnotationLane : 0;
  }
  get prepackedAnnotationRuntimePolicy() {
    return this.collaborators
      ? this.collaborators.prepacked.prepackedAnnotationRuntimePolicy
      : null;
  }
  get prepackedAnnotationSceneResidents() {
    return this.collaborators
      ? (this.collaborators.prepacked.prepackedAnnotationSceneResidents as Map<
          string,
          PrepackedHitResident
        >)
      : this.idleResidents;
  }
  get prepackedAnnotationPolicyTransactionInFlight() {
    return this.collaborators
      ? this.collaborators.prepacked.prepackedAnnotationPolicyTransactionInFlight
      : false;
  }
  get retainedOverviewMode() {
    return this.collaborators ? this.collaborators.retained.retainedOverviewMode : 'inactive';
  }
  get retainedOverviewHitBins() {
    return this.collaborators
      ? (this.collaborators.retained.retainedOverviewHitBins as readonly RetainedOverviewHitBin[])
      : this.idleHitBins;
  }
  get retainedLinearTranscriptFeatureSet() {
    return this.collaborators
      ? this.collaborators.retained.retainedLinearTranscriptFeatureSet
      : null;
  }

  annotationLayerTypesForPresentation(): string[] {
    if (!this.collaborators) return [];
    return this.collaborators.layout.annotationLayerTypesForPresentation();
  }
  prepackedAnnotationScenePresentingResidents(): PrepackedHitResident[] {
    if (!this.collaborators) return [];
    return this.collaborators.prepacked.prepackedAnnotationScenePresentingResidents() as PrepackedHitResident[];
  }
  compiledBroadAnnotationInteractionResidentForTrack(
    trackType: string
  ): CompiledBroadHitResident | null {
    if (!this.collaborators) return null;
    return this.collaborators.compiledBroad.compiledBroadAnnotationInteractionResidentForTrack(
      trackType
    ) as CompiledBroadHitResident | null;
  }
  compiledBroadSurfaceLaneStart(
    trackType: string,
    presentationLayerTypes: readonly string[],
    policy: NonNullable<AnnotationHitTestHost['prepackedAnnotationRuntimePolicy']>
  ): number {
    if (!this.collaborators) return 0;
    return this.collaborators.compiledBroad.compiledBroadSurfaceLaneStart(
      trackType,
      presentationLayerTypes,
      policy
    );
  }
  compiledBroadSurfaceOwnerForTrack(
    trackType: string
  ): ReturnType<AnnotationHitTestHost['compiledBroadSurfaceOwnerForTrack']> {
    if (!this.collaborators) return null;
    return this.collaborators.compiledBroad.compiledBroadSurfaceOwnerForTrack(
      trackType
    ) as ReturnType<AnnotationHitTestHost['compiledBroadSurfaceOwnerForTrack']>;
  }
  compiledBroadSurfaceInteractionResidentForTrack(trackType: string): PrepackedHitResident | null {
    if (!this.collaborators) return null;
    return this.collaborators.compiledBroad.compiledBroadSurfaceInteractionResidentForTrack(
      trackType
    ) as PrepackedHitResident | null;
  }
  compiledBroadSurfacePresentingLayerTypes(): string[] {
    if (!this.collaborators) return [];
    return this.collaborators.compiledBroad.compiledBroadSurfacePresentingLayerTypes();
  }
  prepackedAnnotationCenterScreenY(path: PathMapper, offsetPx: number): number | null {
    if (!this.collaborators) return null;
    return this.collaborators.layout.prepackedAnnotationCenterScreenY(path, offsetPx);
  }
  prepackedResidentTrackOffsetPx(
    resident: PrepackedHitResident,
    presentationLayerTypes: readonly string[],
    policy: NonNullable<AnnotationHitTestHost['prepackedAnnotationRuntimePolicy']>
  ): number {
    if (!this.collaborators) return 0;
    return this.collaborators.prepacked.prepackedResidentTrackOffsetPx(
      resident,
      presentationLayerTypes,
      policy
    );
  }
  prepackedPolicyTrackLaneForPrimitive(
    primitiveIndex: number,
    input: PrepackedHitResident['input']
  ): number | null | undefined {
    if (!this.collaborators) return undefined;
    return this.collaborators.prepacked.prepackedPolicyTrackLaneForPrimitive(primitiveIndex, input);
  }
  scaledBarHeight(): number {
    if (!this.collaborators) return 0;
    return this.collaborators.layout.scaledBarHeight();
  }
  featuresInRange(viewStartBp: number, viewEndBp: number): Feature[] {
    if (!this.collaborators) return [];
    return this.collaborators.layout.featuresInRange(viewStartBp, viewEndBp);
  }
  featureOffset(feature: Feature): number {
    if (!this.collaborators) return 0;
    return this.collaborators.layout.featureOffset(feature);
  }
  transcriptIntronGapRanges(
    feature: Feature,
    path: PathMapper
  ): Array<{ startBp: number; endBp: number }> {
    if (!this.collaborators) return [];
    return this.collaborators.immediateDraw.transcriptIntronGapRanges(feature, path);
  }

  hitTest(screenX: number, screenY: number, path: PathMapper): OverlayHitResult | null {
    return hitTestAnnotationOverlay(this, screenX, screenY, path);
  }
  hitTestCompiledBroadAnnotationInteraction(
    screenX: number,
    screenY: number,
    path: PathMapper,
    presentationLayerTypes: readonly string[]
  ): OverlayHitResult | null {
    return hitTestCompiledBroadAnnotationInteraction(
      this,
      screenX,
      screenY,
      path,
      presentationLayerTypes
    );
  }
  hitTestPrepackedAnnotationScene(
    screenX: number,
    screenY: number,
    path: PathMapper,
    explicitPresentationLayerTypes?: readonly string[]
  ): OverlayHitResult | null {
    return hitTestPrepackedAnnotationScene(
      this,
      screenX,
      screenY,
      path,
      explicitPresentationLayerTypes
    );
  }
  hitTestPrepackedAnnotationResident(
    resident: PrepackedHitResident,
    screenX: number,
    screenY: number,
    path: PathMapper,
    trackOffsetPx: number
  ): OverlayHitResult | null {
    return hitTestPrepackedAnnotationResident(
      this,
      resident,
      screenX,
      screenY,
      path,
      trackOffsetPx
    );
  }
  recordPrepackedAnnotationInteraction(
    visitedNodes: number,
    primitiveCandidates: number,
    durationMs: number
  ): void {
    recordPrepackedAnnotationInteraction(this, visitedNodes, primitiveCandidates, durationMs);
  }
  prepackedAnnotationInteractionP99Ms(): number {
    return prepackedAnnotationInteractionP99Ms(this);
  }
  hitTestRetainedOverview(
    screenX: number,
    screenY: number,
    path: PathMapper
  ): OverlayHitResult | null {
    return hitTestRetainedOverview(this, screenX, screenY, path);
  }
  hitTestRetainedLinearTranscripts(
    screenX: number,
    screenY: number,
    path: PathMapper
  ): OverlayHitResult | null {
    return hitTestRetainedLinearTranscripts(this, screenX, screenY, path);
  }
}

declare module './indexed-annotation-overlay-collaborators' {
  interface OverlayHitsCollaborator extends AnnotationHitTestController {}
}
