import type { Graphics } from 'pixi.js';
import type { Feature, RenderState } from '../../../types';
import { getThemedColor, isOutlineOnlyFeature, isTranscript } from './annotation-feature-semantics';
import type { PathMapper } from '../shared/path-mapper';
import { getAnnotationLaneEnvelope } from '../shared/lane-contracts';
import { retainedSubpixelAlphaScale } from '../overview/retained-subpixel-aa';
import { buildTranscriptGlyphBlocks } from '../overview/retained-linear-transcript-layer';
import {
  GraphicsPrimitiveSink,
  type FeaturePrimitiveSink,
} from '../overview/feature-primitive-sink';
import type { UnifiedLayout } from '../shared/track-layout';
import type { TrackContract } from '../shared/lane-contracts';
import type { OutlineCommand } from './annotation-feature-geometry';
import { flatAnnotationSearchFocusBlockGeometry } from './indexed-annotation-search-focus-geometry';

const ANNOTATION_SEARCH_FOCUS_DIM_COLOR = 0x6b7280;
const ANNOTATION_SEARCH_FOCUS_DIM_ALPHA = 0.72;

export type FlatSearchFocusHost = {
  genomeLength: number;
  annotationSearchFocusGraphics: Graphics;
  annotationSearchFocusMaskDrawCount: number;
  annotationSearchFocusPrimitiveDrawCount: number;
  annotationSearchFocusResolvedTrackId: string | null;
  annotationSearchFocusResolvedCanonicalIdentity: string | null;
  annotationSearchFocusPresentationLane: number | null;
  layout: UnifiedLayout | null;
  contract: TrackContract | null;
  maxAnnotationLane: number;
  maxCdsLane: number;
  scaledBarHeight(): number;
  cdsDetailProgress(): number;
  featureOffset(feature: Feature): number;
  transcriptGlyphOutlineCommands(feature: Feature, path: PathMapper): OutlineCommand[];
  strokeOutlineCommands(
    graphics: Graphics,
    path: PathMapper,
    commands: OutlineCommand[],
    color: number,
    alpha: number
  ): void;
  standardFeatureDrawPoints(
    feature: Feature,
    endBp: number,
    pixelWidth: number,
    path: PathMapper,
    hitPts: number[]
  ): number[];
};

export function renderAnnotationSearchFocusMask(
  host: FlatSearchFocusHost,
  graphics: Graphics,
  path: PathMapper,
  state: RenderState,
  top: number,
  bottom: number
): void {
  const genomeStartX = path.bpLeftX(0);
  const genomeEndX = path.bpLeftX(host.genomeLength);
  if (!Number.isFinite(genomeStartX) || !Number.isFinite(genomeEndX)) return;
  const left = Math.max(0, Math.min(state.width, genomeStartX, genomeEndX));
  const right = Math.max(0, Math.min(state.width, Math.max(genomeStartX, genomeEndX)));
  if (right <= left || bottom <= top) return;
  graphics.rect(left, top, right - left, bottom - top).fill({
    color: ANNOTATION_SEARCH_FOCUS_DIM_COLOR,
    alpha: ANNOTATION_SEARCH_FOCUS_DIM_ALPHA,
  });
  host.annotationSearchFocusMaskDrawCount = 1;
}

export function clearAnnotationSearchFocus(host: FlatSearchFocusHost): void {
  const graphics = host.annotationSearchFocusGraphics;
  graphics.clear();
  graphics.visible = false;
  host.annotationSearchFocusMaskDrawCount = 0;
  host.annotationSearchFocusPrimitiveDrawCount = 0;
  host.annotationSearchFocusResolvedTrackId = null;
  host.annotationSearchFocusResolvedCanonicalIdentity = null;
  host.annotationSearchFocusPresentationLane = null;
}

export function prepareAnnotationSearchFocus(
  host: FlatSearchFocusHost,
  path: PathMapper,
  state: RenderState
) {
  clearAnnotationSearchFocus(host);
  const focus = state.annotationSearchFocus;
  if (
    !focus ||
    path.isArcMode ||
    focus.trackId.length === 0 ||
    focus.canonicalIdentity.length === 0 ||
    !host.layout
  ) {
    return null;
  }
  return focus;
}

