import {
  forEachStadiumProjection,
  hitTestStadium,
  sizeStadium,
  seqPosToPoint,
  type StadiumDimensions,
  type StadiumPoint,
} from '@waypoint/sequence-utils/rendering';
export { seqPosToPoint, type StadiumDimensions, type StadiumPoint };
export {
  computeOffsetPoint,
  getViewOffsetForPosition,
  normalizedPosToPoint,
} from '@waypoint/sequence-utils/rendering';

export interface ClosestSeqPosCandidate {
  segment: 'top' | 'bottom' | 'right-cap' | 'left-cap';
  normalizedPos: number;
  seqPos: number;
  distSq: number;
  closestX: number;
  closestY: number;
}

export interface ClosestSeqPosDebug {
  seqPos: number;
  best: ClosestSeqPosCandidate;
  candidates: ClosestSeqPosCandidate[];
}

export function getStadiumDimensions(
  width: number,
  height: number,
  morphToCircle: number = 0,
  padding: number = 0
): StadiumDimensions {
  return sizeStadium(width - 2 * padding, height - 2 * padding, morphToCircle, 'fit');
}

function normalizeSeqPos(pos: number, seqLength: number): number {
  return ((pos % seqLength) + seqLength) % seqLength;
}

function normalizedToSeqPos(
  normalizedPos: number,
  seqLength: number,
  viewOffsetNormalized: number
): number {
  const viewOffsetBp = viewOffsetNormalized * seqLength;
  const seqPos = (normalizedPos * seqLength + viewOffsetBp + seqLength) % seqLength;
  return normalizeSeqPos(Math.round(seqPos), seqLength);
}

export function seqPosToPointNorm(
  bp: number,
  genomeLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0
): StadiumPoint {
  const viewOffsetBp = viewOffset * genomeLength;
  return seqPosToPoint(bp, genomeLength, viewOffsetBp, dims, padding);
}

export function clickToSeqPos(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  seqLength: number,
  viewOffset: number,
  customTolerance?: number
): number | null {
  const normalizedPos = hitTestStadium(clickX, clickY, dims, padding, customTolerance ?? 15);
  if (normalizedPos === null) return null;

  return normalizedToSeqPos(normalizedPos, seqLength, viewOffset);
}

export function closestSeqPosOnBackbone(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  seqLength: number,
  viewOffset: number
): number {
  return closestSeqPosOnBackboneDebug(clickX, clickY, dims, padding, seqLength, viewOffset).seqPos;
}

export function closestSeqPosOnBackboneDebug(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  seqLength: number,
  viewOffset: number,
  normalOffset: number = 0
): ClosestSeqPosDebug {
  const centerY = padding + dims.radius;
  const offsetRadius = Math.max(0, dims.radius - normalOffset);
  const candidates: ClosestSeqPosCandidate[] = [];

  const addCandidate = (
    segment: ClosestSeqPosCandidate['segment'],
    normalizedPos: number,
    distSq: number,
    closestX: number,
    closestY: number
  ) => {
    candidates.push({
      segment,
      normalizedPos,
      seqPos: normalizedToSeqPos(normalizedPos, seqLength, viewOffset),
      distSq,
      closestX,
      closestY,
    });
  };

  const contour = {
    radius: offsetRadius,
    topY: centerY - offsetRadius,
    bottomY: centerY + offsetRadius,
  };
  forEachStadiumProjection(clickX, clickY, dims, padding, contour, addCandidate);

  let best = candidates[0];
  for (const c of candidates) {
    if (c.distSq < best.distSq) best = c;
  }

  return {
    seqPos: best.seqPos,
    best,
    candidates,
  };
}
