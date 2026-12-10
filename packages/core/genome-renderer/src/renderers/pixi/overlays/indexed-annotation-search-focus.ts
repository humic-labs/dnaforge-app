import type { RenderState } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import { ANNOTATION_LANE_TOTAL } from '../shared/lane-contracts';
import {
  annotationPolicyLaneCenterOffsetPxV1,
  type AnnotationPolicyGpuRuntimeV1,
} from '../overview/annotation-policy-gpu-instances-v1';
import {
  findPrepackedAnnotationFeatureByCanonicalIdentityV2,
  findPrepackedAnnotationFeaturePrimitiveCsrOrdinalV2,
} from '../overview/prepacked-annotation-interaction-index-v2';
import { TRANSCRIPT_GLYPH_INSTANCE_LAYOUT } from '../overview/transcript-glyph-instances';
import { retainedSubpixelAlphaScale } from '../overview/retained-subpixel-aa';
import type { CompiledBroadSurfaceTrackOwnerV2 } from './indexed-compiled-broad-frame';
import type { PrepackedAnnotationSceneLoadInput } from '../overview/prepacked-annotation-scene';
import {
  prepareAnnotationSearchFocus,
  renderAnnotationSearchFocusMask,
  renderFlatAnnotationSearchFocus,
  type FlatSearchFocusHost,
} from './flat-annotation-search-focus';

export type SearchFocusTargetResident = {
  metadata: { trackType: string };
  input?: {
    ownerKey?: string;
    interactionIndex?:
      | Parameters<typeof findPrepackedAnnotationFeatureByCanonicalIdentityV2>[0]
      | null;
    viewportDetail?: unknown;
  };
};

export function resolvePrepackedAnnotationSearchFocusTarget(
  host: {
    compiledBroadSurfacePresentingLayerTypes(): string[];
    prepackedAnnotationScenePresentingResidents(): SearchFocusTargetResident[];
    compiledBroadSurfaceInteractionResidentForTrack(
      trackId: string
    ): SearchFocusTargetResident | null;
  },
  focus: NonNullable<RenderState['annotationSearchFocus']>
): Readonly<{
  resident: SearchFocusTargetResident;
  featureIndex: number;
  presentationTrackIds: readonly string[];
}> | null {
  const broadTrackIds = host.compiledBroadSurfacePresentingLayerTypes();
  const vectorResidents = host.prepackedAnnotationScenePresentingResidents();
  const presentationTrackIds =
    broadTrackIds.length > 0
      ? broadTrackIds
      : vectorResidents.map(({ metadata }) => metadata.trackType);
  const broadResident = presentationTrackIds.includes(focus.trackId)
    ? host.compiledBroadSurfaceInteractionResidentForTrack(focus.trackId)
    : null;
  const exactVectorResidents = presentationTrackIds.includes(focus.trackId)
    ? vectorResidents.filter(({ metadata }) => metadata.trackType === focus.trackId)
    : [];
  const resident =
    broadResident?.metadata.trackType === focus.trackId
      ? broadResident
      : exactVectorResidents.length === 1
        ? exactVectorResidents[0]
        : null;
  if (!resident?.input?.interactionIndex) return null;
  const featureIndex = findPrepackedAnnotationFeatureByCanonicalIdentityV2(
    resident.input.interactionIndex,
    focus.canonicalIdentity
  );
  if (featureIndex === null) return null;
  return { resident, featureIndex, presentationTrackIds };
}

