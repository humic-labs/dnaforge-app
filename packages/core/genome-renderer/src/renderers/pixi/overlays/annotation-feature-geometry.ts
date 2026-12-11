import type { Feature } from '../../../types';
import { cdsConnectorCenterOffset } from '@waypoint/sequence-utils/rendering';
import type { PathMapper } from '../shared/path-mapper';
import { LANE_HEIGHT } from '../shared/track-layout';
import {
  advanceBpByScreenWidth,
  laneCdsLabelStripOutlinePolygon,
  laneRoundedPillPolygon,
  normalizeBp,
  rangeLength,
  splitWrappedRange,
} from '../shared/lane-path';
import type { Point2 } from '../shared/dashed-line';

export type OutlineCommand =
  | { kind: 'poly'; pts: number[] }
  | { kind: 'polyline'; pts: number[] }
  | { kind: 'roundRect'; x: number; y: number; width: number; height: number; radius: number };

export function flatPolygonToPolyline(pts: number[]): Point2[] {
  const points: Point2[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    points.push({ x: pts[i], y: pts[i + 1] });
  }
  if (points.length > 0) {
    points.push({ ...points[0] });
  }
  return points;
}

export function screenDistanceFromFeatureStart(
  featureStartBp: number,
  bp: number,
  genomeLength: number,
  pixelsPerBp: number
): number {
  let delta = bp - featureStartBp;
  if (delta < -0.5) delta += genomeLength;
  return Math.max(0, delta) * pixelsPerBp;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

export function lerpBp(
  a: number,
  b: number,
  t: number,
  genomeLength: number,
  circular: boolean
): number {
  const clamped = Math.max(0, Math.min(1, t));
  if (!circular || genomeLength <= 0) return lerp(a, b, clamped);
  let delta = ((b - a + genomeLength / 2) % genomeLength) - genomeLength / 2;
  if (delta < -genomeLength / 2) delta += genomeLength;
  return normalizeBp(a + delta * clamped, genomeLength);
}

export function buildDirectionalPolygon(
  path: PathMapper,
  feature: Feature,
  endBp: number,
  offset: number,
  arrowWidth: number,
  halfHeight: number = LANE_HEIGHT / 2
): number[] {
  const hh = halfHeight;

  if (!path.isArcMode) {
    const x1 = path.bpLeftX(feature.start);
    const x2 = path.bpLeftX(endBp);
    const cy = path.featureLabelPosAt(feature.start, offset).y;
    if (feature.direction === 'forward') {
      return [x1, cy - hh, x2 - arrowWidth, cy - hh, x2, cy, x2 - arrowWidth, cy + hh, x1, cy + hh];
    }
    return [x1 + arrowWidth, cy - hh, x2, cy - hh, x2, cy + hh, x1 + arrowWidth, cy + hh, x1, cy];
  }

  const basePoints = path.featurePolygonAt(feature.start, endBp, offset, hh);
  const totalPoints = basePoints.length / 2;
  const outerCount = totalPoints / 2;
  if (outerCount < 2) return basePoints;

  const tipBp = feature.direction === 'forward' ? endBp : feature.start;
  const tip = path.featureLabelPosAt(tipBp, offset);
  const outerTipIndex = feature.direction === 'forward' ? outerCount - 1 : 0;
  const innerTipIndex = totalPoints - 1 - outerTipIndex;
  const ribbonTipX = (basePoints[outerTipIndex * 2] + basePoints[innerTipIndex * 2]) / 2;
  const ribbonTipY = (basePoints[outerTipIndex * 2 + 1] + basePoints[innerTipIndex * 2 + 1]) / 2;
  if (Math.hypot(tip.x - ribbonTipX, tip.y - ribbonTipY) > 1e-4) return basePoints;

  const walkBack = (startIndex: number, step: number, count: number, targetDistance: number) => {
    let distance = 0;
    let index = startIndex;
    for (let n = 0; n < count - 1; n++) {
      const nextIndex = index + step;
      const dx = basePoints[nextIndex * 2] - basePoints[index * 2];
      const dy = basePoints[nextIndex * 2 + 1] - basePoints[index * 2 + 1];
      const segmentLength = Math.sqrt(dx * dx + dy * dy);
      if (segmentLength <= 1e-9) continue;
      if (distance + segmentLength >= targetDistance) {
        const fraction = (targetDistance - distance) / segmentLength;
        return {
          x: basePoints[index * 2] + fraction * dx,
          y: basePoints[index * 2 + 1] + fraction * dy,
          nearIndex: index,
          farIndex: nextIndex,
        };
      }
      distance += segmentLength;
      index = nextIndex;
    }
    return {
      x: basePoints[index * 2],
      y: basePoints[index * 2 + 1],
      nearIndex: index,
      farIndex: index,
    };
  };

  const result: number[] = [];
  if (feature.direction === 'forward') {
    const outerCut = walkBack(outerCount - 1, -1, outerCount, arrowWidth);
    const innerCut = walkBack(outerCount, 1, outerCount, arrowWidth);
    for (let i = 0; i <= outerCut.farIndex; i++) {
      result.push(basePoints[i * 2], basePoints[i * 2 + 1]);
    }
    result.push(outerCut.x, outerCut.y);
    result.push(tip.x, tip.y);
    result.push(innerCut.x, innerCut.y);
    for (let i = innerCut.nearIndex + 1; i < totalPoints; i++) {
      result.push(basePoints[i * 2], basePoints[i * 2 + 1]);
    }
  } else {
    const outerCut = walkBack(0, 1, outerCount, arrowWidth);
    const innerCut = walkBack(totalPoints - 1, -1, outerCount, arrowWidth);
    result.push(outerCut.x, outerCut.y);
    for (let i = outerCut.nearIndex + 1; i < outerCount; i++) {
      result.push(basePoints[i * 2], basePoints[i * 2 + 1]);
    }
    for (let i = outerCount; i <= innerCut.farIndex; i++) {
      result.push(basePoints[i * 2], basePoints[i * 2 + 1]);
    }
    result.push(innerCut.x, innerCut.y);
    result.push(tip.x, tip.y);
  }
  return result;
}

export function laneBandOutlineCommands(
  path: PathMapper,
  startBp: number,
  endBp: number,
  offset: number,
  halfHeight: number,
  genomeLength: number
): OutlineCommand[] {
  const ranges = path.isArcMode
    ? ([[startBp, endBp]] as Array<[number, number]>)
    : splitWrappedRange(startBp, endBp, genomeLength);

  return ranges
    .filter(([rangeStart, rangeEnd]) => rangeLength(rangeStart, rangeEnd, genomeLength) > 0)
    .map(([rangeStart, rangeEnd]) => ({
      kind: 'poly' as const,
      pts: path.featurePolygonAt(rangeStart, rangeEnd, offset, halfHeight),
    }));
}

export function lanePillOutlineCommand(
  path: PathMapper,
  startBp: number,
  widthPx: number,
  offset: number,
  halfHeight: number,
  genomeLength: number
): OutlineCommand[] {
  if (widthPx <= 0) return [];
  const endBp = advanceBpByScreenWidth(path, startBp, widthPx, offset);
  if (!path.isArcMode && endBp <= genomeLength) {
    return [
      {
        kind: 'roundRect',
        x: path.bpLeftX(startBp),
        y: path.featureLabelPosAt(startBp, offset).y - halfHeight,
        width: widthPx,
        height: halfHeight * 2,
        radius: Math.min(3, halfHeight, widthPx / 2),
      },
    ];
  }
  return [
    { kind: 'poly', pts: laneRoundedPillPolygon(path, startBp, widthPx, offset, halfHeight) },
  ];
}

export function cdsLabelStripOutlineCommand(
  path: PathMapper,
  pillStartBp: number,
  pillWidthPx: number,
  featureEndBp: number,
  offset: number,
  pillHalfHeight: number,
  connectorHalfHeight: number,
  genomeLength: number,
  connectorOffsetPx = cdsConnectorCenterOffset(pillHalfHeight, connectorHalfHeight)
): OutlineCommand[] {
  if (pillWidthPx <= 0) return [];
  const pillEndBp = advanceBpByScreenWidth(path, pillStartBp, pillWidthPx, offset);
  const connectorWidthPx =
    rangeLength(pillEndBp, featureEndBp, genomeLength) * Math.max(path.pixelsPerBp, 1e-4);
  const pts = laneCdsLabelStripOutlinePolygon(
    path,
    pillStartBp,
    pillWidthPx,
    connectorWidthPx,
    offset,
    pillHalfHeight,
    connectorHalfHeight,
    connectorOffsetPx
  );
  return [{ kind: 'poly', pts }];
}

function linearWrappedSplicedFeatureSegments(
  feature: Feature,
  genomeLength: number
): Feature[] | null {
  const sourceSegments = feature.segments ?? [];
  const pieces: Feature[] = [];
  const splitInclusiveSegment = (segment: { start: number; end: number }) =>
    segment.start <= segment.end
      ? [segment]
      : [
          { start: segment.start, end: genomeLength },
          { start: 1, end: segment.end },
        ];

  const pushPiece = (rangeStart0: number, rangeEnd0: number, direction: Feature['direction']) => {
    const rangeStart1 = rangeStart0 + 1;
    const rangeEnd1 = rangeEnd0;
    const clippedSegments = sourceSegments.flatMap((segment) =>
      splitInclusiveSegment(segment)
        .map((part) => ({
          start: Math.max(part.start, rangeStart1),
          end: Math.min(part.end, rangeEnd1),
        }))
        .filter((part) => part.start <= part.end)
    );
    if (clippedSegments.length === 0) return;

    const start = Math.min(...clippedSegments.map((segment) => segment.start)) - 1;
    const end = Math.max(...clippedSegments.map((segment) => segment.end));
    const qualifiers = { ...(feature.qualifiers ?? {}) };
    qualifiers._locationString =
      clippedSegments.length > 1
        ? `join(${clippedSegments.map((segment) => `${segment.start}..${segment.end}`).join(',')})`
        : `${clippedSegments[0].start}..${clippedSegments[0].end}`;

    pieces.push({
      ...feature,
      start,
      end,
      direction,
      segments: clippedSegments,
      qualifiers,
    });
  };

  if (feature.start < genomeLength) {
    pushPiece(
      feature.start,
      genomeLength,
      feature.direction === 'reverse' ? 'reverse' : 'none'
    );
  }
  if (feature.end > 0) {
    pushPiece(0, feature.end, feature.direction === 'forward' ? 'forward' : 'none');
  }

  return pieces.length > 0 ? pieces : null;
}

export function linearWrappedFeatureSegments(
  feature: Feature,
  genomeLength: number,
  spliced: boolean
): Feature[] {
  if (spliced) {
    const pieces = linearWrappedSplicedFeatureSegments(feature, genomeLength);
    if (pieces) return pieces;
  }

  const qualifiers = feature.qualifiers ? { ...feature.qualifiers } : undefined;
  if (qualifiers) delete qualifiers._locationString;
  const baseSegment = {
    ...feature,
    segments: undefined,
    qualifiers,
  };
  const segments: Feature[] = [];
  if (feature.start < genomeLength) {
    segments.push({
      ...baseSegment,
      end: genomeLength,
      direction: feature.direction === 'reverse' ? 'reverse' : 'none',
    });
  }
  if (feature.end > 0) {
    segments.push({
      ...baseSegment,
      start: 0,
      direction: feature.direction === 'forward' ? 'forward' : 'none',
    });
  }
  return segments;
}

export function transcriptViewportBounds(path: PathMapper): { visLo: number; visHi: number } {
  const visStart = path.viewStartBp;
  const visEnd = path.viewEndBp;
  const visMargin = Math.max(1, visEnd - visStart);
  return {
    visLo: visStart - visMargin,
    visHi: visEnd + visMargin,
  };
}

export function transcriptIntronGapRanges(
  feature: Feature,
  path: PathMapper
): Array<{ startBp: number; endBp: number }> {
  const exons = feature.exons ?? [];
  if (exons.length <= 1) return [];

  const { visLo, visHi } = transcriptViewportBounds(path);
  const ranges: Array<{ startBp: number; endBp: number }> = [];
  for (let i = 0; i < exons.length - 1; i++) {
    const intronStart = exons[i].end;
    const intronEnd = exons[i + 1].start - 1;
    const startBp = Math.max(intronStart, visLo);
    const endBp = Math.min(intronEnd, visHi);
    if (endBp <= startBp) continue;
    ranges.push({ startBp, endBp });
  }
  return ranges;
}

function laneCenterlinePoints(
  path: PathMapper,
  startBp: number,
  endBp: number,
  offset: number
): number[] {
  if (!path.isArcMode) {
    const y = path.featureLabelPosAt(startBp, offset).y;
    return [path.bpLeftX(startBp), y, path.bpLeftX(endBp), y];
  }

  const pixelWidth = Math.abs(endBp - startBp) * Math.max(path.pixelsPerBp, 1e-6);
  const steps = Math.max(1, Math.min(96, Math.ceil(pixelWidth / 10)));
  const pts: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const bp = startBp + ((endBp - startBp) * i) / steps;
    const p = path.featureLabelPosAt(bp, offset);
    pts.push(p.x, p.y);
  }
  return pts;
}

export function transcriptIntronLineOutlineCommands(
  feature: Feature,
  path: PathMapper,
  offset: number
): OutlineCommand[] {
  return transcriptIntronGapRanges(feature, path)
    .map(({ startBp, endBp }) => ({
      kind: 'polyline' as const,
      pts: laneCenterlinePoints(path, startBp, endBp, offset),
    }))
    .filter((command) => command.pts.length >= 4);
}
