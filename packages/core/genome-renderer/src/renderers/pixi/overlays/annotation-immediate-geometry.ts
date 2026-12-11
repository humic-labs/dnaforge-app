import type { Feature } from '../../../types';
import type { FeaturePrimitiveSink } from '../overview/feature-primitive-sink';
import type { FeatureHitPayload } from '../shared/hit-targets';
import { screenWidthToBp } from '../shared/lane-path';
import type { PathMapper } from '../shared/path-mapper';
import type { AnnotationDrawAuditDecision } from './annotation-draw-audit';
import { linearWrappedFeatureSegments, type OutlineCommand } from './annotation-feature-geometry';
import { hasDraftOutline, isOutlineOnlyFeature } from './annotation-feature-semantics';
import { MIN_NARROW_FEATURE_PX } from './annotation-lod-policy';
import { computeBBox } from './hit-testing';
import type { ImmediateDrawHost } from './indexed-annotation-draw-host';

export function shouldSplitLinearWrappedFeature(
  host: Pick<ImmediateDrawHost, 'genomeLength' | 'genomeCircular'>,
  feature: Feature,
  path: PathMapper
): boolean {
  return (
    host.genomeCircular && !path.isArcMode && host.genomeLength > 0 && feature.start > feature.end
  );
}

export function renderLinearWrappedFeatureSegments(
  host: Pick<ImmediateDrawHost, 'genomeLength' | 'hitCache' | 'outlineCache'>,
  feature: Feature,
  spliced: boolean,
  drawSegment: (segment: Feature) => AnnotationDrawAuditDecision
): AnnotationDrawAuditDecision {
  const outlineCommands: OutlineCommand[] = [];
  let aggregateDecision: AnnotationDrawAuditDecision = 'skipped-empty-visual-range';
  const segments = linearWrappedFeatureSegments(feature, host.genomeLength, spliced);
  for (const segment of segments) {
    const hitStartIndex = host.hitCache.length;
    const segmentDecision = drawSegment(segment);
    if (segmentDecision === 'drawn' || aggregateDecision === 'skipped-empty-visual-range') {
      aggregateDecision = segmentDecision;
    }
    for (let i = hitStartIndex; i < host.hitCache.length; i++) {
      const record = host.hitCache[i];
      if (record.id !== feature.id) continue;
      record.start = feature.start;
      record.end = feature.end;
    }
    const segmentOutline = host.outlineCache.get(feature.id);
    if (segmentOutline) outlineCommands.push(...segmentOutline);
  }
  if (outlineCommands.length > 0) host.outlineCache.set(feature.id, outlineCommands);
  return aggregateDecision;
}

export function drawNarrowFeature(
  host: Pick<
    ImmediateDrawHost,
    | 'genomeLength'
    | 'genomeCircular'
    | 'graphics'
    | 'hitCache'
    | 'setFeatureOutline'
    | 'strokeDraftOutlineCommands'
  >,
  sink: FeaturePrimitiveSink,
  feature: Feature,
  path: PathMapper,
  featureLen: number,
  offset: number,
  halfHeight: number,
  color: number,
  effectiveAlphaScale: number,
  hit: FeatureHitPayload
): AnnotationDrawAuditDecision {
  const centerBp = feature.start + featureLen / 2;
  const minLenBp = path.isArcMode
    ? screenWidthToBp(path, centerBp, MIN_NARROW_FEATURE_PX, offset)
    : MIN_NARROW_FEATURE_PX / Math.max(path.pixelsPerBp, 1e-4);
  const visualLenBp = Math.max(featureLen, minLenBp);
  let visualStart = centerBp - visualLenBp / 2;
  let visualEnd = centerBp + visualLenBp / 2;

  if (!host.genomeCircular) {
    if (visualStart < 0) {
      visualEnd -= visualStart;
      visualStart = 0;
    }
    if (visualEnd > host.genomeLength) {
      visualStart -= visualEnd - host.genomeLength;
      visualEnd = host.genomeLength;
    }
    visualStart = Math.max(0, visualStart);
    visualEnd = Math.min(host.genomeLength, visualEnd);
  }
  if (visualEnd <= visualStart) return 'skipped-empty-visual-range';

  const pts = path.featurePolygonAt(visualStart, visualEnd, offset, halfHeight);
  if (isOutlineOnlyFeature(feature)) {
    sink.strokePoly(pts, color, 0.9 * effectiveAlphaScale);
  } else {
    sink.fillPoly(pts, color, 0.85 * effectiveAlphaScale);
  }
  const outlineCommands = [{ kind: 'poly' as const, pts }];
  host.setFeatureOutline(feature.id, outlineCommands);
  if (hasDraftOutline(feature)) {
    host.strokeDraftOutlineCommands(
      host.graphics,
      path,
      outlineCommands,
      color,
      0.95 * effectiveAlphaScale
    );
  }
  const bbox = computeBBox(pts);

  host.hitCache.push({
    ...hit,
    pts: [],
    xMin: bbox.xMin - 4,
    xMax: bbox.xMax + 4,
    yMin: bbox.yMin - 2,
    yMax: bbox.yMax + 2,
  });
  return 'drawn';
}