export function renderFlatAnnotationSearchFocus(
  host: FlatSearchFocusHost,
  path: PathMapper,
  state: RenderState,
  annotationColors?: ReadonlyMap<number, number>,
  isTranscriptFeature = isTranscript
): void {
  const focus = state.annotationSearchFocus;
  const feature = state.annotationSearchFocusFeature;
  const layout = host.layout;
  const contract = host.contract;
  if (
    !focus ||
    !feature ||
    !layout ||
    !contract ||
    (feature.annotationTrackId ?? feature.type) !== focus.trackId ||
    feature.canonicalIdentity !== focus.canonicalIdentity
  ) {
    return;
  }

  const featureLane = feature.type === 'CDS' ? (feature.cdsLane ?? feature.lane) : feature.lane;
  const localLane = feature.annotationTrackLane ?? 0;
  const laneCapacity = feature.annotationTrackLaneCapacity ?? 1;
  const trackBaseLane = featureLane - localLane;
  const trackLastLane = trackBaseLane + laneCapacity - 1;
  if (
    !Number.isSafeInteger(featureLane) ||
    !Number.isSafeInteger(localLane) ||
    localLane < 0 ||
    !Number.isSafeInteger(laneCapacity) ||
    laneCapacity <= 0 ||
    localLane >= laneCapacity ||
    !Number.isSafeInteger(trackBaseLane) ||
    trackBaseLane < 0 ||
    !Number.isSafeInteger(trackLastLane)
  ) {
    return;
  }
  const firstLane = getAnnotationLaneEnvelope(contract, feature.type, trackBaseLane);
  const lastLane = getAnnotationLaneEnvelope(contract, feature.type, trackLastLane);
  if (!firstLane || !lastLane) return;

  const laneStep = feature.type === 'CDS' ? layout.cdsLaneStep : layout.annotationStep;
  if (!Number.isFinite(laneStep) || laneStep <= 0) return;
  const slotTop =
    path.fwdStrandTop + Math.min(firstLane.centerOffset, lastLane.centerOffset) - laneStep / 2;
  const slotBottom =
    path.fwdStrandTop + Math.max(firstLane.centerOffset, lastLane.centerOffset) + laneStep / 2;
  const clippedTop = Math.max(0, slotTop);
  const clippedBottom = Math.min(state.height, slotBottom);
  if (state.width <= 0 || clippedBottom <= clippedTop) return;

  const graphics = host.annotationSearchFocusGraphics;
  const presentationLane =
    focus.presentation === 'temporary-additional-lane' &&
    (feature.type === 'CDS' ? featureLane > host.maxCdsLane : featureLane > host.maxAnnotationLane)
      ? featureLane
      : null;
  graphics.visible = true;
  host.annotationSearchFocusResolvedTrackId = focus.trackId;
  host.annotationSearchFocusResolvedCanonicalIdentity = focus.canonicalIdentity;
  host.annotationSearchFocusPresentationLane = presentationLane;
  if (focus.presentation !== 'temporary-additional-lane' || presentationLane !== null) {
    renderAnnotationSearchFocusMask(host, graphics, path, state, clippedTop, clippedBottom);
  }

  const offset = host.featureOffset(feature);
  if (isTranscriptFeature(feature)) {
    if (isOutlineOnlyFeature(feature)) {
      const commands = host.transcriptGlyphOutlineCommands(feature, path);
      host.strokeOutlineCommands(
        graphics,
        path,
        commands,
        annotationColors?.get(feature.id) ?? getThemedColor(feature, state.themeMode),
        0.9
      );
      host.annotationSearchFocusPrimitiveDrawCount += commands.length;
      return;
    }
    const cdsDetail = host.cdsDetailProgress();
    const blocks = buildTranscriptGlyphBlocks([feature], {
      getOffset: () => offset,
      halfHeight: host.scaledBarHeight() / 2,
      themeMode: state.themeMode,
      cdsDetail,
    });
    for (const block of blocks) {
      const geometry = flatAnnotationSearchFocusBlockGeometry(path, state, block);
      if (!geometry) continue;
      const alpha =
        block.alpha *
        Math.max(0, 1 - block.cdsFade * cdsDetail) *
        retainedSubpixelAlphaScale(geometry.actualWidthPx);
      if (alpha <= 0) continue;
      graphics.poly(geometry.points).fill({ color: block.color, alpha });
      host.annotationSearchFocusPrimitiveDrawCount += 1;
    }
    return;
  }

  const featureLen =
    feature.end > feature.start
      ? feature.end - feature.start
      : host.genomeLength - feature.start + feature.end;
  if (featureLen <= 0) return;
  const pixelWidth = featureLen * path.pixelsPerBp;
  const endBp = feature.end > feature.start ? feature.end : feature.end + host.genomeLength;
  const hitPts = path.featurePolygonAt(feature.start, endBp, offset, host.scaledBarHeight() / 2);
  const drawPts = host.standardFeatureDrawPoints(feature, endBp, pixelWidth, path, hitPts);
  const sink: FeaturePrimitiveSink = new GraphicsPrimitiveSink(graphics, path);
  const color = annotationColors?.get(feature.id) ?? getThemedColor(feature, state.themeMode);
  if (isOutlineOnlyFeature(feature)) {
    sink.strokePoly(drawPts, color, 0.9);
  } else {
    sink.fillPoly(drawPts, color, 0.85);
  }
  host.annotationSearchFocusPrimitiveDrawCount = 1;
}