export type SearchFocusHost = FlatSearchFocusHost & {
  prepackedAnnotationRuntimePolicy: AnnotationPolicyGpuRuntimeV1 | null;
  resolvePrepackedAnnotationSearchFocusTarget(
    focus: NonNullable<RenderState['annotationSearchFocus']>
  ): {
    resident: {
      input: PrepackedAnnotationSceneLoadInput;
    };
    featureIndex: number;
    presentationTrackIds: readonly string[];
  } | null;
  compiledBroadSurfaceOwnerForTrack(trackId: string): CompiledBroadSurfaceTrackOwnerV2 | null;
  compiledBroadSurfaceLaneStart(
    trackId: string,
    presentationTrackIds: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number;
  annotationTrackRealizedLaneCapacity(
    trackId: string,
    policy: AnnotationPolicyGpuRuntimeV1,
    singleTrack: boolean
  ): number;
  prepackedAnnotationPolicyFeatureIsDurablyVisible(
    resident: { input: PrepackedAnnotationSceneLoadInput },
    featureIndex: number
  ): boolean;
  prepackedAnnotationCenterScreenY(path: PathMapper, offsetPx: number): number | null;
  prepackedResidentTrackOffsetPx(
    resident: { input: PrepackedAnnotationSceneLoadInput },
    presentationTrackIds: readonly string[],
    policy: AnnotationPolicyGpuRuntimeV1
  ): number;
  prepackedAnnotationPrimitiveScreenGeometry(
    path: PathMapper,
    state: RenderState,
    input: PrepackedAnnotationSceneLoadInput,
    primitiveIndex: number,
    trackOffsetPx: number,
    temporaryAdditionalLane: number | null
  ): { points: number[]; actualWidthPx: number } | null;
};

export function renderAnnotationSearchFocus(
  host: SearchFocusHost,
  path: PathMapper,
  state: RenderState
): void {
  const focus = prepareAnnotationSearchFocus(host, path, state);
  if (!focus) return;
  const graphics = host.annotationSearchFocusGraphics;
  const target = host.resolvePrepackedAnnotationSearchFocusTarget(focus);
  if (!target) {
    renderFlatAnnotationSearchFocus(host, path, state);
    return;
  }
  const { resident, featureIndex, presentationTrackIds } = target;

  const interactionIndex = resident.input.interactionIndex;
  const scene = resident.input.gpuReadyScene;
  if (!interactionIndex || !scene) {
    renderFlatAnnotationSearchFocus(host, path, state);
    return;
  }
  const runtimePolicy = host.prepackedAnnotationRuntimePolicy ?? {
    isoformMode: 'canonical' as const,
    laneLimit: Math.max(1, host.maxAnnotationLane + 1),
  };
  const laneRowCssHeightPx =
    host.compiledBroadSurfaceOwnerForTrack(focus.trackId)?.manifest.laneRowCssHeightPx ??
    ANNOTATION_LANE_TOTAL;
  const laneStart = host.compiledBroadSurfaceLaneStart(
    focus.trackId,
    presentationTrackIds,
    runtimePolicy
  );
  const laneCapacity = host.annotationTrackRealizedLaneCapacity(
    focus.trackId,
    runtimePolicy,
    presentationTrackIds.length <= 1
  );
  const temporaryAdditionalLane =
    focus.presentation === 'temporary-additional-lane' &&
    !host.prepackedAnnotationPolicyFeatureIsDurablyVisible(resident, featureIndex)
      ? Math.max(0, host.maxAnnotationLane + 1)
      : null;
  const lane0CenterY = host.prepackedAnnotationCenterScreenY(
    path,
    temporaryAdditionalLane === null
      ? -host.scaledBarHeight() / 2 - laneStart * laneRowCssHeightPx
      : annotationPolicyLaneCenterOffsetPxV1(temporaryAdditionalLane)
  );
  if (lane0CenterY === null) return;

  const slotTop =
    temporaryAdditionalLane === null
      ? lane0CenterY - (laneCapacity - 1) * laneRowCssHeightPx - laneRowCssHeightPx / 2
      : lane0CenterY - laneRowCssHeightPx / 2;
  const slotBottom = lane0CenterY + laneRowCssHeightPx / 2;
  const clippedTop = Math.max(0, slotTop);
  const clippedBottom = Math.min(state.height, slotBottom);
  if (state.width <= 0 || clippedBottom <= clippedTop) return;

  graphics.visible = true;
  host.annotationSearchFocusResolvedTrackId = focus.trackId;
  host.annotationSearchFocusResolvedCanonicalIdentity = focus.canonicalIdentity;
  host.annotationSearchFocusPresentationLane = temporaryAdditionalLane;
  if (focus.presentation !== 'temporary-additional-lane' || temporaryAdditionalLane !== null) {
    renderAnnotationSearchFocusMask(host, graphics, path, state, clippedTop, clippedBottom);
  }

  const trackOffsetPx = host.prepackedResidentTrackOffsetPx(
    resident,
    presentationTrackIds,
    runtimePolicy
  );
  const packed = scene.packedInstanceData;
  const stride = TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.strideFloats;
  const cdsDetail = host.cdsDetailProgress();
  const csrOrdinal = findPrepackedAnnotationFeaturePrimitiveCsrOrdinalV2(
    interactionIndex,
    featureIndex
  );
  if (csrOrdinal < 0) return;
  const csrStart = interactionIndex.featurePrimitiveOffsets[csrOrdinal];
  const csrEnd = interactionIndex.featurePrimitiveOffsets[csrOrdinal + 1];
  for (let cursor = csrStart; cursor < csrEnd; cursor += 1) {
    const primitiveIndex = interactionIndex.featurePrimitiveIndices[cursor];
    const geometry = host.prepackedAnnotationPrimitiveScreenGeometry(
      path,
      state,
      resident.input,
      primitiveIndex,
      trackOffsetPx,
      temporaryAdditionalLane
    );
    if (!geometry) continue;
    const base = primitiveIndex * stride;
    const red = Math.round(
      Math.max(0, Math.min(1, packed[base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color])) * 255
    );
    const green = Math.round(
      Math.max(0, Math.min(1, packed[base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 1])) * 255
    );
    const blue = Math.round(
      Math.max(0, Math.min(1, packed[base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 2])) * 255
    );
    const sourceAlpha = Math.max(
      0,
      Math.min(1, packed[base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 3])
    );
    const cdsFade = Math.max(
      0,
      Math.min(1, packed[base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.cdsFade])
    );
    const alpha =
      sourceAlpha *
      Math.max(0, 1 - cdsFade * cdsDetail) *
      retainedSubpixelAlphaScale(geometry.actualWidthPx);
    if (alpha <= 0) continue;
    graphics.poly(geometry.points).fill({ color: (red << 16) | (green << 8) | blue, alpha });
    host.annotationSearchFocusPrimitiveDrawCount += 1;
  }
}
